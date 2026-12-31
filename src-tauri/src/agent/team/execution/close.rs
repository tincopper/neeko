//! 关闭：决定层的执行计划（[`plan_close`] / [`ClosePlan`]）、动手那一半（[`close_targets`]）
//! 与失败分类（[`close_failure`] / [`seal_failure`] / [`refresh_failure`]）。
//!
//! 顺序是契约：关进程 → 归档成员 → （整队）落终态 → 凭证作废；收尾无 `?`。

use super::ports::{CredentialLedger, MemberExecutor};
use crate::agent::team::types::{MemberRole, MemberState, Team, TeamMember, TeamState, Workspace};
use crate::common::error::AppError;

/// 关闭请求的**执行计划**：决定层产出，执行层兑现。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClosePlan {
    /// 被关闭的团队。
    pub team_id: String,
    /// 单成员关闭的目标；整队关闭 = `None`。
    pub member_id: Option<String>,
    /// **待关列表**（整队关闭时来自 `begin_team_close`；单成员关闭时为空，目标由
    /// [`Self::member_id`] 指明）。
    ///
    /// 决定层还不知道结果，所以它只能说「关这些」；真的关掉了谁由 [`CloseOutcome`] 带回。
    pub targets: Vec<String>,
    /// 决定层看到的状态（`closing` / `active`）。执行**之后**的状态另外读一次。
    pub team_state: TeamState,
    /// 决定层写下的诚实面（原样带回给调用方）。
    pub notes: Vec<String>,
}

/// 关闭**执行之后**的事实。
///
/// 与决定层的 [`ClosePlan`] 刻意是两个类型：那份说「关这些」，这份说「关掉了这些、团队停在
/// `closing` / `closed`」。合成一个类型就会出现「同一个字段两个时刻的含义」—— 而
/// `members_closed` 恰好是最危险的那一个（意图 vs 事实）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CloseOutcome {
    /// 被关闭的团队。
    pub team_id: String,
    /// 单成员关闭的目标；整队关闭 = `None`。
    pub member_id: Option<String>,
    /// **本次真的归档掉的**成员。
    pub members_closed: Vec<String>,
    /// 关不掉的成员与原因。成功路径恒空（有失败就以 `Err` 结束）。
    pub members_failed: Vec<(String, String)>,
    /// 执行之后的团队状态。
    pub team_state: TeamState,
    /// 诚实面（决定层那条原样带回）。
    pub notes: Vec<String>,
}

/// 关闭请求的**决策层**：校验 + 状态迁移 + 写审计，**没有进程副作用**。
///
/// # 为什么在 execution 而不是 `mcp::dispatch`
///
/// 它有两个入口：MCP 工具（有 principal）与本地面板命令（**没有** principal）。放在
/// `dispatch` 会让 `commands` 依赖工具回复的词汇；放在这里，两处都只依赖「关闭计划 +
/// 领域副作用」，而 execution 本来就是执行层（[`apply_effect`]）—— 于是「谁能关」由入口
/// 各自决定（MCP 走授权矩阵、本地走本机用户），「怎么关」只有这一份。
///
/// 返回 [`ClosePlan`]（不是 `ToolReply`）：决定层只该说「关这些」，说不上「哪些已经关掉了」
/// —— 那是 [`CloseOutcome`] 的事，而它只在执行之后存在。
///
/// # 秩等
///
/// 单成员关闭对已 `Offline` 的成员报 `Conflict`（既有的「不能关两次」语义）；整队关闭会把
/// 已 `Offline` 的成员也算进目标 —— 那是「成员行离线但 PTY 还活着」的唯一安全重试路径，
/// 而 `executor.close` 本身幂等。
pub fn plan_close(
    manager: &crate::agent::team::manager::TeamManager,
    team_id: &str,
    member_id: Option<&str>,
    graceful: bool,
    now: i64,
) -> Result<ClosePlan, AppError> {
    let team = manager
        .team(team_id)
        .ok_or_else(|| AppError::NotFound(format!("team `{team_id}` is not loaded")))?;

    match member_id.map(str::trim) {
        Some(id) => {
            let member = manager
                .member(id)
                .ok_or_else(|| AppError::NotFound(format!("member `{id}` is not loaded")))?;
            if member.team_id != team.id {
                return Err(AppError::InvalidInput(format!(
                    "member `{id}` belongs to team `{}`, not `{}`",
                    member.team_id, team.id
                )));
            }
            if member.role == MemberRole::Lead {
                return Err(AppError::Conflict(format!(
                    "member `{}` is the lead of team `{}`; closing the lead is closing the team — \
                     call this without `member_id` to close the team",
                    member.id, team.id
                )));
            }
            if member.state == MemberState::Offline {
                return Err(AppError::Conflict(format!(
                    "member `{}` process is already gone; a sole member cannot be closed twice — \
                     call this without `member_id` if the whole team still needs to be sealed",
                    member.id
                )));
            }
            manager.record_close_request(&team.id, Some(&member.id), graceful, now)?;
            Ok(ClosePlan {
                team_id: team.id.clone(),
                member_id: Some(member.id.clone()),
                // 决定层还没关掉任何东西（归档在执行层）：单成员关闭的目标由 `member_id`
                // 指明，`targets` 因此是空的（整队关闭才用它表达待关列表）。
                targets: Vec::new(),
                team_state: team.state,
                notes: close_notes(
                    manager,
                    graceful,
                    false,
                    std::slice::from_ref(&member),
                    &team,
                ),
            })
        }
        None => {
            let targets = manager.begin_team_close(&team.id, now)?;
            manager.record_close_request(&team.id, None, graceful, now)?;
            // 状态刚被推过，重读一次才是计划要说的那个状态（`closing`）。
            let team = manager
                .team(team_id)
                .ok_or_else(|| AppError::NotFound(format!("team `{team_id}` is not loaded")))?;
            let scoped: Vec<TeamMember> =
                targets.iter().filter_map(|id| manager.member(id)).collect();
            Ok(ClosePlan {
                team_id: team.id.clone(),
                member_id: None,
                targets,
                team_state: team.state,
                notes: close_notes(manager, graceful, true, &scoped, &team),
            })
        }
    }
}

