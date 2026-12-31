//! WorkItem → 团队的执行编排（**组合根**）。
//!
//! # 为什么在组合根
//!
//! 这条动作同时需要三样东西：工作项域（`WorkItemManager` 的 Run 记录）、团队域
//! （`start_team` + 任务计数）、以及「把两者接起来」的那一行顺序。业务域之间是**单向**的
//! —— `work_items` 不认识 `agent::team`（`work-items-domain.md` §4），`agent::team`
//! 也不该认识工作项。于是编排只能在同时认得两边的地方落地：本文件，与
//! `app::unit_rename` / `app::session_lifecycle` 同一判据。
//!
//! # WorkItem 是意图，TeamTask 是执行
//!
//! 派活**不是**「写一条 `TeamTask`」：团队域的唯一任务写入方是队长（MCP `task_create`）。
//! 本编排只做两件事 —— 起一个团队并把**同一段工作项上下文**交给队长（`initial_prompt`），
//! 再在 hub 侧记一条 `mode = team` 的指针 + 轻量快照。队长怎么拆活、拆几步，仍然归它。
//!
//! # 失败必须带团队 id
//!
//! 建队、起队长、投递上下文是三步，任一步失败后**前面的成果仍然存在**（团队已落库、
//! 队长可能已在跑）。所以：
//!
//! | 失败点 | 返回形态 |
//! | --- | --- |
//! | 建队前（项目 / 准入 / 工作区） | `Err`，库里什么都没变 |
//! | 上下文投递 | 成功 + `warning`，Run 记为 `failed`（实话：活没派进去） |
//! | Run 记录 | 成功 + `warning`（团队在跑，只是账没记上） |
//!
//! 三种都带上 team id 或可读原因，不出现「团队已经起来了，但界面说失败了」这种既丢信息
//! 又无法补救的形态。
//!
//! # 快照刷新是**向执行域提问**，不是前端自己算
//!
//! `refresh` 只读团队域的 `task_counts` + `TeamState`，把结果投影成 `RunState` + 一行短
//! 文案。前端不复制 `TeamTaskState` 的终结判据（红线 17 的反面：那会是一份必然陈旧的
//! 镜像），也不把「还没有任务」当成「做完了」。

use tauri::State;

use crate::agent::team::launch::{start_team, StartTeamInput};
use crate::agent::team::manager::TaskCounts;
use crate::agent::team::types::TeamState;
use crate::common::error::AppError;
use crate::work_items::types::{NewRun, RunMode, RunRef, RunRefKind, RunState, WorkItemRun};
use crate::AppStateWrapper;

/// 一条「派给团队」的结果：团队能行动的三样 + 执行记录 + 部分成功警告。
///
/// `run` 为 `None` 只可能是「记录没写上」—— 那时团队仍在跑（`team_id` / `terminal_id`
/// 照常返回），`warning` 说明账为什么没记上。**不返回到一半就丢团队地址的形态**：
/// 用户唯一的补救路径是去团队面板看那个队。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkItemTeamDispatch {
    /// 新团队 id。
    pub team_id: String,
    /// 团队显示名（执行记录的短文案与 tab 标题都用它）。
    pub team_name: String,
    /// 队长的 agent id。
    pub lead_agent_id: String,
    /// 本次写下的执行记录；`None` = 记录失败（见 `warning`）。
    pub run: Option<WorkItemRun>,
    /// 部分成功的可读说明（投递失败 / 记录失败）。`None` = 一切都成。
    pub warning: Option<String>,
}

/// 团队记录的**可寻址身份**（打开团队面板要它）。
///
/// `project_id` + `workspace_worktree` 是团队的**工作区身份**，不是从当前激活项目推的：
/// 用户可能在派活之后切到了另一个项目/工作树，用「现在激活的那个」会把面板与终端落到
/// 另一棵树下面（症状隐蔽：进程接得上、只是登记错位）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamRunTarget {
    /// 团队 id。
    pub team_id: String,
    /// 团队显示名。
    pub team_name: String,
    /// 团队所属项目 id（v16 之前的旧行是空串 —— 前端按「不知道」处理）。
    pub project_id: String,
    /// 团队所在工作树（`None` = 主 checkout）。
    pub workspace_worktree: Option<String>,
}

