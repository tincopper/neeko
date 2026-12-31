use super::core::{is_terminal_member, TeamManager, EVENT_BOOT_RECONCILE, RECONCILE_ACTOR};
use crate::agent::team::types::{MemberState, Team, TeamState};
use crate::common::error::AppError;

/// 一个团队的启动归位结果（只有真的改过才会出现在报告里）。
///
/// 仅日志消费（组合根 `format!` 打印），不是跨栈 wire 契约 —— 不派生 `Serialize`。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TeamReconcile {
    /// 团队 id。
    pub team_id: String,
    /// 被归位到 `offline` 的成员数（进程不可能跨重启存活）。
    pub members_offline: usize,
    /// 被清空凭证的成员数（撤销跨重启幽灵授权）。
    pub credentials_revoked: usize,
    /// `closing → open`：收尾者已随进程消失，这个队必须回到可操作状态。
    pub reopened: bool,
}

/// 启动归位报告：只含**真的改过**的团队（干净启动是空报告）。
///
/// 仅日志消费（组合根 `format!` 打印），不是跨栈 wire 契约 —— 不派生 `Serialize`。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BootReconcile {
    /// 有变化的团队（按 id 排序：报告不随 HashMap 迭代顺序摆动）。
    pub teams: Vec<TeamReconcile>,
}

impl BootReconcile {
    /// 有没有任何变化（组合根据此决定日志级别：干净启动不该吵）。
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.teams.is_empty()
    }
}

impl TeamManager {
    /// 启动归位：把上一个进程留下的运行态变回事实（成员 `offline`、凭证作废、
    /// `closing → open`）。见 [`BootReconcile`] 的字段文档与模块级说明。
    ///
    /// # 为什么收在这里，而不是散成「成员 / 团队」两个写接口
    ///
    /// 归位是**一次**批量写：同一件事在三张表上的一致性（成员、团队、审计）只有在一把锁
    /// 里才能成立。分开写就会有一个「成员都 offline 了、团队还是 closing」的中间态，
    /// 而那个中间态会让第一次 `team_close` 重试走到「没有活成员」的路径上。
    ///
    /// # 幂等
    ///
    /// 已经是目标形态的行不写、不审计 —— 第二次调用是空操作（返回空报告）。
    /// `sealed_at` 一律**不碰**：它是用户意图，重启既不能撤销也不能伪造。
    ///
    /// 时刻不外传：审计行自己盖时间戳（[`crate::common::utils::time::now_millis`]），归位**不写入任何时刻字段** ——
    /// 所以这个函数没有 `now` 参数（少一个可以传错的数）。
    pub fn reconcile_boot(&self) -> Result<BootReconcile, AppError> {
        let mut inner = self.lock_writing();
        let mut teams: Vec<Team> = inner.teams.values().cloned().collect();
        // 报告的顺序不该取决于 HashMap 迭代顺序（测试与日志都读它）。
        teams.sort_by(|a, b| a.id.cmp(&b.id));

        let mut report = BootReconcile::default();
        for mut team in teams {
            let mut outcome = TeamReconcile {
                team_id: team.id.clone(),
                ..TeamReconcile::default()
            };
            let member_ids: Vec<String> = inner
                .members
                .values()
                .filter(|member| member.team_id == team.id)
                .map(|member| member.id.clone())
                .collect();
            for member_id in member_ids {
                let Some(member) = inner.members.get_mut(&member_id) else {
                    continue;
                };
                let mut dirty = false;
                // 进程不可能跨重启存活：任何非终态都是假数据。
                if !is_terminal_member(member.state) {
                    member.state = MemberState::Offline;
                    outcome.members_offline += 1;
                    dirty = true;
                }
                // 空 hash ⇒ 身份表跳过它。**封存过的成员一样清**：这一列回答的是
                // 「这把钥匙现在有效吗」，而跨重启的答案恒为「无效」。
                if !member.token_hash.is_empty() {
                    member.token_hash = String::new();
                    outcome.credentials_revoked += 1;
                    dirty = true;
                }
                if dirty {
                    // 库先写、镜像后改（与本文件其它写路径同一纪律）。
                    self.store.upsert_member(member)?;
                }
            }

            // `closing` 的收尾者随进程一起没了 ⇒ 这个队永远关不完，必须回到可操作状态。
            // `sealed` **不碰**：那是用户意图，重启不是撤销它的理由。
            if team.state == TeamState::Closing {
                team.state = TeamState::Open;
                outcome.reopened = true;
                self.store.upsert_team(&team)?;
                let previous = inner.teams.insert(team.id.clone(), team.clone());
                debug_assert!(previous.is_some(), "镜像里本来就该有这一行");
            }

            if outcome.members_offline > 0 || outcome.credentials_revoked > 0 || outcome.reopened {
                let detail = serde_json::json!({
                    "membersOffline": outcome.members_offline,
                    "credentialsRevoked": outcome.credentials_revoked,
                    "reopened": outcome.reopened,
                })
                .to_string();
                self.audit(
                    &mut inner,
                    &team.id,
                    RECONCILE_ACTOR,
                    EVENT_BOOT_RECONCILE,
                    None,
                    Some(detail),
                )?;
                report.teams.push(outcome);
            }
        }
        Ok(report)
    }
}