/// 关闭回复里的**诚实面**：哪些事这次没做、哪些东西被留下了。
///
/// 四条各自对应一个「看起来做了其实没做」的陷阱：进程是异步退出的；`graceful` 没有协议
/// 可发；队长自己那个 PTY 不可能由它自己的调用关掉；worktree 一律不删（本期零 fs 操作）。
pub(super) fn close_notes(
    manager: &crate::agent::team::manager::TeamManager,
    graceful: bool,
    whole_team: bool,
    members: &[TeamMember],
    team: &Team,
) -> Vec<String> {
    let mut notes = Vec::new();
    // 进程是**异步**退出的：`MemberExecutor::close` 只保证 kill 已发出（PTY 的收尾在另一个
    // 线程里完成）。所以「归档成员 + 撤凭证」可能先于「进程消失」发生 —— 这**不影响**正确性
    // （凭证撤掉之后它再也调不动工具），但话必须这么说：写成「进程已关」就是在撒谎。
    notes.push(
        "member processes exit asynchronously: closing a pty only asks the terminal to kill it, \
         so archiving a member and revoking its credential can happen before the process is \
         gone; the member cannot call a tool either way, because its credential is revoked"
            .to_owned(),
    );
    if graceful {
        notes.push(
            "graceful shutdown was requested but is not implemented: a pty has no shutdown \
             protocol to send, so this call asks the terminal to kill the process instead (the \
             request is recorded as `close_request` in the team audit trail)"
                .to_owned(),
        );
    }
    if whole_team {
        notes.push(
            "the lead's own pty is not closed by this call (it is the session running it); it \
             stays open until the app or the panel closes it"
                .to_owned(),
        );
    }
    let mut kept: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for member in members {
        if let Workspace::Worktree { path } = &member.workspace {
            kept.insert(path.display().to_string());
        }
    }
    for task in manager.tasks(&team.id) {
        if let Workspace::Worktree { path } = &task.workspace {
            kept.insert(path.display().to_string());
        }
    }
    for path in kept {
        notes.push(format!("worktree kept for manual review: {path}"));
    }
    notes
}

