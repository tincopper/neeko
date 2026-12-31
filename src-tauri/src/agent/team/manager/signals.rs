use super::core::{is_terminal_member, not_found, renew_lease, Inner, TeamManager};
use super::core::{EVENT_BLOCKED, EVENT_ISSUE_TOKEN, EVENT_RECLAIM, EVENT_SIGNAL};
use crate::agent::team::completion::advance;
use crate::agent::team::lease::{lease_expired, next_reclaim_count, should_auto_release};
use crate::agent::team::types::{
    DoneVerification, MemberSignal, MemberState, TaskRef, TeamTask, TeamTaskState,
};
use crate::common::error::AppError;

impl TeamManager {
    /// 为成员签发一个新凭证：**明文只返回给调用方一次**，库里只留 `sha256`。
    ///
    /// # 为什么签发不在 `mcp::dispatch` 里
    ///
    /// 工具的返回值会进模型上下文（`tools/call` 的 `content[0].text`），进而进会话
    /// transcript 与导出。明文 token 一旦出现在那里，就等于把成员凭证写进了对话历史 ——
    /// 与 design §3.1「明文只在下发的 MCP 配置里出现一次」直接冲突。
    ///
    /// 所以 `team_spawn` 只建成员（`token_hash` 为空 ⇒ **不可认证**），凭证由执行层
    /// （真正写 MCP 配置、真正起 PTY 的那一层）在这里取一次并用掉。
    ///
    /// # 重复调用
    ///
    /// 会**轮换**：旧凭证立即失效（旧 hash 被覆盖）。执行层重试时因此不会留下两把能用的钥匙。
    pub fn issue_token(&self, member_id: &str, now: i64) -> Result<String, AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;

