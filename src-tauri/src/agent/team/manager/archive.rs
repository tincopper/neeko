use super::core::EVENT_CLOSE_MEMBER;
use super::core::{not_found, Inner, TeamManager};
use crate::agent::team::types::{MemberState, TaskRef, TeamTask, TeamTaskState};
use crate::common::error::AppError;

impl TeamManager {
    /// 归档一名成员（**调用方已持锁**）：`Offline` + `sealed_at` 落定 + 凭证作废 + 在飞任务回
    /// `pending`。
    ///
    /// 单成员关闭与整队关闭共用一个实现：两处各写一遍的话，「凭证到底清没清」这类问题的
    /// 答案会随入口而变（而它的症状只在成员用旧 token 调工具时才出现）。
    pub(super) fn archive_member(
        &self,
        inner: &mut Inner,
        member_id: &str,
        actor: &str,
        reason: &str,
        now: i64,
    ) -> Result<Vec<TaskRef>, AppError> {
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        let already_sealed = member.sealed_at.is_some();
        let had_credential = !member.token_hash.is_empty();

        let released = self.release_in_flight_tasks(inner, member_id, actor, now)?;

        // 两件事在**同一把锁的同一次写**里落地：用户意图（封存）+ 凭证作废。
        // 分成两次写就会有一个「已封存但仍能调工具」的窗口。
        //
        // 句柄**不在行上**：`terminal_id` 已随 v22 删列，活性一律问 `live_sessions`
        // （`view::MemberSessionLookup`）。所以这里不存在「清句柄」这一步，
        // 也不存在「已归档但还能点开」的窗口 —— 那个窗口是列存在时才有的事物。
        member.sealed_at = Some(member.sealed_at.unwrap_or(now));
        // 运行态归位：封存必然意味着「不再是可派活的成员」。这不是从进程推出来的
        // （进程早就不在了，见 `boot::reconcile`），而是封存这件事本身的定义。
        member.state = MemberState::Offline;
        // 凭证作废：`principals_from` 过滤空 hash ⇒ 旧 token 再也进不了门。
        // 端点要**重新组装**身份表才会看到这件事（`CredentialLedger::refresh`）。
        member.token_hash = String::new();
        if !already_sealed || had_credential {
            self.store.upsert_member(&member)?;
            inner.members.insert(member.id.clone(), member.clone());
        }

        if !already_sealed || had_credential || !released.is_empty() {
            self.audit(
                inner,
                &member.team_id,
                actor,
                EVENT_CLOSE_MEMBER,
                Some(member.id.clone()),
                Some(format!(
                    "{reason} released=[{}] at={now}",
                    released
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                )),
            )?;
        }
        Ok(released)
    }

    /// 把成员的**在飞任务**放回 `pending`（**调用方已持锁**）。
    ///
    /// `reclaim_count` **不变**：见 [`Self::finish_member_close`] 的「为什么不加」那一节。
    /// 每个被释放的任务各记一条审计（`subject = task_id`）—— 「t3 为什么回到 pending」
    /// 必须能按任务 id 查到，只写在成员行上就查不到。
    ///
    /// 审计行的 `subject` 只放队内 id 是安全的：同一行的 `team_id` 列就是另一半键，
    /// 所以「id 必须与 team_id 一起出现」在这张表上是**行级**满足的（不需要拼成 `tm/x`）。
    fn release_in_flight_tasks(
        &self,
        inner: &mut Inner,
        member_id: &str,
        actor: &str,
        now: i64,
    ) -> Result<Vec<TaskRef>, AppError> {
        let mut owned: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|task| task.owner.as_deref() == Some(member_id) && task.state.is_active())
            .cloned()
            .collect();
        owned.sort_by(|a, b| a.id.cmp(&b.id));

        let mut released = Vec::with_capacity(owned.len());
        for mut task in owned {
            let previous = format!("{:?}", task.state);
            task.state = TeamTaskState::Pending;
            task.owner = None;
            task.claimed_at = None;
            self.store.upsert_task(&task)?;
            inner.tasks.insert(task.key(), task.clone());
            self.audit(
                inner,
                &task.team_id,
                actor,
                EVENT_CLOSE_MEMBER,
                Some(task.id.clone()),
                Some(format!(
                    "{previous} → pending (owner {member_id} closed) at={now}"
                )),
            )?;
            released.push(task.key());
        }
        Ok(released)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 内部
    // ═══════════════════════════════════════════════════════════════════
}
