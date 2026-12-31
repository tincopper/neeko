use super::core::{conflict, invalid, lead_of, not_found, TeamManager};
use super::core::{EVENT_CLOSE_BEGIN, EVENT_CLOSE_REQUEST, EVENT_CLOSE_TEAM};
use crate::agent::team::types::{MemberRole, MemberState, TaskRef, TeamState};
use crate::common::error::AppError;

impl TeamManager {
    /// 记录一次关闭**请求**（决定层已经校验完目标之后调）。
    ///
    /// # 为什么单独一条审计
    ///
    /// `graceful` 的值只对这个事实有意义：本期没有 shutdown 协议，能否优雅收尾**不是**
    /// 状态迁移。把它塞进 `close_member` 的 detail 会让人以为「那次关闭是优雅的」——
    /// 而它只是「被要求过」。审计行是唯一能区分这两者的地方。
    ///
    /// # 它是**写路径**（用 `lock_writing()`，不是 `inner.lock()`）
    ///
    /// 它确实不改内存镜像，但它要写库（审计行）—— 而「写库」这件事的观察面不是内存镜像，
    /// 是**面板与等待者**：审计是抽屉里的事件流，一条新事件出现却不发脉冲，抽屉就会停在
    /// 旧列表上（用户的观感是「我点了关闭，什么都没发生」）。先用读锁再写库则更糟：那把锁
    /// 没有守卫，`?` 早退时连一次脉冲都不会有，而这类遗漏在所有行为测试里都是静默的。
    ///
    /// 判据：`recording_a_close_request_emits_exactly_one_pulse`。
    pub fn record_close_request(
        &self,
        team_id: &str,
        member_id: Option<&str>,
        graceful: bool,
        now: i64,
    ) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let actor = lead_of(&inner, team_id);
        self.audit(
            &mut inner,
            team_id,
            &actor,
            EVENT_CLOSE_REQUEST,
            member_id.map(str::to_owned),
            Some(format!("graceful={graceful} at={now}")),
        )
    }

    /// 成员关闭成功后的归档：`MemberState → Offline` + `sealed_at` 落定 + 凭证立即作废，
    /// 在飞任务回 `pending`。
    ///
    /// 返回被释放（回到 `pending`）的任务的 [`TaskRef`]（不是裸 id —— `t1` 在别的队也有）。
    ///
    /// # 调用顺序是契约（design §7.1）
    ///
    /// 只允许在**进程已经关掉之后**调（`MemberExecutor::close` 成功之后）。反过来会出现
    /// 「成员行已 `Offline`、PTY 还活着」的窗口：域侧认为它已消失，而 terminal 域里那个
    /// 会话还在跑，谁也不会去收。
    ///
    /// # 为什么不加 `reclaim_count`
    ///
    /// `reclaim_count` 是**失败**判据（`> MAX_RECLAIM_COUNT → blocked`），不是操作计数。
    /// 手动关队不是任务失败 —— 让它替人的决定背锅会让「这个任务反复失败」这个指标失去
    /// 意义。`reclaim_expired` 那条路仍然 +1，两者**不可合并**。
    ///
    /// # 凭证
    ///
    /// `token_hash` 被清空 ⇒ 身份表（从库组装、过滤空 hash）里不再有这个成员 ⇒
    /// 旧 token 下一次请求就是 401。清空与「让门重新组装」是两个动作：后者是端口的
    /// 责任（`CredentialLedger::refresh`），因为只有端点持有身份表与门。
    ///
    /// # 幂等
    ///
    /// 对已 `Offline` 且凭证已空的成员再调一次是**一次空操作**（不重复写行、不重复审计）。
    /// 这使「整队关闭失败后重试」不会在审计里制造噪音。
    ///
    /// # 队长
    ///
    /// 队长成员**不允许**走这条（关队长 = 关队）：返回 `InvalidInput` 并指向整队关闭。
    pub fn finish_member_close(&self, member_id: &str, now: i64) -> Result<Vec<TaskRef>, AppError> {
        let mut inner = self.lock_writing();
        let member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        if member.role == MemberRole::Lead {
            return Err(invalid(format!(
                "member `{member_id}` is the lead of team `{}`; closing the lead is closing the \
                 team — call `team_close` without `member_id` (that path archives the lead too)",
                member.team_id
            )));
        }
        let actor = lead_of(&inner, &member.team_id);
        self.archive_member(&mut inner, member_id, &actor, "member_close", now)
    }

    /// 整队进入关闭中：`Open → Closing`，返回**需要关进程**的成员 id（worker 全部）。
    ///
    /// # 为什么返回全部 worker（含已 `Offline` 的）
    ///
    /// `Offline` 只说明「上一次判定它死了」，不说明那个会话在 terminal 域里真的不在了
    /// —— 那是 terminal 域的事实，本域看不到。把它们一并交出去（`close` 是幂等的）
    /// 就得到一条**安全的重复路径**：整队关闭可以反复调，每次都把「没有进程」这个事实
    /// 重新确认一遍。
    ///
    /// 队长**不在**返回列表里：它的进程就是发起这次调用的那个会话，从内部关掉它等于在
    /// 应答途中杀掉调用方。队长行由 [`Self::finish_team_close`] 随团队一起归档。
    ///
    /// # 幂等
    ///
    /// 已 `Sealed` 的团队返回空列表（没有进程可关，也不重复写 `sealed_at`）；
    /// 已在 `Closing` 的团队返回同样的目标集，且**不重复写审计**。
    pub fn begin_team_close(&self, team_id: &str, now: i64) -> Result<Vec<String>, AppError> {
        let mut inner = self.lock_writing();
        let mut team = inner
            .teams
            .get(team_id)
            .cloned()
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        if team.state == TeamState::Sealed {
            return Ok(Vec::new());
        }

        let mut targets: Vec<String> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id && member.role == MemberRole::Worker)
            .map(|member| member.id.clone())
            .collect();
        targets.sort();

        if team.state == TeamState::Open {
            team.state = TeamState::Closing;
            self.store.upsert_team(&team)?;
            inner.teams.insert(team.id.clone(), team);
            let actor = lead_of(&inner, team_id);
            self.audit(
                &mut inner,
                team_id,
                &actor,
                EVENT_CLOSE_BEGIN,
                Some(team_id.to_owned()),
                Some(format!(
                    "open → closing targets=[{}] at={now}",
                    targets.join(",")
                )),
            )?;
        }
        Ok(targets)
    }

    /// 所有成员都关完之后落终态：`Closing → Sealed` + `sealed_at`，队长行一并归档。
    ///
    /// # 拒绝条件
    ///
    /// - 团队还 `Open` ⇒ `Conflict`（跳过 `begin_team_close` 会让「先关进程、再落终态」
    ///   这个顺序失去保障 —— 那正是「成员行已归档、会话还活着」的路径）；
    /// - 还有 worker 不是 `Offline` ⇒ `Conflict` 并点名它们（否则会出现「团队已封存、成员还活着」）。
    ///
    /// # 幂等
    ///
    /// 已 `Sealed` ⇒ `Ok(())`，**不重写** `sealed_at`（第一次封存的时刻是事实）。
    pub fn finish_team_close(&self, team_id: &str, now: i64) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let mut team = inner
            .teams
            .get(team_id)
            .cloned()
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        match team.state {
            TeamState::Sealed => return Ok(()),
            TeamState::Open => {
                return Err(conflict(format!(
                    "team `{team_id}` is open; it must enter `closing` before it can be sealed \
                     (call `team_close` — that path closes members first)"
                )))
            }
            TeamState::Closing => {}
        }

        let mut open: Vec<String> = inner
            .members
            .values()
            .filter(|member| {
                member.team_id == team_id
                    && member.role == MemberRole::Worker
                    && member.state != MemberState::Offline
            })
            .map(|member| member.id.clone())
            .collect();
        open.sort();
        if !open.is_empty() {
            return Err(conflict(format!(
                "team `{team_id}` still has members that are not offline: {}; it stays in \
                 `closing` until they are",
                open.join(", ")
            )));
        }

        let actor = lead_of(&inner, team_id);
        // 队长随团队归档：它的进程是**发起方**（关它等于在应答途中杀掉调用方），
        // 所以这里只做状态迁移与凭证作废 —— 进程的收尾归 app 的关闭协议 / 面板。
        let leads: Vec<String> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id && member.role == MemberRole::Lead)
            .map(|member| member.id.clone())
            .collect();
        for lead in leads {
            self.archive_member(&mut inner, &lead, &actor, "team_close", now)?;
        }

        team.state = TeamState::Sealed;
        team.sealed_at = Some(now);
        self.store.upsert_team(&team)?;
        inner.teams.insert(team.id.clone(), team);
        self.audit(
            &mut inner,
            team_id,
            &actor,
            EVENT_CLOSE_TEAM,
            Some(team_id.to_owned()),
            Some(format!("closing → sealed sealed_at={now}")),
        )?;
        Ok(())
    }

    /// **永久删除**一个已关闭的团队（面板的「删除」入口）。
    ///
    /// # 为什么只允许 `closed`
    ///
    /// 删除是**不可逆**的：行没了，成员、任务、审计一起没了，`team_list` 再也看不到它。
    /// 而 `active` / `closing` 的队背后是**还在跑的进程**（`closing` 正是「还有成员关不掉」）
    /// —— 把那种队删掉，就是把「它还在跑」这件事从唯一能看见它的界面上抹掉，换成一个
    /// 更糟的结果：库里没有它了，可成员进程还活着，还能用旧 token 调工具（`principals_from`
    /// 从**库**组装身份表，行没了表就空了，门会把它们**全部**拒掉 —— 那不是一个可以撤销的
    /// 状态）。
    ///
    /// 所以判据只有一条，且与 `team_close` 同向：**先关闭，再删除**。拒绝信息要指出下一步
    /// （「先关闭」），而不是只说「不行」。
    ///
    /// # 幂等性
    ///
    /// 不幂等：已不存在 ⇒ `NotFound`。理由同上 —— 「删一个本来就没有的东西」和「它还在」
    /// 是两件不同的事实，合成 `Ok` 会让面板在竞态下（另一窗口已经删了）报一个假成功。
    ///
    /// # 锁与库的次序
    ///
    /// 库写成功才动内存镜像（与 `insert_team` / `archive_member` 同一纪律）：反过来的话，
    /// 库写失败时镜像里已经没有那一行，而库里还在 —— 那是第二个真相源。
    ///
    /// # 镜像清的理由是「无主键不可留」，不是「读不到了」
    ///
    /// 四个内存容器都以**队内 id**（`{name}@{team}` / `TaskRef`）为键，所以只清三个就会
    /// 留下不变量里没有的第四个（`verification`）：它当前不可达（读入口都先查 `members`），
    /// 但它是只增不减的。而 `Inner` 的契约是「与库在同一把锁内一起改」—— 留下无法回收的
    /// 残留键就是那条约定的反例，且下一个人加字段时会照着这个不完整的形状再漏一次。
    pub fn delete_team(&self, team_id: &str) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let team = inner
            .teams
            .get(team_id)
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        if team.state != TeamState::Sealed {
            // 状态用 `{:?}`：本文件里「把枚举写进错误句」一律是这个口径（`task {key} is {:?}`）。
            // 另起一个 enum→文本投影就等于造第二份口径，而它只在「恰好这一句」上生效。
            let state = team.state;
            return Err(conflict(format!(
                "team `{team_id}` is {state:?} and still owns member processes; close it before \
                 deleting — removing the row while members are running hides those processes from \
                 the only surface that can still show them"
            )));
        }
        self.store.delete_team(team_id)?;
        // 级联在库里完成；镜像必须跟着同一步走，否则下一帧 `teams()` 还看得见一行
        // 库里已经没有的队（那正是 `team_list` 的数据源）。
        //
        // 四个容器各清一次，用同一形状写出来才看得出「漏了哪个」：键的类型不同
        // （`String` / `TaskRef`），判据是同一个（「行属于这个队」）。`verification` 的
        // 键是成员 id（没有 `team_id` 列），所以先把该队的成员 id 收下来。
        let member_ids: Vec<String> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id)
            .map(|member| member.id.clone())
            .collect();
        inner.teams.remove(team_id);
        inner.members.retain(|_, member| member.team_id != team_id);
        inner.tasks.retain(|key, _| key.team_id != team_id);
        inner.verification.retain(|id, _| !member_ids.contains(id));
        Ok(())
    }
}
