use super::core::{lead_id_in, TaskCounts, TeamManager};
use crate::agent::team::store::TeamEventRecord;
use crate::agent::team::types::{
    DoneVerification, MemberRole, TaskRef, Team, TeamMember, TeamTask, TeamTaskState,
};
use crate::common::error::AppError;

impl TeamManager {
    /// 读一个团队。
    #[must_use]
    pub fn team(&self, team_id: &str) -> Option<Team> {
        self.inner.lock().teams.get(team_id).cloned()
    }

    /// 读一名成员。
    #[must_use]
    pub fn member(&self, member_id: &str) -> Option<TeamMember> {
        self.inner.lock().members.get(member_id).cloned()
    }

    /// 读**一个团队**的全部成员（含队长、含已封存的），按 id 排序。
    ///
    /// # 为什么在 manager 上而不是让调用方 `store().list_members()`
    ///
    /// 两个读者（`view::roster` 与 `resume::resume_team`）要的是同一件事：镜像里的当前
    /// 花名册。走得库的读路径会多一次同步 I/O（要进阻塞池，红线 3），而花名册本来就是
    /// `load` 时 hydrate 进镜像的 —— 再读一次库只是把同一份事实抄两遍。
    ///
    /// 排序是**契约**：`HashMap` 的迭代顺序不稳定，而恢复报告 / 审计的顺序必须是确定的
    /// （两次调用看到两个顺序会让 diff 变成噪声）。
    #[must_use]
    pub fn members_of(&self, team_id: &str) -> Vec<TeamMember> {
        let inner = self.inner.lock();
        let mut members: Vec<TeamMember> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id)
            .cloned()
            .collect();
        members.sort_by(|a, b| a.id.cmp(&b.id));
        members
    }

    /// 读一个任务（**必须同时给队与 id**，见 [`TaskRef`]）。
    ///
    /// 签名里没有「只给 id」的形态是刻意的：`t1` 在每个队都存在，只给 id 的查询要么
    /// 需要猜一个队、要么需要遍历全部队再挑一条 —— 两种都会把「读到别队的同名任务」
    /// 变成一个随时可能发生的事故（判据：`a_task_id_is_only_unique_inside_its_team`）。
    #[must_use]
    pub fn task(&self, key: &TaskRef) -> Option<TeamTask> {
        self.inner.lock().tasks.get(key).cloned()
    }

    /// 读**全部**团队行（按 id 排序），供 `view::list_teams` 这类跨队读路径用。
    ///
    /// 只读内存镜像：团队行是 `load` 时期 hydrate 的，与库同一把锁内一起改。排序在这里做是
    /// 为了让调用方看到的是一个**稳定集合**（`HashMap` 的遍历顺序不稳定，而排序口径 ——
    /// 「最近的在前」—— 属于展示层，见 `view::list_teams`）。
    #[must_use]
    pub fn teams(&self) -> Vec<Team> {
        let inner = self.inner.lock();
        let mut teams: Vec<Team> = inner.teams.values().cloned().collect();
        teams.sort_by(|a, b| a.id.cmp(&b.id));
        teams
    }

    /// 团队的**成员数（不含队长）**。
    ///
    /// 用途只有两处，且必须同源：`team_spawn` 的上限判据与 `team_options` 的
    /// `memberCount`（队长据此算「还能加几个」）。写两份计数必然有一份把队长也算进去 ——
    /// 而那种偏差只在“刚好卡在上限”时显形。
    ///
    /// 只读内存镜像（锁内无 I/O）：花名册是 `load` 时期建的，与库同一把锁内一起改。
    /// 已 `Offline` 的成员仍计入 —— 它在花名册上占着名字与 `max_members` 的名额，
    /// 直到被 `team_close` 归档（否则一个反复起不来的 CLI 可以无限重试）。
    #[must_use]
    pub fn member_count(&self, team_id: &str) -> u32 {
        let inner = self.inner.lock();
        let count = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id && member.role == MemberRole::Worker)
            .count();
        u32::try_from(count).unwrap_or(u32::MAX)
    }

    /// 团队的**队长成员 id**（`None` = 该队没有队长行）。
    ///
    /// 真相源是 `team_member.role == Lead`，与关闭路径上的审计 `actor`（[`lead_of`]）
    /// 共用同一个判据函数（[`lead_id_in`]）—— 两处各数一遍会造出「两个队长」。
    ///
    /// 侧栏用它把“谁是队长”与 live 会话归属求交（红线 17：会话层不存队长身份，
    /// 那份副本一旦陈旧就会让侧栏接管一个已经不存在的队长会话）。
    /// 与 [`Self::member_count`] 同一种镜像读法（锁内无 I/O）。
    #[must_use]
    pub fn lead_member_id(&self, team_id: &str) -> Option<String> {
        let inner = self.inner.lock();
        lead_id_in(&inner, team_id)
    }

    /// 任务板的三个计数（`team_list` 这类**只需要数字**的读路径用它）。
    ///
    /// # 为什么不是 `tasks(team_id).len()`
    ///
    /// [`Self::tasks`] 会在锁内把整段任务行 clone 出来。对「要板视图」的调用方那是必需的，
    /// 对「要三个数字」的调用方则是把红线 4 的时间维度破了：`team_list` 每次面板脉冲都会走，
    /// 而它要的只是 `total` / `open` / `done`。
    ///
    /// 判据的口径与 `view::team_status_view` **一致**（未终结 = 非 `done` / `failed` /
    /// `blocked`），因为两处用的是同一个判据函数（[`is_terminal_task`]）。
    #[must_use]
    pub fn task_counts(&self, team_id: &str) -> TaskCounts {
        let inner = self.inner.lock();
        let mut counts = TaskCounts::default();
        for task in inner.tasks.values().filter(|task| task.team_id == team_id) {
            counts.total += 1;
            if !task.state.is_terminal() {
                counts.open += 1;
            }
            if task.state == TeamTaskState::Done {
                counts.done += 1;
            }
        }
        counts
    }

    /// 板上是否还有**未终结**任务指派给这个成员（`team_spawn` 的人数护栏）。
    ///
    /// 判据用同一个 [`is_terminal_task`]：`done` / `failed` / `blocked` 的任务不该再为它
    /// 起进程（那是重试/改派，属于另一条路径）。这里只答「有没有」而不返回整行 ——
    /// 调用方不需要任务内容，把整段 `TeamTask` clone 出来只是给红线 4 添一个时间维度。
    #[must_use]
    pub fn has_open_assignment(&self, team_id: &str, member_id: &str) -> bool {
        let inner = self.inner.lock();
        inner.tasks.values().any(|task| {
            task.team_id == team_id
                && !task.state.is_terminal()
                && task.assignee.as_deref() == Some(member_id)
        })
    }

    /// 读团队全部任务（板视图），按 id 排序。
    #[must_use]
    pub fn tasks(&self, team_id: &str) -> Vec<TeamTask> {
        let inner = self.inner.lock();
        let mut out: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|t| t.team_id == team_id)
            .cloned()
            .collect();
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }

    /// 读一名成员 **+ 它的取证水位线**，两者在**同一把锁内**取出。
    ///
    /// 分成两次读（[`Self::member`] + [`Self::verification`]）会让快照里出现自相矛盾的
    /// 组合：`claim_task` 会把取证重置为 `Unverified`，两次读之间插进一次认领就会得到
    /// 「刚认领了 t2 但取证已验证」的行 —— 而 `team_wait` 的判据正是读这两列。
    #[must_use]
    pub fn member_with_verification(
        &self,
        member_id: &str,
    ) -> Option<(TeamMember, DoneVerification)> {
        let inner = self.inner.lock();
        let member = inner.members.get(member_id)?.clone();
        let verification = inner
            .verification
            .get(member_id)
            .copied()
            .unwrap_or(DoneVerification::Unverified);
        Some((member, verification))
    }

    /// 成员的取证水位线；未知成员返回 `None`。
    #[must_use]
    pub fn verification(&self, member_id: &str) -> Option<DoneVerification> {
        let inner = self.inner.lock();
        if !inner.members.contains_key(member_id) {
            return None;
        }
        Some(
            inner
                .verification
                .get(member_id)
                .copied()
                .unwrap_or(DoneVerification::Unverified),
        )
    }

    /// 团队的审计记录（按写入顺序）。
    pub fn events(&self, team_id: &str) -> Result<Vec<TeamEventRecord>, AppError> {
        Ok(self.store.list_events(team_id)?)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 建（团队 / 成员 / 任务）
    // ═══════════════════════════════════════════════════════════════════
}