/// 刷新一条团队执行记录的结果：新快照 + 打开团队面板要的地址。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamRunRefresh {
    /// 刷新后的记录（`captured_at` 已推进）。
    pub run: WorkItemRun,
    /// 团队已不可查（被删除）时是 `None` —— Run 同时落到 `unknown`。
    pub target: Option<TeamRunTarget>,
}

/// 团队任务计数 + 团队状态 → `(RunState, 一行短文案)`（**纯函数**，唯一投影点）。
///
/// # 为什么「没有任务」不是「完成」
///
/// 队长刚起来时板上一定是空的。把空板读成 `done` 会让用户在派活十秒后看到一个「已完成」
/// 的执行记录 —— 而那正是「还没开始」。
///
/// # 为什么「有冻结任务」不是 `running`
///
/// `open` 只数非终结任务（`done` / `failed` / `blocked` 都不算）。所以 `open == 0` 而
/// `done < total` 意味着剩下的都是冻结的 —— 那时报 `running` 会让用户一直等一个不会再
/// 动的板。
///
/// # 已封存的团队
///
/// 封存是用户的显式动作（不可恢复）。任务全部完成时如实报 `done`；没完成时报 `unknown`
/// 而不是 `failed` —— 用户关掉一个跑了一半的队不等于它失败了。
#[must_use]
pub fn project_team_run(counts: TaskCounts, team_state: TeamState) -> (RunState, String) {
    let TaskCounts { total, open, done } = counts;
    let progress = format!("{done}/{total} done");

    if total > 0 && open == 0 && done == total {
        return (RunState::Done, progress);
    }
    if team_state == TeamState::Sealed {
        return (RunState::Unknown, "Team closed".to_owned());
    }
    if total == 0 {
        return (RunState::Running, "Team running · no tasks yet".to_owned());
    }
    if open > 0 {
        return (RunState::Running, format!("{open} open · {progress}"));
    }
    // open == 0 且 done < total ⇒ 板上剩的全是 failed / blocked。
    let frozen = total.saturating_sub(done);
    (RunState::Failed, format!("{frozen} frozen · {progress}"))
}

/// 把两条警告合成一条（先出现的先说，用分号分隔）。
fn join_warnings(first: Option<String>, second: String) -> String {
    match first {
        Some(first) => format!("{first}; {second}"),
        None => second,
    }
}

/// 派一个 Local 工作项给**新团队**（建队 + 起队长 + 交上下文 + 记一条 team Run）。
///
/// 参数与 `start_team_session` 同构，另加 `initial_prompt`（前端由
/// `renderWorkItemInstruction` 生成）。
#[tauri::command]
#[allow(clippy::too_many_arguments)] // 参数构成 invoke 契约（分组会改变前端 payload 形状）
pub async fn work_item_team_dispatch(
    state: State<'_, AppStateWrapper>,
    work_item_id: String,
    project_id: String,
    agent_id: String,
    project_path: String,
    workspace_worktree: Option<String>,
    team_name: Option<String>,
    initial_prompt: String,
) -> Result<WorkItemTeamDispatch, AppError> {
    dispatch_to_team(
        &state,
        DispatchRequest {
            work_item_id,
            project_id,
            agent_id,
            project_path,
            workspace_worktree,
            team_name,
            initial_prompt,
        },
    )
    .await
}

/// `work_item_team_dispatch` 的入参（命令层装配 → 编排）。
struct DispatchRequest {
    work_item_id: String,
    project_id: String,
    agent_id: String,
    project_path: String,
    workspace_worktree: Option<String>,
    team_name: Option<String>,
    initial_prompt: String,
}