/// `Close` 的「动手」那一半：关进程 → 归档成员 → （整队）落终态 → 凭证作废。
///
/// # 顺序即契约（design §7.1）
///
/// ```text
/// executor.close(id)         → 请求关 PTY（幂等；「本来就没有进程」也算成功）
/// finish_member_close(id)    → Offline + sealed_at 落定 + token 作废 + 在飞任务回 pending
/// finish_team_close(team)    → 全部成员归档之后才 closing → sealed + sealed_at
/// credentials.refresh()      → 门忘掉刚被作废的那些 hash（**无 `?` 的收尾**）
/// ```
///
/// 反过来（先归档再关进程）会出现「成员行已 `Offline`、PTY 还活着」的窗口：域侧认为它
/// 已消失，而 terminal 域里那个会话还在跑，谁也不会去收。
///
/// # 「关闭」是**一条**不可分割的后置条件
///
/// 关掉一个成员之后，库里有三件事必须同时成立：`state = Offline`、`sealed_at` 落定、
/// `token_hash` 为空；再加门**忘掉**那把钥匙。前三件由 `finish_member_close` 在同一把锁内
/// 一次写完；第四件不属于任何单个成员 —— 它属于整次关闭，所以它的位置不是「某一步之后」，
/// 而是**收尾**：
///
/// - 循环里每一步都只把结果记进 `closed` / `failed`，**没有一个 `?`**；
/// - seal 的失败也记进变量，**没有一个 `?`**；
/// - 只有在这之后，只要有任何成员的凭证被作废，`refresh` 才会被调用。
///
/// 反例（这段形状挡的正是它）：`finish_team_close(...)??` 放在 `refresh()` 之前，任何一个
/// `?` 都会让一个**已经归档**的成员保留着能用的旧 token —— 而那个 token 还能调 `team_close`。
/// 判据：`a_failed_seal_still_revokes_the_credentials`。
///
/// # 一个坏成员不得卡死整队关闭
///
/// 每个成员的失败只记进 `failed`（带原因），循环继续。整队关闭在**全部成功**时才落终态；
/// 有失败就停在 `closing` 并回 `Err`（错误里点名每个关不掉的成员与原因）。停在 `closing`
/// 是**可查询、可重试**的状态：再次 `team_close` 会把同样的目标集再走一遍（每一步都幂等）。
///
/// # 凭证作废在**失败路径上也要发生**
///
/// 已经归档的成员，它们的 token 必须立即失效。把 `refresh` 放在任何失败判断之前是刻意的：
/// 一个「关了一半」的队里，已关成员拿着能用的 token 比整个队卡在 `closing` 危险得多。
///
/// # 进程是**异步**退出的（不写成「进程已关」）
///
/// [`MemberExecutor::close`] 只保证 kill **已发出**：PTY 的收尾在另一个线程里完成。所以
/// 「归档成员 + 撤凭证」可能先于「进程消失」，这**不影响**正确性（凭证撤掉之后它再也调不动
/// 工具），但诚实面必须这么说 —— 那条说明由决定层写进 `notes`（见 [`close_notes`]）。
pub(super) async fn close_targets(
    runtime: &crate::common::runtime::AppRuntime,
    credentials: &dyn CredentialLedger,
    executor: &dyn MemberExecutor,
    manager: &std::sync::Arc<crate::agent::team::manager::TeamManager>,
    plan: &ClosePlan,
) -> Result<CloseOutcome, AppError> {
    let now = crate::common::utils::time::now_millis();
    // 单成员关闭由 `member_id` 指明；整队关闭的待关列表由决定层放在 `targets` 里
    // （决定层还不知道结果，所以才需要这一步把它改成事实）。
    let single = plan.member_id.is_some();
    let targets: Vec<String> = match &plan.member_id {
        Some(id) => vec![id.clone()],
        None => plan.targets.clone(),
    };

    let mut closed: Vec<String> = Vec::with_capacity(targets.len());
    let mut failed: Vec<(String, String)> = Vec::new();
    for id in &targets {
        if let Err(err) = executor.close(id).await {
            failed.push((id.clone(), err.to_string()));
            continue;
        }
        let manager_for_close = std::sync::Arc::clone(manager);
        let member = id.clone();
        let archived = runtime
            .spawn_blocking(move || manager_for_close.finish_member_close(&member, now))
            .await;
        match archived {
            // 被释放的任务 id 不需要回给调用方：`pending` 是它在板上本来就该有的样子，
            // 而任务行的最新态从 `task_list` 读得到（载荷只带能行动的信息）。
            Ok(Ok(_released)) => closed.push(id.clone()),
            Ok(Err(err)) => failed.push((id.clone(), err.to_string())),
            // 阻塞任务 panic 也只落进 `failed`：它跳过的只是**这一个**成员，不能顺手把
            // 整次关闭的收尾（`refresh`）也跳掉。
            Err(err) => failed.push((id.clone(), format!("archiving the member panicked: {err}"))),
        }
    }

    // 整队关闭才 seal；全部成员都已归档才试（`finish_team_close` 自己还会复核一遍）。
    let mut seal: Option<Result<(), AppError>> = None;
    if !single && failed.is_empty() {
        let manager_for_seal = std::sync::Arc::clone(manager);
        let team = plan.team_id.clone();
        let attempted = runtime
            .spawn_blocking(move || manager_for_seal.finish_team_close(&team, now))
            .await;
        seal = Some(match attempted {
            Ok(result) => result,
            Err(err) => Err(AppError::Unknown(format!(
                "sealing team `{}` panicked: {err}",
                plan.team_id
            ))),
        });
    }

    // ─────────── 收尾：**无 `?`**。凭证作废必须在任何失败判断之前发生 ───────────
    //
    // 只要有任何一名成员的凭证被作废（含 seal 顺手归档的队长），门就必须重新组装，
    // 否则旧 hash 仍在门的期望集合里 —— 一个「已关闭」的成员还能调工具（含 `team_close`）。
    let sealed = matches!(seal, Some(Ok(())));
    let revoked = !closed.is_empty() || sealed;
    let refreshed = if revoked {
        Some(credentials.refresh().await)
    } else {
        None
    };

    if !failed.is_empty() {
        return Err(close_failure(
            &plan.team_id,
            &closed,
            &failed,
            single,
            revoked,
        ));
    }
    if let Some(Err(err)) = refreshed {
        return Err(refresh_failure(&plan.team_id, &closed, &err));
    }
    if let Some(Err(err)) = seal {
        return Err(seal_failure(&plan.team_id, &closed, &err, revoked));
    }

    let state = manager
        .team(&plan.team_id)
        .map(|team| team.state)
        .ok_or_else(|| AppError::NotFound(format!("team `{}` is not loaded", plan.team_id)))?;
    Ok(CloseOutcome {
        team_id: plan.team_id.clone(),
        member_id: plan.member_id.clone(),
        members_closed: closed,
        // 成功路径上恒为空：有失败就以 `Err` 结束（见 [`close_failure`]），
        // 这个键属于失败面的形状（将来若允许部分成功，它已经在这里）。
        members_failed: Vec::new(),
        team_state: state,
        notes: plan.notes.clone(),
    })
}