        let token = crate::agent::team::identity::new_token();
        member.token_hash = crate::agent::team::identity::hash_token(&token);
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member.clone());

        // 审计只记事实，不记明文也不记 hash：`team_event` 会被导出做排查。
        self.audit(
            &mut inner,
            &member.team_id,
            member_id,
            EVENT_ISSUE_TOKEN,
            Some(member_id.to_owned()),
            Some(format!("rotated at={now}")),
        )?;
        Ok(token)
    }

    /// 抬高成员的上报单调水位线（`seq` 去重，design §7.2 / AC12）。返回 `true` = 已接受。
    ///
    /// # 为什么比较在 manager 而不在观察者
    ///
    /// 水位线是 `TeamMember.last_seq` —— 它同时存在内存镜像与库里，二者必须在**同一把锁内**
    /// 一起改（否则下一帧读到旧水位线，去重失效）。所以判定 + 写库 + 写镜像只能在这里。
    ///
    /// 单调性在本方法内兜底（`seq <= last_seq` 一律不变），即便调用方算错了也不会让水位线倒退。
    /// 陈旧上报连此落一条 audit：否则「为什么收到信号却没反应」在审计上无从解释。
    pub fn note_signal_seq(&self, member_id: &str, seq: u64) -> Result<bool, AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        if seq <= member.last_seq {
            let (team_id, watermark) = (member.team_id.clone(), member.last_seq);
            self.audit(
                &mut inner,
                &team_id,
                member_id,
                EVENT_SIGNAL,
                Some(member_id.to_owned()),
                Some(format!("stale seq={seq} watermark={watermark}")),
            )?;
            return Ok(false);
        }
        member.last_seq = seq;
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(true)
    }

    /// 记录成员的**原生会话 id**（hook 上报的 `agent_session_id`）。
    ///
    /// 只在首次见到时写（同一成员的 native id 稳定，重写无意义）；成员已死也照样记 ——
    /// 它正是「已退出成员仍可打开历史会话」的依据。返回 `true` = 本次写入了新值。
    pub fn note_agent_session_id(
        &self,
        member_id: &str,
        native_session_id: &str,
    ) -> Result<bool, AppError> {
        let trimmed = native_session_id.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        if member.agent_session_id.as_deref() == Some(trimmed) {
            return Ok(false);
        }
        member.agent_session_id = Some(trimmed.to_owned());
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(true)
    }

    /// 应用一条成员信号（观察者的唯一入口；P1.5 只负责 `HookEvent → MemberSignal`）。
    ///
    /// 迁移一律走 [`advance`]：本方法不含任何状态判据，所以「Idle 不升级为 Done」这类
    /// 硬规则只有一处实现。
    pub fn observe_signal(
        &self,
        member_id: &str,
        signal: MemberSignal,
        now: i64,
    ) -> Result<MemberState, AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;

        // 该成员名下所有「在干活」的任务；没有任务时用惰性态 `Pending` 作为替身
        // （`advance` 对 Pending 的任何信号都是不动的，任务侧因此不会有副作用）。
        let mut owned: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|t| t.owner.as_deref() == Some(member_id) && t.state.is_active())
            .cloned()
            .collect();
        owned.sort_by(|a, b| a.id.cmp(&b.id));

        let targets: Vec<Option<TeamTask>> = if owned.is_empty() {
            vec![None]
        } else {
            owned.into_iter().map(Some).collect()
        };

        let mut verification = inner
            .verification
            .get(member_id)
            .copied()
            .unwrap_or(DoneVerification::Unverified);

        for target in targets {
            let task_state = target.as_ref().map_or(TeamTaskState::Pending, |t| t.state);
            let (next_member, next_task, next_verification) =
                advance(member.state, task_state, verification, signal);
            member.state = next_member;

            // 取证只由**在飞任务**驱动。
            //
            // 没有在飞任务时（典型：任务已 `done`，这是迟到/重复的 `turn_completed`），
            // `Pending` 只是占位 —— 若也让它改写取证，L1（回合结束）就能撤回
            // L2（显式声明）的裁决，直接把 `Verified` 抹成 `Unverified`。
            // 方向恰好反了：一个人已经声明过做完，不能因为又说了句「我说完了」就变成未声明。
            if target.is_some() {
                verification = next_verification;
            }

            if let Some(mut task) = target {
                let before = task.claimed_at;
                task.state = next_task;
                // 活性信号即使不改状态（`InProgress → InProgress`）也要续期，否则一个
                // 持续干活但一直不声明状态的成员会被回收器当成死人；而 `Exited` / `Failed`
                // **不能**续期 —— 那会让「已经死了」再拖满一个 `lease_ttl`（AC3 的反方向）。
                if signal.is_liveness() {
                    renew_lease(&mut task, now);
                }
                if task.state != task_state || task.claimed_at != before {
                    self.store.upsert_task(&task)?;
                    inner.tasks.insert(task.key(), task);
                }
            }
        }

        inner.verification.insert(member.id.clone(), verification);
        self.store.upsert_member(&member)?;
        let team_id = member.team_id.clone();
        inner.members.insert(member.id.clone(), member.clone());
        self.audit(
            &mut inner,
            &team_id,
            &member.id,
            EVENT_SIGNAL,
            Some(member.id.clone()),
            Some(format!("{signal:?} → {:?} at={now}", member.state)),
        )?;
        Ok(member.state)
    }

    /// 回收过期租约（不变量 4 / AC3）。
    ///
    /// 返回被回收（含被冻结）的任务的 [`TaskRef`]（不是裸 id —— `t1` 在别的队也存在）。
    /// 过期任务的 owner 若不是终态，成员落 `Stalled`
    /// —— design §2.1 的「任意 ──lease 到期──▶ Stalled」。
    pub fn reclaim_expired(&self, now: i64) -> Result<Vec<TaskRef>, AppError> {
        let mut inner = self.lock_writing();
        let mut expired: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|t| t.state.is_active())
            .filter(|t| match t.claimed_at {
                Some(claimed_at) => lease_expired(claimed_at, t.lease_ttl, now),
                // 活跃态却没有起租时间 = 写坏了。当作已到期回收，而不是永久卡住。
                None => true,
            })
            .cloned()
            .collect();
        // 回收是**跨队**的一拍：排序必须带上 `team_id`，否则两个队的 `t1` 谁先谁后取决于
        // `HashMap` 的遍历顺序，而审计行的次序就不再稳定。
        expired.sort_by(|a, b| (&a.team_id, &a.id).cmp(&(&b.team_id, &b.id)));

        let mut reclaimed = Vec::new();
        for mut task in expired {
            let previous_owner = task.owner.clone();
            let count = next_reclaim_count(task.reclaim_count);
            let release = should_auto_release(count);

            // 不变量 4：超过上限就冻结，而不是继续回到 `pending` 等人再抢一次。
            // 「冻结」= 离开 active 态 ⇒ 后续任何 `reclaim_expired` 都不会再碰它。
            task.state = if release {
                TeamTaskState::Pending
            } else {
                TeamTaskState::Blocked
            };
            task.owner = None;
            task.claimed_at = None;
            task.reclaim_count = count;

            self.store.upsert_task(&task)?;
            inner.tasks.insert(task.key(), task.clone());
            reclaimed.push(task.key());

            let kind = if release {
                EVENT_RECLAIM
            } else {
                EVENT_BLOCKED
            };
            self.audit(
                &mut inner,
                &task.team_id,
                "system",
                kind,
                Some(task.id.clone()),
                Some(format!("reclaim_count={count} at={now}")),
            )?;

            if let Some(owner_id) = previous_owner {
                self.stall_member(&mut inner, &owner_id)?;
            }
        }
        Ok(reclaimed)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 关闭（单成员 / 整队）—— 两相位的「归档」那一半
    // ═══════════════════════════════════════════════════════════════════

    /// 租约过期的 owner 落 `Stalled`；终态成员不动（`Offline` 不该被洗成 `Stalled`）。
    fn stall_member(&self, inner: &mut Inner, member_id: &str) -> Result<(), AppError> {
        let Some(mut member) = inner.members.get(member_id).cloned() else {
            return Ok(());
        };
        if is_terminal_member(member.state) || member.state == MemberState::Stalled {
            return Ok(());
        }
        member.state = MemberState::Stalled;
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(())
    }
}
