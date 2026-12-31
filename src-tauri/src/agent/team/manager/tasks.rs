use super::core::{conflict, invalid, not_found, renew_lease, Inner, TeamManager};
use super::core::{EVENT_CLAIM, EVENT_FORCE_DONE, EVENT_RETRY, EVENT_UPDATE};
use crate::agent::team::mcp::dispatch::assignee_value;
use crate::agent::team::mcp::schema::{spec_for, ToolName};
use crate::agent::team::types::{
    Artifact, ArtifactKind, DoneVerification, MemberRole, TaskRef, TeamTask, TeamTaskState,
    Workspace,
};
use crate::common::error::AppError;
use std::path::Path;

impl TeamManager {
    /// 认领任务（不变量 1 / 3）。
    pub fn claim_task(
        &self,
        key: &TaskRef,
        member_id: &str,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;

        // 不变量 1：只有 `pending` 可被认领。`claimed`/`in_progress` 已有 owner，
        // `blocked` 是冻结态，`proposed` 还必须先被队长 accept。
        if task.state != TeamTaskState::Pending {
            return Err(conflict(format!(
                "task {key} is {:?}, only pending can be claimed",
                task.state
            )));
        }
        // 指派闸门（v24 / R3）：有计划事实时**只有被指派者**能认领。
        //
        // 它只缩小候选集，不代替认领：下面的状态迁移与 `claimed_at` 照旧要执行。
        // 未指派（`None`）保持「谁先到谁得」—— 老任务全是 `None`，漏了这个分支会让
        // 它们再也没人能认领。
        //
        // `Conflict` 而不是 `Unsupported`：等一等 / 换个人就好（与 `target_blocked`
        // 同一类判据）。文案给出**下一步动作**（让队长改派），否则模型只能反复试探。
        if let Some(assignee) = &task.assignee {
            if assignee != member_id {
                return Err(conflict(format!(
                    "task {key} is assigned to {assignee}, not to {member_id}; ask the lead to \
                     retry it with a new assignee if ownership must move"
                )));
            }
        }
        // 跨队认领：owner 关系跨队毫无意义，且会让授权矩阵算错队伍。
        if member.team_id != task.team_id {
            return Err(conflict(format!(
                "member {member_id} belongs to {}, task {key} to {}",
                member.team_id, task.team_id
            )));
        }
        // 不变量 3：依赖必须在本队板上存在、且已 done。
        //
        // **跨队 id 不被当成依赖满足**：`depends_on` 里只有一个队内 id，所以解析时
        // 必须补上本队 —— 只按 id 找会让 A 队任务的 `t1` 被 B 队的 `t1` 满足
        // （判据：`depends_on_resolves_inside_the_team`）。
        // 「依赖不存在」抛 NotFound 而不是 Conflict：那是数据缺陷，不是瞬时冲突。
        for dependency in &task.depends_on {
            let dep_key = TaskRef::new(task.team_id.clone(), dependency.as_str());
            let dep = inner
                .tasks
                .get(&dep_key)
                .ok_or_else(|| not_found(format!("dependency {dep_key}")))?;
            if dep.state != TeamTaskState::Done {
                return Err(conflict(format!(
                    "dependency {dep_key} is {:?}, not done",
                    dep.state
                )));
            }
        }

        task.state = TeamTaskState::Claimed;
        task.owner = Some(member.id.clone());
        task.claimed_at = Some(now);

        // 取证按任务重置：上一件任务的 `Verified` 不得延续到新任务。
        // 否则「成员完成过 t1」会让 t2 在还没声明前就显示「已验证」——
        // 那正是「完成的唯一权威是任务板」要禁止的事。
        inner
            .verification
            .insert(member.id, DoneVerification::Unverified);

        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            member_id,
            EVENT_CLAIM,
            Some(task.id.clone()),
            None,
        )?;
        Ok(task)
    }

    /// 改任务的 `workspace`（不变量 5：`state != pending` 后不可变）。
    pub fn set_task_workspace(
        &self,
        key: &TaskRef,
        workspace: Workspace,
        actor: &str,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;

        // 不变量 5：一旦被认领，workspace 就是成员的 cwd —— 改它等于让产物落在
        // 一个没人看过的地方。只允许在 `pending` 时指定。
        if task.state != TeamTaskState::Pending {
            return Err(conflict(format!(
                "task {key} is {:?}, workspace is immutable after claim",
                task.state
            )));
        }

        task.workspace = workspace;
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            actor,
            EVENT_UPDATE,
            Some(task.id.clone()),
            Some("workspace".to_owned()),
        )?;
        Ok(task)
    }

    /// 显式更新任务状态（L2）。**只有 owner 能改自己的任务**。
    ///
    /// `summary` 为 `Some` 时更新摘要，`None` 时保持原值（不提供「清空」语义：
    /// 摘要被清掉会让板上那一行失去唯一上下文）。
    pub fn update_task(
        &self,
        key: &TaskRef,
        actor: &str,
        new_state: TeamTaskState,
        summary: Option<&str>,
        artifacts: Option<&[Artifact]>,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let actor_member = inner
            .members
            .get(actor)
            .cloned()
            .ok_or_else(|| not_found(format!("member {actor}")))?;

        // 不变量 2：`done`（以及 failed 等一切显式声明）只能由 owner 触达。
        // 队长越过 owner 的唯一路径是 [`Self::force_done`]，那条路径会记审计。
        if task.owner.as_deref() != Some(actor) {
            return Err(conflict(format!(
                "task {key} is owned by {:?}, not {actor}",
                task.owner
            )));
        }
        // 吸收态：已完成的判死不可撤销（否则「done」可以被悄悄改回进行中）。
        if task.state.is_terminal() {
            return Err(conflict(format!("task {key} is already {:?}", task.state)));
        }
        // 合法目标态：owner 能做的只有「继续/等审批/完成/失败」。
        // `pending`/`claimed`/`blocked` 由系统或队长路径负责，`proposed` 是另一种起点。
        if !matches!(
            new_state,
            TeamTaskState::InProgress
                | TeamTaskState::AwaitingApproval
                | TeamTaskState::Done
                | TeamTaskState::Failed
        ) {
            return Err(invalid(format!(
                "owner cannot move task {key} to {new_state:?}"
            )));
        }
        // 任务必须真的在 owner 手里（`pending` 先 claim，`proposed` 先 accept）。
        if !task.state.is_active() {
            return Err(conflict(format!(
                "task {key} is {:?}, claim it first",
                task.state
            )));
        }

        // R3：summary 超限在**入口拒绝**（不是静默截断）—— 拒绝文案给出可行动的下一步
        // （写进共享区，artifacts 带路径，summary 只留结论）。恰好等于上限通过（闭区间）。
        // 校验在锁内做不了 I/O 之外的事，纯长度判定无副作用。
        if let Some(summary) = summary {
            Self::ensure_summary_fits(summary)?;
        }
        task.state = new_state;
        if let Some(summary) = summary {
            task.summary = Some(summary.to_owned());
            // 新写入不再产生截断：能写进来就是没截（store 层的 clamp 降级为兜底）。
            task.summary_truncated = false;
        }
        // R2：artifacts 是**声明当前产物集的增量**（追加 + 按 (kind, value) 去重）——
        // 逐轮汇报不丢早先引用过的路径；`None` = 本轮不动既有产物。
        if let Some(incoming) = artifacts {
            self.validate_artifacts(&inner, &task.team_id, incoming)?;
            if incoming.is_empty() {
                // 空数组 = 声明「当前产物集为空」：显式清空，不是 no-op。
                task.artifacts.clear();
            } else {
                for artifact in incoming {
                    if !task.artifacts.contains(artifact) {
                        task.artifacts.push(artifact.clone());
                    }
                }
            }
        }
        // 显式更新本身就是活性证据（见 `renew_lease`）。
        renew_lease(&mut task, now);

        if new_state == TeamTaskState::Done {
            inner
                .verification
                .insert(actor_member.id, DoneVerification::Verified);
        }
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            actor,
            EVENT_UPDATE,
            Some(task.id.clone()),
            Some(format!("state={new_state:?} at={now}")),
        )?;
        Ok(task)
    }

    /// 队长越过 owner 判 `done`，**必须记审计**（不变量 2）。
    pub fn force_done(
        &self,
        key: &TaskRef,
        actor: &str,
        reason: &str,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let lead = inner
            .members
            .get(actor)
            .cloned()
            .ok_or_else(|| not_found(format!("member {actor}")))?;

        // 授权矩阵（design §3.2）：只有本队队长能 force_done。
        if lead.role != MemberRole::Lead || lead.team_id != task.team_id {
            return Err(conflict(format!(
                "member {actor} is not the lead of {}",
                task.team_id
            )));
        }
        // 只有「在干活」的任务能被判死：`pending` 没人做过，终态不该被改写。
        if !task.state.is_active() {
            return Err(conflict(format!(
                "task {key} is {:?}, cannot force_done",
                task.state
            )));
        }

        let previous = format!("{:?} owner={:?}", task.state, task.owner);
        task.state = TeamTaskState::Done;
        if let Some(owner) = &task.owner {
            inner
                .verification
                .insert(owner.clone(), DoneVerification::Verified);
        }
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            &lead.id,
            EVENT_FORCE_DONE,
            Some(task.id.clone()),
            Some(format!("{previous} reason={reason} at={now}")),
        )?;
        Ok(task)
    }

    /// 重试一个**失败或冻结**的任务：放回 `pending`，预算清零（R1-R3，2026-11-13 裁决）。
    ///
    /// # 状态门与「预算」语义
    ///
    /// 允许的起点只有 `failed` / `blocked`：前者是成员显式声明的失败，后者是自动回收
    /// 超限后的冻结（自动回收对它已永久关闭，人工重试是唯一出路）。`done` 拒绝 ——
    /// 重开等于撤销「完成」这一声明，正确动作是建新任务并声明依赖；其余在飞态
    /// （`pending` / `claimed` / `in_progress` / `awaiting_approval` / `proposed`）
    /// 不是「失败了」，重试它们只会把还活着的活搅乱。
    ///
    /// `reclaim_count = 0` 是**人工重试 = 新预算**：计数衡量的是「这块板自己反复失败」，
    /// 人已经介入并做了裁决，让旧计数压着新尝试只会逼用户重建任务、丢掉上下文。
    /// 归零之后仍受 [`MAX_RECLAIM_COUNT`] 约束 —— 重试不引入无限重试（R6）。
    ///
    /// `summary` / `body`（以及未改派时的 `assignee`）一律不动：交接内容是重试的
    /// 价值本身。
    ///
    /// # 改派校验只有一份
    ///
    /// `assignee` 的寻址与校验（本队成员 / 计划成员 `name@{team}`）在
    /// [`crate::agent::team::mcp::dispatch::assignee_value`] —— `task_create` 的必填
    /// 指派与这里的可选改派共用同一实现，本地命令不再需要第二份。它在**锁外**调用：
    /// 它自己要读成员镜像，在写锁内调它会死锁。
    pub fn retry_task(
        &self,
        key: &TaskRef,
        actor: &str,
        assignee: Option<&str>,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        // R3 改派：先在锁外校验（它内部读镜像；写锁内调用 = 同线程读锁死锁）。
        let assignee = match assignee {
            None => None,
            Some(raw) => Some(assignee_value(
                self,
                &key.team_id,
                spec_for(ToolName::TaskRetry).wire,
                raw,
            )?),
        };
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let actor_member = inner
            .members
            .get(actor)
            .cloned()
            .ok_or_else(|| not_found(format!("member {actor}")))?;

        // 授权矩阵（design §3.2）：只有本队队长能重试。MCP 侧另有逐格授权；manager
        // 侧与 `force_done` 同一条判据 —— 本地命令与工具面共用它，谁都不能绕开。
        if actor_member.role != MemberRole::Lead || actor_member.team_id != task.team_id {
            return Err(conflict(format!(
                "member {actor} is not the lead of {}",
                task.team_id
            )));
        }
        // 状态门：`done` 单独一条文案（它要指出「建新任务」这个可行动的下一步），
        // 其余非 failed/blocked 一条总述 —— 两者都是 `Conflict`（等一等 / 换个动作就好）。
        let previous = task.state;
        if previous == TeamTaskState::Done {
            return Err(conflict(format!(
                "task {key} is done; done is final — create a new task with \
                 `task_create` and declare `depends_on` on this one instead of reopening it"
            )));
        }
        if !matches!(previous, TeamTaskState::Failed | TeamTaskState::Blocked) {
            return Err(conflict(format!(
                "task {key} is {previous:?}; only failed/blocked tasks can be retried"
            )));
        }
        if let Some(assignee) = assignee {
            task.assignee = Some(assignee);
        }

        task.state = TeamTaskState::Pending;
        task.owner = None;
        task.claimed_at = None;
        task.reclaim_count = 0;
        // summary 与 `summary_truncated` 一律不动：重试的价值就是交接内容原样留给下一个人
        // —— 老行（曾被静默截断）的标记也不能被一次无关的重写洗掉。
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            actor,
            EVENT_RETRY,
            Some(task.id.clone()),
            Some(format!("{previous:?} → pending at={now}")),
        )?;
        Ok(task)
    }

    /// R3：summary 的 4 KiB 上限在**写入入口拒绝**（不是静默截断）。
    ///
    /// 文案给出可行动的下一步：长内容写进共享区（成员 env 里的 `NEEKO_TEAM_SHARE_DIR`），
    /// 用 `task_update` 的 `artifacts`（kind `"path"`）带路径，summary 只留结论。
    /// 恰好等于上限通过（闭区间 —— 「正好 4 KiB 的结论」是合法的）。
    fn ensure_summary_fits(summary: &str) -> Result<(), AppError> {
        if summary.len() <= crate::agent::team::store::SUMMARY_MAX_BYTES {
            return Ok(());
        }
        Err(AppError::InvalidInput(format!(
        "summary is {} bytes, over the {}-byte hard cap. Keep the summary to a conclusion only, \
         and hand off long content by reference: write the details into the team share area \
         (${}) and attach the file path via `task_update` `artifacts` (kind \"path\")",
        summary.len(),
        crate::agent::team::store::SUMMARY_MAX_BYTES,
        crate::agent::team::identity::TEAM_SHARE_DIR_ENV,
    )))
    }

    /// R2 / 红线 8：`path` 类 artifacts 必须是**绝对路径**，canonicalize 之后必须落在允许根
    /// （团队根 / 共享区）之内；`commit` / `pull_request` 只做非空校验。相对路径明确拒绝 ——
    /// 「按 cwd 猜」会把同一个文件在两个成员嘴里变成两个身份。
    ///
    /// I/O（canonicalize）在 manager 的调用方都已在阻塞池里（红线 3）；共享区根取
    /// [`TeamManager` 的 `share_root`](Self::with_share_root)，与执行层的 provisioning 同源。
    fn validate_artifacts(
        &self,
        inner: &Inner,
        team_id: &str,
        artifacts: &[Artifact],
    ) -> Result<(), AppError> {
        let team = inner
            .teams
            .get(team_id)
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        // 根也走 canonicalize（红线 8 的同一条）：macOS 上 `/var/...` 与 `/private/var/...`
        // 是同一个目录的两种字符串身份，不规范化就是「成员写进了团队根却被判越界」。
        let team_root =
            std::fs::canonicalize(&team.project_path).unwrap_or_else(|_| team.project_path.clone());
        let share_dir = crate::common::paths::team_share_dir_under(&self.share_root, team_id);
        let share_root = std::fs::canonicalize(&share_dir).ok();
        for artifact in artifacts {
            match artifact.kind {
                ArtifactKind::Commit | ArtifactKind::PullRequest => {
                    if artifact.value.trim().is_empty() {
                        return Err(AppError::InvalidInput(format!(
                            "artifact value for kind `{:?}` must be non-empty",
                            artifact.kind
                        )));
                    }
                }
                ArtifactKind::Path => {
                    let raw = Path::new(&artifact.value);
                    if !raw.is_absolute() {
                        return Err(AppError::InvalidInput(format!(
                        "artifact path `{}` must be absolute (relative paths are rejected — the \
                         member's cwd is not part of the contract); write it under the team root \
                         or the share area (${})",
                        artifact.value,
                        crate::agent::team::identity::TEAM_SHARE_DIR_ENV,
                    )));
                    }
                    let resolved = std::fs::canonicalize(raw).map_err(|err| {
                        AppError::InvalidInput(format!(
                        "artifact path `{}` does not exist ({err}): reference a file you actually \
                         wrote, under the team root or the share area (${})",
                        artifact.value,
                        crate::agent::team::identity::TEAM_SHARE_DIR_ENV,
                    ))
                    })?;
                    let under_share = share_root
                        .as_ref()
                        .is_some_and(|root| resolved.starts_with(root));
                    if !resolved.starts_with(&team_root) && !under_share {
                        return Err(AppError::InvalidInput(format!(
                        "artifact path `{}` resolves outside the allowed roots (team root {} or \
                         the share area {})",
                        artifact.value,
                        team_root.display(),
                        share_dir.display(),
                    )));
                    }
                }
            }
        }
        Ok(())
    }
}