/// 编排本体（依赖注入 `&AppStateWrapper`，与命令层分开以便直测错误路径）。
async fn dispatch_to_team(
    state: &AppStateWrapper,
    request: DispatchRequest,
) -> Result<WorkItemTeamDispatch, AppError> {
    let work_item_id = require_text(&request.work_item_id, "work_item_id")?;
    let project_id = require_text(&request.project_id, "project_id")?;

    // 工作项必须属于调用方点名的项目：派活要落在**它自己的**项目环境里，而不是面板当前
    // 碰巧激活的那个（切项目那一帧两者会分叉）。这条在**建队之前**拒绝，库里不留团队。
    let item = state.work_item_manager.get(&work_item_id)?;
    if item.project_id != project_id {
        return Err(AppError::InvalidInput(format!(
            "work item `{work_item_id}` belongs to project `{}`, not `{project_id}`: a run must \
             happen in the item's own project environment",
            item.project_id
        )));
    }

    let started = start_team(
        state,
        StartTeamInput {
            project_id,
            agent_id: request.agent_id,
            project_path: request.project_path,
            workspace_worktree: request.workspace_worktree,
            name: request.team_name,
            config: None,
            initial_prompt: Some(request.initial_prompt),
        },
    )
    .await?;

    // 上下文没投进去 ⇒ 这条执行**没有真的开始**。报 `failed` 是实话（活没派进队长的耳朵里），
    // 而 `running` 会让用户盯着一个永远不会动的板等。团队本身照常返回（可查询、可补救）。
    let (run_state, label) = match started.delivery_warning {
        Some(_) => (RunState::Failed, "Context delivery failed".to_owned()),
        None => (RunState::Running, started.team_name.clone()),
    };

    let recorded = state.work_item_manager.record_run(NewRun {
        work_item_id,
        mode: RunMode::Team,
        run_ref: RunRef {
            kind: RunRefKind::Team,
            id: started.team_id.clone(),
            sub: None,
        },
        state: run_state,
        label,
    });

    let (run, warning) = match recorded {
        Ok(run) => (Some(run), started.delivery_warning),
        Err(err) => (
            None,
            Some(join_warnings(
                started.delivery_warning,
                format!(
                    "team `{}` was started but the run could not be recorded: {err}",
                    started.team_id
                ),
            )),
        ),
    };

    Ok(WorkItemTeamDispatch {
        team_id: started.team_id,
        team_name: started.team_name,
        lead_agent_id: started.lead_agent_id,
        run,
        warning,
    })
}

/// 刷新一条 team 执行记录：向团队域读任务计数，投影成快照，写回 hub。
///
/// **不自动轮询**（design §4.6）：前端只在「打开详情」与「手动刷新」两个瞬间调它。
#[tauri::command]
pub fn work_item_team_refresh(
    state: State<AppStateWrapper>,
    run_id: String,
) -> Result<TeamRunRefresh, AppError> {
    refresh_team_run(&state, &run_id)
}

