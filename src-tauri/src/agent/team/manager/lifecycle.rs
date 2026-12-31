use super::core::{conflict, invalid, is_reporting_member_state, not_found, Inner, TeamManager};
use super::core::{EVENT_RENAME_TEAM, EVENT_RETARGET_WORKSPACE};
use crate::agent::team::types::{
    MemberRole, MemberState, Team, TeamMember, TeamTask, TeamTaskState,
};
use crate::common::error::AppError;
use std::path::Path;

impl TeamManager {
    /// 建队。id 冲突一律拒绝（覆盖写会静默丢掉整队状态）。
    pub fn create_team(&self, team: Team) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        self.insert_team(&mut inner, team)
    }

    /// 建队 + 队长成员，**一次写入**（「以队长身份开会话」的落库点）。
    ///
    /// # 为什么不是 `create_team` + `add_member`
    ///
    /// 两步之间失败会留下一个**没有队长**的团队：授权矩阵里所有 Lead 操作从此无人可做，
    /// 而它看起来和正常团队一样（`team_status` 里只有成员列表短一截）。一次锁内写完，
    /// 这个中间态就不存在。
    ///
    /// 拒绝条件与两个单步方法相同（id 冲突 / 队长唯一），且都由**同一组**私有 helper
    /// 裁决 —— 两处各写一遍的话，「第二个队长」这条规则的例外会出现在写入路径不同的那一侧。
    pub fn create_team_with_lead(&self, team: Team, lead: TeamMember) -> Result<(), AppError> {
        if lead.team_id != team.id {
            return Err(AppError::InvalidInput(format!(
                "lead {} belongs to team {}, not {}",
                lead.id, lead.team_id, team.id
            )));
        }
        if lead.role != MemberRole::Lead {
            return Err(AppError::InvalidInput(format!(
                "member {} must have the lead role to be created together with its team",
                lead.id
            )));
        }
        let mut inner = self.lock_writing();
        self.insert_team(&mut inner, team)?;
        self.insert_member(&mut inner, lead)
    }

    /// 加入一名成员。
    ///
    /// 一个团队**只有一个队长**（design §2 的「一名队长 + N 名成员」）：
    /// 第二个 `Lead` 被拒，否则授权矩阵会出现两个都能 `close` 的主体。
    pub fn add_member(&self, member: TeamMember) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        self.insert_member(&mut inner, member)
    }

    /// 写入一条团队行（**调用方已持锁**）。
    fn insert_team(&self, inner: &mut Inner, team: Team) -> Result<(), AppError> {
        if inner.teams.contains_key(&team.id) {
            return Err(conflict(format!("team {} already exists", team.id)));
        }
        self.store.upsert_team(&team)?;
        inner.teams.insert(team.id.clone(), team);
        Ok(())
    }

    /// 写入一条成员行（**调用方已持锁**）：团队必须存在、id 唯一、一队只有一个队长。
    fn insert_member(&self, inner: &mut Inner, member: TeamMember) -> Result<(), AppError> {
        if !inner.teams.contains_key(&member.team_id) {
            return Err(not_found(format!("team {}", member.team_id)));
        }
        if inner.members.contains_key(&member.id) {
            return Err(conflict(format!("member {} already exists", member.id)));
        }
        if member.role == MemberRole::Lead
            && inner
                .members
                .values()
                .any(|m| m.team_id == member.team_id && m.role == MemberRole::Lead)
        {
            return Err(conflict(format!(
                "team {} already has a lead",
                member.team_id
            )));
        }
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(())
    }

    /// 派活。只接受 `pending` / `proposed` 作为初态（其它状态必须由迁移到达）。
    pub fn create_task(&self, task: TeamTask) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        if !inner.teams.contains_key(&task.team_id) {
            return Err(not_found(format!("team {}", task.team_id)));
        }
        // 唯一性判据是 `(team_id, id)`：别的队的同名任务不是冲突（每个队的板都从 t1 开始）。
        if inner.tasks.contains_key(&task.key()) {
            return Err(conflict(format!("task {} already exists", task.key())));
        }
        if !matches!(task.state, TeamTaskState::Pending | TeamTaskState::Proposed) {
            return Err(invalid(format!(
                "task {} must start pending or proposed, got {:?}",
                task.key(),
                task.state
            )));
        }
        // `lease_ttl <= 0` 会让任务一被认领就到期，看起来像「成员永远在丢失任务」。
        if task.lease_ttl <= 0 {
            return Err(invalid(format!(
                "task {} lease_ttl must be positive, got {}",
                task.key(),
                task.lease_ttl
            )));
        }
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        Ok(task)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 迁移（唯一写入口）
    // ═══════════════════════════════════════════════════════════════════

    /// 恢复一名成员的**运行态**：终态（`offline` / `done` / `failed`）回到 `spawned`。
    ///
    /// # 为什么必须写这一下
    ///
    /// 新起的进程并不 `offline`，但成员行上还留着重启前归位写的 `offline`。不写回
    /// `spawned` 会有两个后果：`finish_team_close` 会把一个**正在跑**的成员当成「已经死了」，
    /// 于是在关队时提前 seal（进程还在、团队已封存）；花名册也会把一个活会话显示成离线。
    ///
    /// 三条边界：
    ///
    /// | 情形 | 行为 |
    /// | --- | --- |
    /// | 已经在描述**当前进程**（`spawned` / `running` / `awaiting` / `idle`） | **no-op**（重复恢复幂等，不写库不审计） |
    /// | 已封存（`sealed_at` 有值） | **no-op**：封存是用户意图，恢复不得把它翻回运行态 |
    /// | 终态**或 `stalled`**，且未封存 | `state = spawned` + 一条 `resume_member` 审计 |
    ///
    /// `stalled` 必须与终态同侧：它是**活性裁决**（「这么久没说话」），而恢复起的是一个
    /// 新进程 —— 留着旧裁决会让花名册一直显示「停滞」，而那个判断针对的进程早已不在。
    ///
    /// `token_hash` **不在这里动**：凭证由 `CredentialLedger::admit` 在起进程的同一个
    /// 动作里签发（“签发 + 认门”是一个动作，见 `execution::CredentialLedger` 的文档）。
    pub fn mark_member_resumed(&self, member_id: &str, now: i64) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        // 封存后的成员永远不是「可恢复的」：即使有人错把它交给本函数，也不得把用户
        // 关掉的成员翻回运行态（判据 `resume_never_clears_the_seal`）。
        if member.sealed_at.is_some() || is_reporting_member_state(member.state) {
            return Ok(());
        }
        let native = member
            .agent_session_id
            .clone()
            .unwrap_or_else(|| "-".to_owned());
        member.state = MemberState::Spawned;
        // 库先写、镜像后改（与本文件其它写路径同一纪律）。
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member.clone());
        self.audit(
            &mut inner,
            &member.team_id,
            crate::agent::team::resume::LOCAL_ACTOR,
            crate::agent::team::resume::EVENT_RESUME_MEMBER,
            Some(member.id.clone()),
            Some(format!("native={native} → Spawned at={now}")),
        )?;
        Ok(())
    }

    /// 记一条 `team_resume` 的流水账（一次调用**恰好一条**，detail 由调用方拼好）。
    ///
    /// 与 [`Self::mark_member_resumed`] 分开：那份是逐成员的事实（台账），这份是**这次动作**
    /// 的全景（谁被跳过、谁只能新开、谁起不来）。写在循环之后，所以它不会在逐成员失败时
    /// 丢掉 —— 一个成员起不来不能让整次恢复连记录都没了。
    pub fn record_team_resume(&self, team_id: &str, detail: String) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        if !inner.teams.contains_key(team_id) {
            return Err(not_found(format!("team {team_id}")));
        }
        self.audit(
            &mut inner,
            team_id,
            crate::agent::team::resume::LOCAL_ACTOR,
            crate::agent::team::resume::EVENT_RESUME_TEAM,
            None,
            Some(detail),
        )
    }

    /// 改团队的**显示名**（面板列表行上的「重命名」）。
    ///
    /// # 为什么它是唯一「任何状态都允许」的团队级写
    ///
    /// 名字**不参与任何判据**：`team_close` 不看它、`team_resume` 不看它、授权矩阵也不看它
    /// （那是 `role` 与 `token_hash` 的事）。所以「已封存的队是只读快照」这条纪律在这里
    /// 不成立 —— 封存锁住的是**进程与恢复**，不是用户给这一行贴的标签；而列表里大多数行
    /// 正是封存的队，拒绝它们等于让「名字起错了」永远修不回来。
    ///
    /// 唯一的拒绝条件是**名字本身不合规**（[`crate::agent::team::name::validate_team_name`]：
    /// 空 / 控制字符 / 超长 ⇒ `InvalidInput`）：空串会渲染成一个点不中的空行，换行会打断
    /// 成员 preamble 的行结构，而超长名字能把 `team_list` 的单次载荷推过红线 4 的上界。
    /// 判据与**建队**是同一份（`name::resolve_name` → 同一个校验器）。
    /// 缺省名在**建队**那一步派生，本层不派生。
    ///
    /// # 幂等
    ///
    /// 改成同名 ⇒ `Ok` 且**不写审计**：面板的重复提交不该在事件流里刷出 N 条记录。
    /// （写锁仍在，所以代数照推、脉冲照发 —— 那是 [`Self::lock_writing`] 的结构事实，
    /// 一次 no-op 写不会让任何人看到错的状态。）
    pub fn rename_team(&self, team_id: &str, name: &str) -> Result<(), AppError> {
        // 校验在锁外：它是纯函数，没必要抱着写锁跑。
        let next = crate::agent::team::name::validate_team_name("team_rename", name)?;
        let mut inner = self.lock_writing();
        let mut team = inner
            .teams
            .get(team_id)
            .cloned()
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        if team.name == next {
            return Ok(());
        }
        let previous = std::mem::replace(&mut team.name, next.clone());
        // 库先写、镜像后改（与本文件其它写路径同一纪律）。
        self.store.upsert_team(&team)?;
        inner.teams.insert(team.id.clone(), team);
        self.audit(
            &mut inner,
            team_id,
            crate::agent::team::resume::LOCAL_ACTOR,
            EVENT_RENAME_TEAM,
            None,
            Some(format!("name: `{previous}` → `{next}`")),
        )
    }

    /// worktree 改名：把所有「工作区身份 == `from`」的团队改指 `to`。返回改了几行。
    ///
    /// 匹配判据是**逐字相等**（两侧都是 `CheckoutPath::identity()` 字符串：建队时用 `repo`
    /// 身份落库、工作树行也产出身份渲染），这里**不做**路径归一 —— 红线 12：归一只有一个
    /// 出口（`CheckoutPath::resolve`），第二份归一就是第二个身份。
    ///
    /// 纪律与 [`Self::rename_team`] 一致：库先写、镜像后改、再写审计；[`Self::lock_writing`]
    /// 的 `Drop` 照旧推代数并发一次脉冲（前端团队列表因此自动刷新）。
    ///
    /// 幂等：`from == to` / 无命中 ⇒ `0`（无命中仍会因写锁而推一次代数与脉冲 —— 那是
    /// [`Self::lock_writing`] 的结构事实，不是本方法的额外语义）。
    ///
    /// # 为什么不校验工作树归属
    ///
    /// 这里的地址是**旧**地址：调用时目录已经改名完成，旧路径已不存在，任何
    /// 「这个路径真是一棵树吗」的校验都会以「路径不存在」失败 —— 那会把一次已成功的
    /// 改名变成半途而废。归属校验在团队**创建**时做一次（`start_team_session` 的
    /// `resolve_workspace_target`），这里只做同一次重命名的后半段（由组合根编排）。
    pub fn retarget_workspace(&self, from: &Path, to: &Path) -> Result<usize, AppError> {
        if from == to {
            return Ok(0);
        }
        let mut inner = self.lock_writing();
        let team_ids: Vec<String> = inner
            .teams
            .values()
            .filter(|team| team.workspace_worktree.as_deref() == Some(from))
            .map(|team| team.id.clone())
            .collect();
        if team_ids.is_empty() {
            return Ok(0);
        }
        for team_id in &team_ids {
            let Some(mut team) = inner.teams.get(team_id).cloned() else {
                continue;
            };
            team.workspace_worktree = Some(to.to_path_buf());
            // 库先写、镜像后改（与本文件其它写路径同一纪律）。
            self.store.upsert_team(&team)?;
            inner.teams.insert(team.id.clone(), team.clone());
            self.audit(
                &mut inner,
                &team.id,
                crate::agent::team::resume::LOCAL_ACTOR,
                EVENT_RETARGET_WORKSPACE,
                None,
                Some(format!(
                    "workspace: `{}` → `{}`",
                    from.display(),
                    to.display()
                )),
            )?;
        }
        Ok(team_ids.len())
    }
}