/// id 列表的可读形态（错误信息里用；空 = `none`）。
///
/// `pub(crate)`：错误信息里的「有谁」只能有一份拼法 —— `dispatch` 列本队成员时
/// 复用它（各写一份 `join` 会让「空清单怎么读」在两处漂移：一处 `none`、一处空串）。
pub(crate) fn join_ids(ids: &[String]) -> String {
    if ids.is_empty() {
        "none".to_owned()
    } else {
        ids.join(", ")
    }
}

/// 凭证面在错误信息里的**事实陈述**（撤了 / 没撤），三处共用一句话。
const fn revoke_text(revoked: bool) -> &'static str {
    if revoked {
        "credentials were revoked (the credential table was refreshed)"
    } else {
        "no credential needed revoking"
    }
}

/// 关不掉成员时的错误：逐个点名失败的成员 + 已经归档的 + 凭证面 + 当前停在哪。
///
/// 错误是写给**队长模型**看的提示（同 `dispatch` 的可读性契约）：它必须能判断「重试有用吗」
/// 「还有谁在」 —— 只报一句「关闭失败」会让它去猜，而猜的代价是又一个回合。
fn close_failure(
    team_id: &str,
    closed: &[String],
    failed: &[(String, String)],
    single: bool,
    revoked: bool,
) -> AppError {
    let failed_list = failed
        .iter()
        .map(|(id, why)| format!("`{id}`: {why}"))
        .collect::<Vec<_>>()
        .join("; ");
    let next = if single {
        "the member was not archived, so it is still in the roster and this call can be retried"
    } else {
        "the team stays in `closing` so the whole close can be retried; members already archived \
         stay archived (every step is idempotent)"
    };
    AppError::Terminal(format!(
        "team `{team_id}`: could not close {failed_list}; already archived: {}; {}; {next}",
        join_ids(closed),
        revoke_text(revoked)
    ))
}

/// 成员都归档了、团队却 seal 不掉时的错误。
///
/// 这条路径必须存在且必须诚实：团队**没有**进入 `closed`，但已归档成员的凭证是**真的**被撤了
/// —— 两件事一起说，队长才知道「重试 seal」不会让那些成员复活。
fn seal_failure(team_id: &str, closed: &[String], err: &AppError, revoked: bool) -> AppError {
    AppError::Terminal(format!(
        "team `{team_id}`: members archived ({}) and {}, but the team could not be sealed: {err}; \
         it is not `closed` yet — call `team_close` again to retry the seal",
        join_ids(closed),
        revoke_text(revoked)
    ))
}

/// 归档成功、门却重建失败时的错误（安全面最重的一条：旧 token 还能用）。
fn refresh_failure(team_id: &str, closed: &[String], err: &AppError) -> AppError {
    AppError::Terminal(format!(
        "team `{team_id}`: archived {} but the credential table could not be refreshed: {err}; \
         their old tokens stay usable until the endpoint rebuilds its principals — call \
         `team_close` again to retry",
        join_ids(closed)
    ))
}