/// 编排本体（同上：与命令层分开，错误路径可直测）。
fn refresh_team_run(state: &AppStateWrapper, run_id: &str) -> Result<TeamRunRefresh, AppError> {
    let run_id = require_text(run_id, "run_id")?;
    let run = state.work_item_manager.run(&run_id)?;

    // 只有 team 记录能走这条刷新：single 的指针是终端 tab，向团队域提问只会得到「查无此队」，
    // 而那条 `unknown` 会把一条**还活着**的会话记录改坏。
    if run.mode != RunMode::Team || run.run_ref.kind != RunRefKind::Team {
        return Err(AppError::InvalidInput(format!(
            "run `{run_id}` is not a team run: this refresh only answers for \
             `mode = team` records whose ref points at a team"
        )));
    }

    let team_id = run.run_ref.id;
    let Some(team) = state.team_manager.team(&team_id) else {
        // 团队被删了：如实变成 `unknown`（不得伪装成 `failed`）。
        let refreshed = state.work_item_manager.refresh_run(
            &run_id,
            RunState::Unknown,
            "Team no longer available",
        )?;
        return Ok(TeamRunRefresh {
            run: refreshed,
            target: None,
        });
    };

    let (run_state, label) = project_team_run(state.team_manager.task_counts(&team_id), team.state);
    let refreshed = state
        .work_item_manager
        .refresh_run(&run_id, run_state, &label)?;

    Ok(TeamRunRefresh {
        run: refreshed,
        target: Some(TeamRunTarget {
            team_id: team.id,
            team_name: team.name,
            project_id: team.project_id,
            workspace_worktree: team
                .workspace_worktree
                .as_ref()
                .map(|path| path.to_string_lossy().to_string()),
        }),
    })
}

/// id 类入参的唯一校验：不能是空白。
///
/// 空白 id 落成 `NotFound` 会让「你传错了」与「它不在了」看起来一样 —— 而空串几乎只能是
/// 前端的 bug。
fn require_text(value: &str, field: &str) -> Result<String, AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(format!("{field} must not be empty")));
    }
    Ok(trimmed.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::testing::isolated_state;

    fn complete(counts: TaskCounts, team: TeamState) -> (RunState, String) {
        project_team_run(counts, team)
    }

    /// 空板是「刚起来」，不是「做完了」。
    ///
    /// 反例（本用例挡的正是它）：把 `total == 0` 也算进「全部终结」 —— 派活十秒后用户就会
    /// 看到一条 `done`，而队长连一个任务都还没拆。
    #[test]
    fn an_empty_board_is_running_not_done() {
        let (state, label) = complete(TaskCounts::default(), TeamState::Open);
        assert_eq!(state, RunState::Running);
        assert!(label.contains("no tasks"), "{label}");
    }

    /// 有未终结任务 ⇒ running，文案带进度。
    #[test]
    fn open_tasks_keep_the_run_running() {
        let (state, label) = complete(
            TaskCounts {
                total: 3,
                open: 2,
                done: 1,
            },
            TeamState::Open,
        );
        assert_eq!(state, RunState::Running);
        assert!(label.contains("2 open"), "{label}");
        assert!(label.contains("1/3 done"), "{label}");
    }

    /// 全部显式完成 ⇒ done。这是团队域**唯一**的完成权威（板声明），不由成员 idle 推。
    #[test]
    fn every_task_done_is_done() {
        let (state, label) = complete(
            TaskCounts {
                total: 2,
                open: 0,
                done: 2,
            },
            TeamState::Open,
        );
        assert_eq!(state, RunState::Done);
        assert_eq!(label, "2/2 done");
    }

    /// 剩下的都是 failed / blocked ⇒ failed（报 running 会让用户一直等一个不会动的板）。
    #[test]
    fn only_frozen_tasks_left_is_failed() {
        let (state, label) = complete(
            TaskCounts {
                total: 4,
                open: 0,
                done: 2,
            },
            TeamState::Open,
        );
        assert_eq!(state, RunState::Failed);
        assert!(label.contains("2 frozen"), "{label}");
    }

    /// 用户封存了跑一半的队 ⇒ `unknown`，**不是** `failed`（关掉 ≠ 失败）。
    #[test]
    fn a_sealed_team_with_unfinished_work_is_unknown() {
        let (state, label) = complete(
            TaskCounts {
                total: 3,
                open: 0,
                done: 1,
            },
            TeamState::Sealed,
        );
        assert_eq!(state, RunState::Unknown);
        assert_eq!(label, "Team closed");
    }

    /// 封存前就已经全部完成的队，仍然报 `done`（封存不改变「活干完了」这个事实）。
    #[test]
    fn a_sealed_team_with_every_task_done_still_reads_done() {
        let (state, _) = complete(
            TaskCounts {
                total: 2,
                open: 0,
                done: 2,
            },
            TeamState::Sealed,
        );
        assert_eq!(state, RunState::Done);
    }

    /// 两条警告按出现顺序拼接（先发生的先说，用分号分隔）。
    #[test]
    fn warnings_are_concatenated_in_order() {
        assert_eq!(
            join_warnings(Some("first".to_owned()), "second".to_owned()),
            "first; second"
        );
        assert_eq!(join_warnings(None, "only".to_owned()), "only");
    }

    /// 空白 id 是**入参错误**（不是 `NotFound`）：两者对面板的含义完全不同。
    #[test]
    fn blank_ids_are_rejected_before_any_lookup() {
        for field in ["work_item_id", "run_id"] {
            let err = require_text("   ", field).expect_err("空白 id 必须拒绝");
            assert!(
                matches!(err, AppError::InvalidInput(ref message) if message.contains(field)),
                "实际：{err:?}"
            );
        }
    }

    // ─────────── 编排的错误路径（真实的 `AppStateWrapper`，但端点未起） ───────────

    fn state_and_item() -> (tempfile::TempDir, AppStateWrapper, String) {
        let tmp = tempfile::tempdir().expect("tempdir");
        let state = isolated_state(&tmp);
        let item = state
            .work_item_manager
            .create(crate::work_items::CreateWorkItem {
                project_id: "p1".to_owned(),
                title: "把登录页改成暗色".to_owned(),
                body: None,
                stage: None,
                priority: None,
                labels: None,
                assignee: None,
            })
            .expect("fixture work item");
        (tmp, state, item.id)
    }

    fn dispatch_request(work_item_id: &str, project_id: &str) -> DispatchRequest {
        DispatchRequest {
            work_item_id: work_item_id.to_owned(),
            project_id: project_id.to_owned(),
            agent_id: "claude-code".to_owned(),
            project_path: ".".to_owned(),
            workspace_worktree: None,
            team_name: None,
            initial_prompt: "do it".to_owned(),
        }
    }

    /// 工作项属于另一个项目 ⇒ 在**建队之前**拒绝，不留任何团队行。
    ///
    /// 反例（本用例挡的正是它）：用面板当前的 `activeProjectId` 去查工作项 —— 切项目那一帧
    /// 就会把 A 项目的工作项派到 B 项目的环境里，而两个界面都在「说实话」。
    #[tokio::test]
    async fn dispatching_a_work_item_into_another_project_is_refused() {
        let (_tmp, state, item_id) = state_and_item();
        let err = dispatch_to_team(&state, dispatch_request(&item_id, "p2"))
            .await
            .expect_err("跨项目派活必须拒绝");
        assert!(
            matches!(err, AppError::InvalidInput(ref message) if message.contains("p1") && message.contains("p2")),
            "实际：{err:?}"
        );
        assert!(
            state
                .work_item_manager
                .runs(&item_id)
                .expect("runs")
                .is_empty(),
            "被拒的派活不得留下执行记录"
        );
    }

    /// 未知工作项 ⇒ `NotFound`，且同样在建队之前。
    #[tokio::test]
    async fn dispatching_an_unknown_work_item_is_not_found() {
        let (_tmp, state, _item_id) = state_and_item();
        let err = dispatch_to_team(&state, dispatch_request("wi_missing", "p1"))
            .await
            .expect_err("未知工作项必须失败");
        assert!(
            matches!(err, AppError::NotFound(ref message) if message.contains("wi_missing")),
            "实际：{err:?}"
        );
    }

    /// `single` 记录不能被 team 刷新吞成 `unknown`（那会把一条还活着的会话记录改坏）。
    #[test]
    fn refreshing_a_single_run_is_refused() {
        let (_tmp, state, item_id) = state_and_item();
        let run = state
            .work_item_manager
            .record_run(NewRun {
                work_item_id: item_id,
                mode: RunMode::Single,
                run_ref: RunRef {
                    kind: RunRefKind::Session,
                    id: "tab_1".to_owned(),
                    sub: None,
                },
                state: RunState::Running,
                label: "OpenCode".to_owned(),
            })
            .expect("fixture single run");

        let err = refresh_team_run(&state, &run.id).expect_err("single 记录不能走 team 刷新");
        assert!(
            matches!(err, AppError::InvalidInput(ref message) if message.contains("not a team run")),
            "实际：{err:?}"
        );
    }

    /// 团队已不存在 ⇒ Run 落到 `unknown`（**不得**是 `failed`），`target` 为 `None`。
    #[test]
    fn refreshing_a_run_whose_team_is_gone_reports_unknown() {
        let (_tmp, state, item_id) = state_and_item();
        let run = state
            .work_item_manager
            .record_run(NewRun {
                work_item_id: item_id,
                mode: RunMode::Team,
                run_ref: RunRef {
                    kind: RunRefKind::Team,
                    id: "tm_missing".to_owned(),
                    sub: None,
                },
                state: RunState::Running,
                label: "gone".to_owned(),
            })
            .expect("fixture team run");

        let refreshed =
            refresh_team_run(&state, &run.id).expect("刷新必须成功（unknown 是合法状态）");
        assert_eq!(refreshed.run.snapshot.state, RunState::Unknown);
        assert_eq!(refreshed.run.snapshot.label, "Team no longer available");
        assert!(refreshed.target.is_none());
        // 档位与指针**不变**：刷新只写快照。
        assert_eq!(refreshed.run.mode, RunMode::Team);
        assert_eq!(refreshed.run.run_ref, run.run_ref);
    }

    /// 已知团队 ⇒ 快照按板投影，`target` 带团队自己的工作区身份。
    #[test]
    fn refreshing_a_known_team_projects_the_board_and_returns_its_address() {
        let (_tmp, state, item_id) = state_and_item();
        let fixture = crate::agent::team::fixtures::fixture_team("tm_1");
        state
            .team_manager
            .create_team(fixture.clone())
            .expect("fixture team");
        let team = fixture;
        let run = state
            .work_item_manager
            .record_run(NewRun {
                work_item_id: item_id,
                mode: RunMode::Team,
                run_ref: RunRef {
                    kind: RunRefKind::Team,
                    id: team.id.clone(),
                    sub: None,
                },
                state: RunState::Running,
                label: "refactor".to_owned(),
            })
            .expect("fixture team run");

        let refreshed = refresh_team_run(&state, &run.id).expect("刷新成功");
        // 空板 ⇒ running（不是 done），见 `project_team_run` 的文档。
        assert_eq!(refreshed.run.snapshot.state, RunState::Running);
        let target = refreshed.target.expect("团队存在时必须给出地址");
        assert_eq!(target.team_id, team.id);
        assert_eq!(target.project_id, team.project_id);
        assert_eq!(
            target.workspace_worktree,
            team.workspace_worktree
                .map(|path| path.to_string_lossy().to_string())
        );
    }

    /// **注册判据**：两条命令都必须在 `neeko_invoke_handler!` 里。
    ///
    /// 漏一行的症状是前端 `command not found`，而两侧常规测试都绕过它（命令测试直接调函数，
    /// 前端测试用 mock `invoke`）。注册表是宏表不是类型，编译器不会替你数。
    #[test]
    fn both_commands_are_registered_in_the_invoke_handler() {
        let registry = include_str!("../neeko_invoke_handler.rs");
        for name in [
            concat!("work_item", "_team_dispatch"),
            concat!("work_item", "_team_refresh"),
        ] {
            assert!(
                registry.contains(&format!("app::work_item_dispatch::{name},")),
                "{name} 没注册：前端 invoke 会得到 command not found"
            );
        }
    }
}
