//! `dispatch` 的集成测试 —— 逐工具的 happy path / 拒绝路径 / 授权格 / 载荷契约。
//!
//! 测试入口用 [`call`]（同步，成员一律「有活会话」）与 [`call_with`]（显式传入
//! `MemberSessionLookup`，用于「没有活会话」的分支）；生产入口是
//! [`super::core::call_async`]。

use super::core::{call, call_async, call_with, ToolReply, DEFAULT_LEASE_TTL_SECS};
use super::reply::{effect_for, reply_for};
use super::tools::spawn;
use super::wait::wait_timeout;
use crate::agent::team::admission::{admission_for, tier_of};
use crate::agent::team::execution;
use crate::agent::team::fixtures::{fixture_member, fixture_team, fixture_team_configured};
use crate::agent::team::identity;
use crate::agent::team::manager::{self, TeamManager};
use crate::agent::team::options::options_for;
use crate::agent::team::store::TeamStore;
use crate::agent::team::types::{
    AdmissionTier, ApprovalPolicy, McpInjection, ResultChannel, Team, TeamConfig, TeamState,
    WorkerChannel, Workspace,
};
use crate::agent::team::types::{
    ArtifactKind, MemberRole, MemberState, RolePreset, TaskRef, TeamMember, TeamPrincipal,
    TeamTask, TeamTaskState,
};
use crate::agent::team::view;
use crate::agent::team::wait::WaitOutcome;
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;
use serde_json::json;
use std::sync::Arc;

/// 建出来的成员**必须可投递**（这就是把 CLI 通道定为 `Pty` 的全部理由）。
///
/// 反例是曾经的推导「有 MCP 面 ⇒ `channel = Mcp`」：它让每个成员的 `team_send`
/// 都命中 `Unsupported` —— 队长以为派了活，成员从未收到。这条测试只看一件事：
/// 成员行的通道能排出一次真实写入。
#[test]
fn a_spawned_member_is_deliverable_over_its_pty() {
    use crate::agent::team::delivery::{self, DeliveryRoute};

    let manager = seeded();
    let spawned = spawn_ok(&manager, &lead(), &spawn_args("claude-code", "w9"));
    let member = manager.member(&spawned.member_id).expect("member");
    let submit = crate::agent::team::admission::pty_submit_for(&member.agent_id);
    match delivery::route(member.channel, submit, "claim t1") {
        DeliveryRoute::Pty(plan) => {
            assert_eq!(plan.text, b"claim t1", "正文与回车是两笔（AC14）");
            assert_eq!(plan.enter, b"\r");
        }
        DeliveryRoute::Unsupported(why) => panic!("成员不可投递: {why}"),
    }
    // 与之并列：队长的行也一样（同一条执行路径）。
    let lead_member = manager.member(LEAD).expect("lead");
    let submit = crate::agent::team::admission::pty_submit_for(&lead_member.agent_id);
    assert!(matches!(
        delivery::route(lead_member.channel, submit, "hi"),
        DeliveryRoute::Pty(_)
    ));
}

const TEAM: &str = "tm_1";
const OTHER: &str = "tm_2";
const LEAD: &str = "lead@tm_1";
const W1: &str = "w1@tm_1";
const W2: &str = "w2@tm_1";
const OUTSIDER: &str = "x9@tm_2";

/// 测试团队：上限放到硬上界，让「池 / 上限」之外的用例不会被缺省的 4 个名额挡住
/// （上限自己的判据在 `the_member_limit_is_enforced_and_the_lead_does_not_count`，
/// 那里用显式配置的团队）。
fn team(id: &str) -> Team {
    Team {
        name: format!("team {id}"),
        max_members: crate::agent::team::types::MAX_MEMBERS_LIMIT,
        ..fixture_team(id)
    }
}

fn member(id: &str, name: &str, role: MemberRole, team_id: &str) -> TeamMember {
    TeamMember {
        name: name.into(),
        role,
        token_hash: "deadbeef".into(),
        ..fixture_member(id, team_id)
    }
}

fn task(id: &str, team_id: &str) -> TeamTask {
    TeamTask {
        id: id.into(),
        team_id: team_id.into(),
        title: "do it".into(),
        body: "body".into(),
        state: TeamTaskState::Pending,
        owner: None,
        assignee: None,
        workspace: Workspace::Shared,
        depends_on: vec![],
        claimed_at: None,
        lease_ttl: 1800,
        summary: None,
        summary_truncated: false,
        artifacts: vec![],
        reclaim_count: 0,
    }
}

/// 两队各一名队长 + 两名/一名成员（外队成员用于「跨队必须 NotFound」）。
fn seeded() -> std::sync::Arc<TeamManager> {
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    manager.create_team(team(TEAM)).unwrap();
    manager.create_team(team(OTHER)).unwrap();
    for (id, name, role, team_id) in [
        (LEAD, "lead", MemberRole::Lead, TEAM),
        (W1, "w1", MemberRole::Worker, TEAM),
        (W2, "w2", MemberRole::Worker, TEAM),
        (OUTSIDER, "x9", MemberRole::Lead, OTHER),
    ] {
        manager.add_member(member(id, name, role, team_id)).unwrap();
    }
    std::sync::Arc::new(manager)
}

/// 一个按**给定团队配置**建好的团队 + 队长（无成员）。
///
/// 池子 / 上限 / 默认值三处的判据都用它：配置在这条路径上是**真的落库**的
/// （`create_team` → `store.upsert_team`），所以断言到的是读回来的值。
fn configured_team(config: &TeamConfig) -> std::sync::Arc<TeamManager> {
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    manager
        .create_team(fixture_team_configured(TEAM, config))
        .unwrap();
    manager
        .add_member(member(LEAD, "lead", MemberRole::Lead, TEAM))
        .unwrap();
    std::sync::Arc::new(manager)
}

/// 测试用执行器：`#[tokio::test]` 里 `Handle::current()` 是有效的。
fn rt() -> crate::common::runtime::AppRuntime {
    crate::common::runtime::AppRuntime::from_handle(tokio::runtime::Handle::current())
}

fn principal(member_id: &str, role: MemberRole, team_id: &str) -> TeamPrincipal {
    TeamPrincipal {
        team_id: team_id.into(),
        member_id: member_id.into(),
        role,
        channel: WorkerChannel::Mcp,
        tier: AdmissionTier::A,
    }
}

fn lead() -> TeamPrincipal {
    principal(LEAD, MemberRole::Lead, TEAM)
}

fn worker(id: &str) -> TeamPrincipal {
    principal(id, MemberRole::Worker, TEAM)
}

/// 没有活会话的成员 → `team_send` 必须**明确** `Conflict`，并指出该做什么。
///
/// 反例（本用例挡的正是它）：把消息交给执行层，让「PTY 不在了」冒成一个通道错误。
/// 模型看到的那样一句话分不清「换个通道」还是「把它拉起来」—— 而正确答案是后者
/// （`team_resume` 按原生会话 id 恢复整个队）。
///
/// 与「沉默成功」的对比是本用例的第二种失败模式：`Ok` 意味着队长以为成员收到了。
#[test]
fn sending_to_a_member_without_a_live_session_is_an_explicit_conflict() {
    let manager = seeded();
    let err = call_with(
        &manager,
        &lead(),
        &view::NoSessions,
        "team_send",
        &json!({"to": W1, "message": "在吗"}),
    )
    .expect_err("没有活会话必须拒绝");

    let AppError::Conflict(message) = err else {
        panic!("必须 Conflict（状态不允许，等一等/换个动作就好），实际 {err:?}");
    };
    assert!(message.contains("target_offline"), "{message}");
    assert!(message.contains(W1), "必须点名哪个成员：{message}");
    assert!(
        message.contains("team_resume"),
        "必须指出下一步（模型据此才可能自我纠正）：{message}"
    );
}

/// 未知 wire → `NotFound`，且错误里逐条列出已知工具名。
///
/// 保护的不变量：模型调错名字时必须能自我纠正（列出已知工具），
/// 否则它会一直重试同一个拼错的名字。
///
/// `team_spawn` 已随 P2.5a 进清单，所以这里换一个**真的**不存在的 wire
/// （`team_hire`）—— 断言里的 9 条必须与 §4.2 的工具清单一字不差。
#[test]
fn unknown_wire_is_not_found_and_lists_known_tools() {
    let manager = seeded();
    let err = call(&manager, &lead(), "team_hire", &json!({})).unwrap_err();
    let AppError::NotFound(message) = err else {
        panic!("未知 wire 必须是 NotFound，实际 {err:?}");
    };
    assert!(message.contains("team_hire"), "{message}");
    // §4.2 一致性：清单里的 9 条都必须出现在错误信息里，模型才能照抄。
    for wire in [
        "team_status",
        "team_spawn",
        "team_send",
        "task_create",
        "task_claim",
        "task_update",
        "task_list",
        "team_wait",
        "team_close",
    ] {
        assert!(message.contains(wire), "错误信息漏了 {wire}：{message}");
    }
}

/// 授权格：worker 调 `task_create` / `team_close` 一律拒绝（design §3.2）。
///
/// 保护的不变量：「成员不能建新成员/新任务」—— 建任务是队长的能力，
/// 否则任意成员都能无限扇出工作量绕过队长。
#[test]
fn worker_cannot_create_tasks_or_close_the_team() {
    let manager = seeded();
    let cases = [
        (
            "task_create",
            json!({"title": "t", "body": "b", "assignee": W1}),
        ),
        ("team_close", json!({"member_id": W2})),
    ];
    for (wire, args) in cases {
        let err = call(&manager, &worker(W1), wire, &args).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{wire}: {err:?}");
    }
    // 正例对照：同一组入参换队长必须成功（否则上面的拒绝可能是「碰巧全拒」）。
    assert!(call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title":"t","body":"b","assignee":W1})
    )
    .is_ok());
    assert!(call(&manager, &lead(), "team_close", &json!({"member_id": W2})).is_ok());
}

/// 授权格 + 归属格：worker 改**他人**任务 → `Conflict`。
///
/// 保护的不变量：design §3.2 的 `task_update(他人任务) | Lead ✅ / Worker ❌`。
/// 这条判定在 dispatch（本函数）而不是 `authorize`，因为它需要读任务表。
#[test]
fn worker_cannot_update_another_members_task() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let err = call(
        &manager,
        &worker(W2),
        "task_update",
        &json!({"task_id": "t1", "state": "done"}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );
}

/// 归属格：worker 改**自己**任务 → 成功，且板上真的变成 `done`。
#[test]
fn worker_can_update_own_task() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let reply = call(
        &manager,
        &worker(W1),
        "task_update",
        &json!({"task_id": "t1", "state": "done", "summary": "ok"}),
    )
    .unwrap();
    let ToolReply::Task(task) = reply else {
        panic!("task_update 必须返回 Task，实际 {reply:?}");
    };
    assert_eq!(task.state, TeamTaskState::Done);
    assert_eq!(task.summary.as_deref(), Some("ok"));
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );
}

/// 内部态必须被工具层拒绝（`in_progress` / `claimed` / `pending` 等）。
///
/// 保护的不变量：工具只能写 `done`/`failed`/`blocked`；其余是系统迁移的产物。
/// 放行 `in_progress` 会让成员跳过 claim 直接开工（绕过不变量 1 的归属检查）。
#[test]
fn task_update_rejects_internal_states() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    for state in [
        "in_progress",
        "claimed",
        "pending",
        "awaiting_approval",
        "proposed",
        "bogus",
    ] {
        let err = call(
            &manager,
            &worker(W1),
            "task_update",
            &json!({"task_id": "t1", "state": state}),
        )
        .unwrap_err();
        let AppError::InvalidInput(message) = err else {
            panic!("{state} 必须被 InvalidInput 拒绝，实际 {err:?}");
        };
        // 错误必须说清允许什么（否则模型只会反复试空格 / 大小写变体）。
        assert!(message.contains("done"), "{}", message);
        assert!(message.contains("failed"), "{}", message);
    }
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );
}

/// `blocked` 过了工具层校验，但**冻结的裁决仍在 manager**（不变量 4）。
///
/// 这条测试记录的是一个**分层事实**而不是需求：工具层按 design §4.2 接受
/// `blocked`，而 `TeamManager::update_task` 只允许 owner 走
/// `in_progress`/`awaiting_approval`/`done`/`failed` —— 冻结属于租约回收
/// （`reclaim_expired`: `reclaim_count > 3 → blocked`），不是 owner 的自助操作。
/// 保留它让「工具接受但 manager 拒绝」这个缝可见，未来若要放开必须同时改两处。
#[test]
fn task_update_blocked_is_judged_by_the_manager_not_the_tool_layer() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let err = call(
        &manager,
        &worker(W1),
        "task_update",
        &json!({"task_id": "t1", "state": "blocked"}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );
}

/// `to` 必须是**本队**成员：外队成员与不存在一律 `NotFound`（不泄漏别队花名册）。
#[test]
fn team_send_to_a_foreign_member_is_not_found() {
    let manager = seeded();
    for to in [OUTSIDER, "nobody@tm_1"] {
        let err = call(
            &manager,
            &lead(),
            "team_send",
            &json!({"to": to, "message": "hi"}),
        )
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{to}: {err:?}");
    }
}

/// 目标 `Awaiting` → `Conflict("target_blocked")`（design §4.3：**不写任何字节**）。
///
/// 保护的不变量：在等人（审批/输入）的成员收不到投递 —— 往它的 stdin 写消息
/// 会把等待中的提示符吃进半行输入，后果是不可见的状态污染。
#[test]
fn team_send_to_awaiting_member_is_target_blocked() {
    let manager = seeded();
    manager
        .observe_signal(
            W2,
            crate::agent::team::types::MemberSignal::ApprovalRequested,
            1_000,
        )
        .unwrap();
    assert_eq!(manager.member(W2).unwrap().state, MemberState::Awaiting);

    let err = call(
        &manager,
        &lead(),
        "team_send",
        &json!({"to": W2, "message": "hi"}),
    )
    .unwrap_err();
    assert_eq!(err.to_string(), "Conflict: target_blocked");
}

/// `task_id` 必须属于本队（外队任务 → `NotFound`）。
///
/// 保护的不变量：任务 id 是全局键（`t1` 在每队都叫 `t1`），若不校验归属，
/// 队长会改到别队的任务上。
#[test]
fn task_from_another_team_is_not_found() {
    let manager = seeded();
    manager.create_task(task("t1", OTHER)).unwrap();
    for wire in ["task_claim", "task_update"] {
        // `task_claim` 现在是 worker 专属；`task_update` 两个角色都能调，用队长验证
        // 才能证明「换角色也一样挡住跨队」。
        let principal = if wire == "task_claim" {
            worker(W1)
        } else {
            lead()
        };
        let err = call(
            &manager,
            &principal,
            wire,
            &json!({"task_id": "t1", "state": "done"}),
        )
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{wire}: {err:?}");
    }
}

/// `task_create` 的依赖必须存在且同队 —— 否则写进板上的是一条永不满足的边。
#[test]
fn task_create_rejects_unknown_or_foreign_dependency() {
    let manager = seeded();
    manager.create_task(task("t9", OTHER)).unwrap();
    for dependency in ["nope", "t9"] {
        let err = call(
            &manager,
            &lead(),
            "task_create",
            &json!({"title": "t", "body": "b", "depends_on": [dependency], "assignee": W1}),
        )
        .unwrap_err();
        assert!(
            matches!(err, AppError::NotFound(_)),
            "{dependency}: {err:?}"
        );
    }
}

/// 整队关闭需要 `closing` 状态机（P4 §4.2）→ 本步必须 `Unsupported` 而不是静默成功。
///
/// 错误文案面向**队长模型**：它只该读到「现在还不能整队关，请逐个关」，不该读到
/// 本仓的阶段编号（那对模型是噪声，也无法行动）。
#[test]
fn team_close_without_member_id_is_no_longer_unsupported() {
    let manager = seeded();
    // 这条护栏原本钉的是「整队关闭还没实现」（Unsupported）。现在它已实现，
    // 判据翻转为「必须真的把团队推进 closing」—— 见 `team_close_without_a_member_id_*`。
    assert!(call(&manager, &lead(), "team_close", &json!({})).is_ok());
    assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Closing);
}

// ── 全部工具的 happy path（每个 `ToolReply` 变体各一条）─────────────────

/// `team_status` → `ToolReply::Status`：花名册 + 板摘要 + 租约剩余秒。
///
/// 载荷断言（红线 4）：视图只含 id / 名字 / 角色 / 状态 / 取证 / 租约秒 + 三个计数。
#[test]
fn team_status_reports_roster_and_board_summary() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    let now = now_millis();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, now)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some("ok"),
            None,
            now + 10,
        )
        .unwrap();
    manager.create_task(task("t2", TEAM)).unwrap();

    let reply = call(&manager, &lead(), "team_status", &json!({})).unwrap();
    let ToolReply::Status(view) = reply else {
        panic!("team_status 必须返回 Status，实际 {reply:?}");
    };
    assert_eq!(view.team_id, TEAM);
    assert_eq!(view.team_state, TeamState::Open);
    assert_eq!(view.members.len(), 3);
    assert_eq!(view.task_total, 2);
    assert_eq!(view.task_done, 1);
    assert_eq!(view.task_open, 1);
    // 无在飞任务的成员 → None（不是 0：0 表示「租约已超时」）。
    assert_eq!(view.members[0].lease_remaining_secs, None);

    // 红线 4：视图里不得出现正文 / 摘要 / transcript 类字段。
    let json = serde_json::to_value(&view).unwrap();
    let mut keys: Vec<&str> = json
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            // 成员数（不含队长）：两个面（`team_status` 与团队清单）必须同源。
            "memberCount",
            "members",
            "taskDone",
            "taskOpen",
            "taskTotal",
            "teamId",
            "teamState"
        ]
    );
    let mut member_keys: Vec<&str> = json["members"][0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    member_keys.sort_unstable();
    // `verification` 是 AC2 的判据（见 `view::MemberStatusView` 的文档）：花名册必须能
    // 区分「空闲」与「空闲但未声明」，而这两者的 `state` 完全相同。
    //
    // 另外几项是「这一行能干什么 / 现在是什么样」：`agentId` + `tier`（能力边界）、
    // `workspace`（在哪干活）、`channel`（怎么发消息）、`session`（**点开它的唯一凭据**）、
    // `sealed`（用户关掉过没有）。少了 `session`，成员进程虽然在跑、面板却只能看队长 ——
    // 花名册成了只读名单；少了 `sealed`，面板无法区分「跑到一半退了」与「用户关掉了」
    // （两者的恢复动作相反）。
    assert_eq!(
        member_keys,
        vec![
            "agentId",
            "agentSessionId",
            "channel",
            "leaseRemainingSecs",
            "memberId",
            "name",
            "persona",
            "resumable",
            "role",
            "sealed",
            "session",
            "state",
            "tier",
            "verification",
            "workspace"
        ]
    );
}

/// 在飞任务的租约剩余秒必须由「起租时间 + ttl - now」推出（无在飞任务时 `None`）。
#[test]
fn team_status_computes_lease_remaining_from_the_live_task() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, now_millis())
        .unwrap();

    let ToolReply::Status(view) = call(&manager, &lead(), "team_status", &json!({})).unwrap()
    else {
        panic!("必须是 Status");
    };
    let w1 = view.members.iter().find(|m| m.member_id == W1).unwrap();
    let remaining = w1.lease_remaining_secs.expect("在飞任务必须有租约剩余秒");
    assert!(
        (0..=DEFAULT_LEASE_TTL_SECS).contains(&remaining),
        "剩余秒 {remaining} 不在 [0, ttl] 内"
    );
    let lead_row = view.members.iter().find(|m| m.member_id == LEAD).unwrap();
    assert_eq!(lead_row.lease_remaining_secs, None);
}

/// `team_send` → `ToolReply::NeedsDelivery`（本步不投递），且**投递文本已带发送者**。
///
/// 发送者来自 principal，不是入参（`team_send` 没有 `from` 参数）：模型不得冒充队友。
/// 拼接发生在**这一层**（principal 在手边），执行层只拿到「要写进 stdin 的那一行」。
#[test]
fn team_send_returns_needs_delivery_without_writing_anything() {
    let manager = seeded();
    let reply = call(
        &manager,
        &worker(W1),
        "team_send",
        &json!({"to": W2, "message": "please rebase"}),
    )
    .unwrap();
    assert_eq!(
        reply,
        ToolReply::NeedsDelivery {
            to: W2.into(),
            // 发送者是 principal（W1），**不是**收件人。
            text: format!("[team] {W1}: please rebase"),
        }
    );
}

/// 投递文本里的发送者必须是 principal，**不是**收件人。
///
/// 保护的不变量：把 `from` 换成 `to` 时投递仍然「成功」（成员确实收到了一行字），差别只
/// 在于那一行把发送者写成了接收人自己 —— 队长永远看不出谁在跟它说话，而所有测试依然是
/// 绿的。所以这条用例必须存在。
#[test]
fn the_delivery_text_names_the_sender_not_the_recipient() {
    let manager = seeded();
    let ToolReply::NeedsDelivery { text, .. } = call(
        &manager,
        &worker(W1),
        "team_send",
        &json!({"to": W2, "message": "please rebase"}),
    )
    .unwrap() else {
        panic!("必须是 NeedsDelivery");
    };
    assert!(text.contains(&format!("[team] {W1}:")), "{text}");
    assert!(
        !text.contains(&format!("[team] {W2}:")),
        "投递文本不得把收件人当作发送者：{text}"
    );
}

/// 正文**逐字**保留（拼接不做任何加工）。
#[test]
fn the_delivery_text_keeps_the_body_verbatim() {
    let manager = seeded();
    let body = "\n  line1\n\tline2  \n";
    let ToolReply::NeedsDelivery { text, .. } = call(
        &manager,
        &worker(W1),
        "team_send",
        &json!({"to": W2, "message": body}),
    )
    .unwrap() else {
        panic!("必须是 NeedsDelivery");
    };
    assert_eq!(text, format!("[team] {W1}: {body}"));
}

/// `NeedsDelivery` 的**线上键名**（camelCase）与变体名逐字钉住。
///
/// # 为什么是 `text` 而不是 `from` + `message`
///
/// 模型看到的是**投递文本**，不是发送者字段：发送者已经在正文里（`[team] w1@tm_1: …`）。
/// 一个 `from` 字段是模型无行动可做的执行参数（它既改不了也用不上），并且会给「谁发的」
/// 造出第二个源（字段 vs 正文里拼好的那一份）—— 两份迟早不一致。
///
/// 反例（本用例挡的正是它）：把 `from` 加回 wire —— 键集多一个键，而「模型只该看到投递
/// 文本」这条裁决没有任何别的地方能发现被推翻。
#[test]
fn the_needs_delivery_payload_uses_the_documented_wire_keys() {
    let manager = seeded();
    let reply = call(
        &manager,
        &worker(W1),
        "team_send",
        &json!({"to": W2, "message": "hi"}),
    )
    .unwrap();
    let json = serde_json::to_value(&reply).unwrap();
    let body = json
        .get("needs_delivery")
        .unwrap_or_else(|| panic!("变体名必须是 `needs_delivery`：{json}"));
    let mut keys: Vec<&str> = body
        .as_object()
        .unwrap_or_else(|| panic!("载荷必须是对象：{json}"))
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec!["text", "to"],
        "载荷键集变了就必须同步模型侧 / 执行层的读法"
    );
    assert_eq!(body["to"], W2);
    assert_eq!(
        body["text"],
        format!("[team] {W1}: hi"),
        "发送者必须在**正文里**（那是接收方唯一的身份线索）"
    );
}

// ───────────────────────────────────────────────────────────────
// 线协议 ⇄ 领域副作用（一一对应）
// ───────────────────────────────────────────────────────────────

/// **每个** `ToolReply` 变体都必须在 [`effect_for`] 里有明确答案。
///
/// # 这条判据挡的是什么
///
/// 新增一个工具（因此新增一个 `ToolReply` 变体）而忘了写翻译 —— 症状是「工具返回成功、
/// 副作用静默不发生」：队长以为成员起来了 / 消息送达了，实际上什么都没做。
///
/// # 两层保护
///
/// ① `effect_for` 的 `match` 没有 `_` 分支 ⇒ 新增变体直接**编译不过**；
/// ② 这条用例把「九个变体各自的答案」写下来，于是变体名单本身在 diff 里可见 ——
///    改判据（比如「`team_list` 也要落副作用」）必须显式改这里。
#[test]
fn every_tool_reply_variant_is_translated() {
    use crate::agent::team::execution::{Effect, EffectOutcome};
    use crate::agent::team::options::default_options;
    use crate::agent::team::view::{TeamList, TeamStatusView};
    use crate::agent::team::wait::{WaitOutcome, WaitSnapshot};

    let samples: Vec<(&str, ToolReply, bool)> = vec![
        (
            "status",
            ToolReply::Status(TeamStatusView {
                team_id: TEAM.into(),
                team_state: TeamState::Open,
                members: Vec::new(),
                task_total: 0,
                task_open: 0,
                task_done: 0,
                member_count: 0,
            }),
            false,
        ),
        ("tasks", ToolReply::Tasks(Vec::new()), false),
        ("options", ToolReply::Options(default_options(0)), false),
        ("task", ToolReply::Task(task("t1", TEAM)), false),
        (
            "member_created",
            ToolReply::MemberCreated {
                member_id: W1.into(),
                tier: tier_of(admission_for("claude-code").expect("admitted")),
                unverified: Vec::new(),
            },
            true,
        ),
        (
            "needs_delivery",
            ToolReply::NeedsDelivery {
                to: W1.into(),
                text: format!("[team] {LEAD}: hi"),
            },
            true,
        ),
        (
            "closed",
            ToolReply::Closed {
                team_id: TEAM.into(),
                member_id: None,
                members_closed: vec![W1.into()],
                members_failed: Vec::new(),
                team_state: TeamState::Closing,
                notes: vec!["n".into()],
            },
            true,
        ),
        (
            "team_list",
            ToolReply::TeamList(TeamList {
                teams: Vec::new(),
                truncated: false,
            }),
            false,
        ),
        (
            "wait",
            ToolReply::Wait(WaitOutcome::Timeout {
                snapshot: WaitSnapshot {
                    team_id: TEAM.into(),
                    members: Vec::new(),
                    tasks: Vec::new(),
                    gone: None,
                },
            }),
            false,
        ),
    ];

    for (name, reply, has_effect) in samples {
        assert_eq!(
            effect_for(&reply).is_some(),
            has_effect,
            "`{name}` 的副作用判定变了就必须同步执行层：{reply:?}"
        );
    }

    // 三个有副作用的变体：**逐字段**落到领域类型里（少一个字段 = 执行层拿不到那条信息）。
    assert_eq!(
        effect_for(&ToolReply::NeedsDelivery {
            to: W1.into(),
            text: "hi".into(),
        }),
        Some(Effect::Deliver {
            to: W1.into(),
            text: "hi".into()
        })
    );
    assert_eq!(
        effect_for(&ToolReply::Closed {
            team_id: TEAM.into(),
            member_id: Some(W1.into()),
            members_closed: vec![W2.into()],
            members_failed: Vec::new(),
            team_state: TeamState::Closing,
            notes: vec!["n".into()],
        }),
        Some(Effect::Close(execution::ClosePlan {
            team_id: TEAM.into(),
            member_id: Some(W1.into()),
            targets: vec![W2.into()],
            team_state: TeamState::Closing,
            notes: vec!["n".into()],
        }))
    );

    // 回翻：`Applied` 原样返回那条回复（起进程 / 投递没有第二个版本）。
    let created = ToolReply::MemberCreated {
        member_id: W1.into(),
        tier: tier_of(admission_for("claude-code").expect("admitted")),
        unverified: Vec::new(),
    };
    assert_eq!(
        reply_for(&created, EffectOutcome::Applied),
        created,
        "没有「执行之后」的事实可说的动作，回复必须原样"
    );

    // 回翻：`Closed` 用**执行之后**的事实（团队可能已经从 closing 变成 closed）。
    let decision = ToolReply::Closed {
        team_id: TEAM.into(),
        member_id: None,
        members_closed: vec![W1.into(), W2.into()],
        members_failed: Vec::new(),
        team_state: TeamState::Closing,
        notes: vec![],
    };
    let factual = reply_for(
        &decision,
        EffectOutcome::Closed(execution::CloseOutcome {
            team_id: TEAM.into(),
            member_id: None,
            members_closed: vec![W1.into()],
            members_failed: Vec::new(),
            team_state: TeamState::Sealed,
            notes: vec!["n".into()],
        }),
    );
    assert_eq!(
        factual,
        ToolReply::Closed {
            team_id: TEAM.into(),
            member_id: None,
            members_closed: vec![W1.into()],
            members_failed: Vec::new(),
            team_state: TeamState::Sealed,
            notes: vec!["n".into()],
        },
        "执行之后的事实必须覆盖决定层的意图（teamState / membersClosed 都是）"
    );
}

/// `task_create` → `ToolReply::Task`，且 id 由板上最大序号派生（`t1`、`t2`…）。
#[test]
fn task_create_returns_the_persisted_task_and_increments_ids() {
    let manager = seeded();
    let reply = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "build", "body": "run cargo build", "lease_ttl": 60, "assignee": W1}),
    )
    .unwrap();
    let ToolReply::Task(task) = reply else {
        panic!("task_create 必须返回 Task，实际 {reply:?}");
    };
    assert_eq!(task.id, "t1");
    assert_eq!(task.team_id, TEAM);
    assert_eq!(task.state, TeamTaskState::Pending);
    assert_eq!(task.lease_ttl, 60);
    assert_eq!(task.owner, None);

    let ToolReply::Task(second) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "test", "body": "run tests", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    assert_eq!(second.id, "t2");
    assert_eq!(second.lease_ttl, DEFAULT_LEASE_TTL_SECS);
}

/// `task_create` 的 `assignee`（R1 / R2 / AC2 / AC3）：指派是**计划事实**。
///
/// 三件事必须同时成立，每一条各自防一个事故：
///
/// | 断言 | 漏了会怎样 |
/// | --- | --- |
/// | 回包与落库都是被指派者 | 队长以为派给了 w1，而板上没有任何人 |
/// | `state` / `owner` / `claimed_at` 不变 | 「指派 = 自动认领」会让排队任务被租约回收器抢走 owner（design §1）|
/// | 板上有且只有一张卡 | 校验失败时已写了一半（两相位里「被拒的请求不得留下行」）|
#[test]
fn task_create_persists_the_assignee_without_claiming_the_task() {
    let manager = seeded();
    let reply = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "build", "body": "run cargo build", "assignee": W1}),
    )
    .unwrap();
    let ToolReply::Task(task) = reply else {
        panic!("task_create 必须返回 Task，实际 {reply:?}");
    };
    assert_eq!(task.assignee.as_deref(), Some(W1), "回包必须带被指派者");
    // 指派 ≠ 认领：三个执行事实一个都不许被改写。
    assert_eq!(task.state, TeamTaskState::Pending);
    assert_eq!(task.owner, None);
    assert_eq!(task.claimed_at, None);

    // 落库一致（不是只改了回包）：读路径拿到的必须是同一个事实。
    let stored = manager
        .store()
        .get_task(&TaskRef::new(TEAM, &task.id))
        .unwrap()
        .expect("任务必须已落库");
    assert_eq!(stored.assignee.as_deref(), Some(W1));
    assert_eq!(stored.state, TeamTaskState::Pending);
    assert_eq!(manager.tasks(TEAM).len(), 1);
}

/// `task_retry`（任务动作 R1/R2，AC4）：工具面只做授权与寻址；状态门、预算清零、
/// 交接内容保留全部由 `manager::retry_task` 兑现 —— 两个入口一条判据。
#[test]
fn task_retry_by_the_lead_returns_the_task_and_clears_the_runtime() {
    let manager = seeded();
    let ToolReply::Task(created) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "build", "body": "run cargo build", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    manager.claim_task(&created.key(), W1, 1_000).unwrap();
    manager
        .update_task(
            &created.key(),
            W1,
            TeamTaskState::Failed,
            Some("boom"),
            None,
            1_100,
        )
        .unwrap();

    let ToolReply::Task(retried) = call(
        &manager,
        &lead(),
        "task_retry",
        &json!({"task_id": created.id}),
    )
    .unwrap() else {
        panic!("task_retry 必须返回 Task");
    };
    assert_eq!(retried.state, TeamTaskState::Pending);
    assert_eq!(retried.owner, None);
    assert_eq!(retried.claimed_at, None);
    assert_eq!(retried.reclaim_count, 0);
    // 交接内容不洗掉：summary 是下一轮接手者的输入。
    assert_eq!(retried.summary.as_deref(), Some("boom"));
}

/// 授权矩阵：`task_retry` 是 Lead 专属格 —— worker 调用被拒，任务原地不动。
#[test]
fn task_retry_by_a_worker_is_rejected_by_the_matrix() {
    let manager = seeded();
    let ToolReply::Task(created) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    manager.claim_task(&created.key(), W1, 1_000).unwrap();
    manager
        .update_task(&created.key(), W1, TeamTaskState::Failed, None, None, 1_100)
        .unwrap();

    let err = call(
        &manager,
        &worker(W1),
        "task_retry",
        &json!({"task_id": created.id}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&created.key()).unwrap().state,
        TeamTaskState::Failed
    );
}

/// `done` 拒绝的文案穿过工具面原样可达 —— 模型据此换动作（建新任务 + 声明依赖）
/// 而不是重试到死。
#[test]
fn task_retry_rejects_a_done_task_with_an_actionable_message() {
    let manager = seeded();
    let ToolReply::Task(created) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    manager.claim_task(&created.key(), W1, 1_000).unwrap();
    manager
        .update_task(&created.key(), W1, TeamTaskState::Done, None, None, 1_100)
        .unwrap();

    let err = call(
        &manager,
        &lead(),
        "task_retry",
        &json!({"task_id": created.id}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert!(
        format!("{err}").contains("task_create"),
        "done 的拒绝要指向建新任务：{err}"
    );
}

/// R2 穿过工具面：`task_update.artifacts` 的 wire 形状解析（kind 封闭枚举）。
/// 路径安全（红线 8）在 manager 判 —— 这里用 commit 类覆盖 wire→落库 这条腿。
#[test]
fn task_update_persists_artifacts_from_the_wire() {
    let manager = seeded();
    let ToolReply::Task(created) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    manager.claim_task(&created.key(), W1, 1_000).unwrap();

    let ToolReply::Task(updated) = call(
        &manager,
        &worker(W1),
        "task_update",
        &json!({
            "task_id": created.id,
            "state": "done",
            "summary": "conclusion only",
            "artifacts": [
                {"kind": "commit", "value": "abc123"},
                {"kind": "pull_request", "value": "PR-42"}
            ]
        }),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    assert_eq!(updated.artifacts.len(), 2);
    assert_eq!(updated.artifacts[0].kind, ArtifactKind::Commit);
    assert_eq!(updated.artifacts[1].value, "PR-42");
}

/// R2：未知 kind 在 wire 层就被拒（封闭枚举，不留给 manager 二次裁决）。
#[test]
fn task_update_rejects_an_unknown_artifact_kind() {
    let manager = seeded();
    let ToolReply::Task(created) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    manager.claim_task(&created.key(), W1, 1_000).unwrap();

    let err = call(
        &manager,
        &worker(W1),
        "task_update",
        &json!({
            "task_id": created.id,
            "state": "done",
            "artifacts": [{"kind": "url", "value": "https://example.com"}]
        }),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(
        format!("{err}").contains("path | commit | pull_request"),
        "{err}"
    );
}

/// R3 改派穿过工具面：带 `assignee` 时落库成新的被指派者（同一份 `assignee_value`
/// 校验 —— 计划成员也合法）。
#[test]
fn task_retry_reassigns_when_given_an_assignee() {
    let manager = seeded();
    let ToolReply::Task(created) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    manager.claim_task(&created.key(), W1, 1_000).unwrap();
    manager
        .update_task(&created.key(), W1, TeamTaskState::Failed, None, None, 1_100)
        .unwrap();

    let ToolReply::Task(retried) = call(
        &manager,
        &lead(),
        "task_retry",
        &json!({"task_id": created.id, "assignee": W2}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    assert_eq!(retried.assignee.as_deref(), Some(W2));
    let stored = manager
        .store()
        .get_task(&TaskRef::new(TEAM, &created.id))
        .unwrap()
        .expect("任务必须已落库");
    assert_eq!(stored.assignee.as_deref(), Some(W2));
}

/// R3.2：`assignee` 允许「**计划中的**成员」—— 成员行还没 spawn，但 id 形状合法。
///
/// 这是解开顺序死锁的关键：参与人数由任务板决定，所以必须能「先写任务带指派 →
/// 再为这些指派起人」。要求成员已落库会反过来逼队长先把 CLI 池填满。
#[test]
fn task_create_accepts_a_planned_member_id() {
    let manager = seeded();
    for planned in ["solver@tm_1", "reviewer@tm_1"] {
        let ToolReply::Task(task) = call(
            &manager,
            &lead(),
            "task_create",
            &json!({"title": "t", "body": "b", "assignee": planned}),
        )
        .unwrap() else {
            panic!("计划成员必须能先被指派");
        };
        assert_eq!(task.assignee.as_deref(), Some(planned));
        assert!(manager.member(planned).is_none(), "指派不得顺手建成员行");
    }
    assert_eq!(manager.tasks(TEAM).len(), 2);
}

/// R3.2：跨队 id / 畸形 id 仍必须拒，且理由可行动（列本队成员）。
#[test]
fn task_create_rejects_a_foreign_assignee_and_lists_the_roster() {
    let manager = seeded();
    for outsider in [OUTSIDER, "nobody", "x9@tm_9"] {
        let err = call(
            &manager,
            &lead(),
            "task_create",
            &json!({"title": "t", "body": "b", "assignee": outsider}),
        )
        .unwrap_err();
        assert!(
            matches!(&err, AppError::NotFound(_) | AppError::InvalidInput(_)),
            "不合格的 assignee 必须被拒绝，实际 {err:?}"
        );
        let message = err.to_string();
        assert!(message.contains(outsider), "必须点名谁不合格：{message}");
        for member in [LEAD, W1, W2] {
            assert!(
                message.contains(member),
                "必须列出本队成员 {member}（模型据此自我纠正）：{message}"
            );
        }
    }
    // 被拒的请求不得留下任务行（否则板上多一张没人能认领的卡）。
    assert!(manager.tasks(TEAM).is_empty(), "拒绝路径不得落库");
}

/// R3.1：`assignee` **必填**。缺省不是「未指派」，而是一个会被拒绝的坏请求 ——
/// 没有指派的任务无法为任何成员提供 spawn 依据，队长必须先把活分给人。
#[test]
fn task_create_without_an_assignee_is_rejected() {
    let manager = seeded();
    let err = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b"}),
    )
    .unwrap_err();
    let AppError::InvalidInput(message) = &err else {
        panic!("缺 assignee 必须 InvalidInput，实际 {err:?}");
    };
    assert!(message.contains("assignee"), "{message}");
    assert!(manager.tasks(TEAM).is_empty(), "拒绝路径不得落库");
}

/// R3.3 / G2（本轮核心）：**只起被指派到的成员**。
///
/// 现场事故：2 个任务起了 4 个 worker —— 因为 `team_spawn` 没有任何「这块活是谁的」
/// 约束，队长把 CLI 池当成必须填满的花名册。这里用板上的 assignee 集合当硬闸门：
/// 没有指派的 spawn 必须被拒且不留成员行。
#[test]
fn spawn_requires_an_open_assignment() {
    let manager = seeded();
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &spawn_args("claude-code", "w9"),
    )
    .unwrap_err();
    let AppError::Conflict(message) = &err else {
        panic!("未指派的成员必须 Conflict，实际 {err:?}");
    };
    assert!(message.contains("w9@tm_1"), "要点名被拒的成员：{message}");
    assert!(
        message.contains("assignee"),
        "理由要指向 task_create(assignee=…)：{message}"
    );
    assert!(manager.member("w9@tm_1").is_none(), "拒绝路径不得落库");
}

/// R3.3 / AC3.4：起的人数 = 板上不同指派人数。
///
/// 3 个任务只指派了 2 个不同的成员（其中一人承接有依赖的两件活）⇒ 只能起 2 次，
/// 第 3 个名字（不在任何 assignee 里）必须被拒。这也同时证明「同一成员承接多个
/// 有顺序的任务」没有被「一人一任务」之类的硬约束误杀。
#[test]
fn spawn_count_is_bounded_by_distinct_assignees() {
    let manager = seeded();
    for (title, assignee, depends_on) in [
        ("design", "solver@tm_1", json!([])),
        ("review", "reviewer@tm_1", json!(["t1"])),
        ("ship", "solver@tm_1", json!(["t2"])),
    ] {
        call(
            &manager,
            &lead(),
            "task_create",
            &json!({"title": title, "body": "b", "assignee": assignee, "depends_on": depends_on}),
        )
        .unwrap();
    }
    assert_eq!(manager.tasks(TEAM).len(), 3, "依赖链复用必须能写进板");

    spawn_ok(&manager, &lead(), &spawn_args("claude-code", "solver"));
    spawn_ok(&manager, &lead(), &spawn_args("codex", "reviewer"));
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &spawn_args("pi", "checker"),
    )
    .unwrap_err();
    let AppError::Conflict(message) = &err else {
        panic!("第 3 个（无指派的）成员必须被拒，实际 {err:?}");
    };
    assert!(message.contains("checker@tm_1"), "{message}");
    assert!(
        manager.member("solver@tm_1").is_some(),
        "被指派的 solver 必须起了"
    );
    assert!(
        manager.member("reviewer@tm_1").is_some(),
        "被指派的 reviewer 必须起了"
    );
    assert!(
        manager.member("checker@tm_1").is_none(),
        "没有指派的 checker 不许起"
    );
}

/// R3.3：任务终结后不再构成 spawn 依据（重试/改派是另一条路径）。
///
/// 直接打 [`TeamManager::has_open_assignment`] 这条纯判据：spawn 侧的拒绝已由
/// `spawn_requires_an_open_assignment` 钉住，这里只证明「未终结」这个口径没写反。
#[test]
fn a_terminal_assignment_does_not_justify_a_spawn() {
    let manager = seeded();
    call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "assignee": W1}),
    )
    .unwrap();
    let key = TaskRef::new(TEAM, "t1");
    let now = crate::common::utils::time::now_millis();
    assert!(
        manager.has_open_assignment(TEAM, W1),
        "pending 的指派必须允许起人"
    );
    manager.claim_task(&key, W1, now).unwrap();
    manager
        .force_done(&key, LEAD, "fixture: task settled", now)
        .unwrap();
    assert!(
        !manager.has_open_assignment(TEAM, W1),
        "done 的任务不该再为它起新进程"
    );
}

/// 任务 id 的命名空间是**队内**的：另一个队建的第一个任务**必须**是 `t1`。
///
/// # 这条判据的来历（D1 的复盘）
///
/// v16 期这里是反过来的（`a_second_team_continues_the_global_task_sequence`）：
/// `team_task.id` 是单列主键，于是新团队的空板算出 `t1` 会撞上别队的 `t1`
/// （2026-11-03 真实现场：`tm_1a196cefa87` 已占 t1/t2/t3，再建一个队就派不出活），
/// 权宜之计是让序号**全库**单调 —— 代价是新队的第一件活叫 `t7`。
///
/// 主键改成 `(team_id, id)` 之后，全局序号唯一的理由消失了：现在**必须**回到
/// 每队从 `t1` 开始（任务 id 是队长与成员在对话里互相指代的东西，越短越好），
/// 而「跨队同名」由 `TaskRef` 在类型层兜住（见 `a_task_id_is_only_unique_inside_its_team`）。
#[test]
fn a_new_team_numbers_its_tasks_from_one() {
    let manager = seeded();
    for title in ["a", "b", "c"] {
        let ToolReply::Task(task) = call(
            &manager,
            &lead(),
            "task_create",
            &json!({"title": title, "body": "work", "assignee": W1}),
        )
        .unwrap() else {
            panic!("必须是 Task");
        };
        assert_eq!(task.team_id, TEAM);
    }
    assert_eq!(manager.tasks(TEAM).len(), 3);

    // 队 B 的空板 → `t1`（不是接着队 A 的水位线往下数）。
    let other_lead = principal(OUTSIDER, MemberRole::Lead, OTHER);
    let ToolReply::Task(first_of_other) = call(
        &manager,
        &other_lead,
        "task_create",
        &json!({"title": "first", "body": "work", "assignee": OUTSIDER}),
    )
    .unwrap() else {
        panic!("必须是 Task（新团队的第一个任务不得 Conflict）");
    };
    assert_eq!(
        first_of_other.id, "t1",
        "队 B 从 t1 开始编号（队 A 的 t1/t2/t3 不是它的水位线）"
    );
    assert_eq!(first_of_other.team_id, OTHER);

    // 两个队的 `t1` 并存，互不覆盖（复合主键的直接收益）。
    assert_eq!(manager.tasks(TEAM).len(), 3);
    assert_eq!(manager.tasks(OTHER).len(), 1);
}

/// **判据 1**：`t1` 只在队内唯一 —— A 的 `t1` 与 B 的 `t1` 是两条不同的任务。
///
/// 三个断言各挡一个事故：
///
/// 1. 内容不同：两行没有互相覆盖（`HashMap<String, TeamTask>` 会在这里变红）；
/// 2. `update_task(A/t1, done)` 之后 B/t1 状态不变（写路径没有串台）；
/// 3. `view::task_detail(B/t1)` 返回 B 的正文而不是 A 的（读路径没有串台）。
#[test]
fn a_task_id_is_only_unique_inside_its_team() {
    let manager = seeded();
    let mut a = task("t1", TEAM);
    a.title = "A 的活".into();
    a.body = "A 的正文".into();
    let mut b = task("t1", OTHER);
    b.title = "B 的活".into();
    b.body = "B 的正文".into();
    manager.create_task(a).unwrap();
    manager.create_task(b).unwrap();

    let a_key = TaskRef::new(TEAM, "t1");
    let b_key = TaskRef::new(OTHER, "t1");
    assert_eq!(manager.task(&a_key).unwrap().title, "A 的活");
    assert_eq!(manager.task(&b_key).unwrap().title, "B 的活");

    // 队 A 的 t1 由 W1 认领并声明完成。
    manager.claim_task(&a_key, W1, 1_000).unwrap();
    manager
        .update_task(&a_key, W1, TeamTaskState::Done, Some("ok"), None, 1_100)
        .unwrap();
    assert_eq!(manager.task(&a_key).unwrap().state, TeamTaskState::Done);
    assert_eq!(
        manager.task(&b_key).unwrap().state,
        TeamTaskState::Pending,
        "改 A/t1 不得改动 B/t1"
    );

    // 读路径：详情必须是 B 自己的正文。
    let detail = view::task_detail(&manager, &b_key).expect("B/t1 的详情");
    assert_eq!(detail.body, "B 的正文");
    assert_eq!(detail.card.team_id.as_str(), OTHER);
    assert_eq!(detail.card.id, "t1");
}

/// **判据 4**：`(tm_b, t1)` 不存在时返回 `NotFound`，**不许回落到 `tm_a` 的 t1`**。
#[test]
fn task_detail_rejects_a_pair_that_does_not_belong() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();

    // 队 B 上没有 `t1`（尽管队 A 有）。
    let err = view::task_detail(&manager, &TaskRef::new(OTHER, "t1")).expect_err("必须 404");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    let message = err.to_string();
    assert!(message.contains(OTHER), "错误必须点名被问的队：{message}");
}

/// **判据 5**：`depends_on` 按**队内**解析 —— 跨队的同名 id **不得**被当成依赖满足。
///
/// # 为什么把「本队缺那个 id」做成主判据
///
/// 「按 id 找」的实现（`values().find(|t| t.id == dep)`）在两个队都有 `t1` 时是
/// **不确定**的：它可能命中本队那个（于是看起来正确）。所以这里构造一个只有一种
/// 可能命中的局面：**本队没有 `t1`**，而队 B 的 `t1` 已经 `done`。
///
/// - 正确实现（按 `(team_id, id)` 解析）→ `NotFound`（依赖不存在）；
/// - 按 id 解析 → 命中队 B 那个 `done` → 认领成功（正是「跨队依赖被满足」的事故）。
#[test]
fn depends_on_resolves_inside_the_team() {
    let manager = seeded();

    // 队 B 的 t1 已经完成（一个「看起来能满足依赖」的跨队同名任务）。
    manager.create_task(task("t1", OTHER)).unwrap();
    let other_key = TaskRef::new(OTHER, "t1");
    manager.claim_task(&other_key, "x9@tm_2", 1_000).unwrap();
    manager
        .update_task(
            &other_key,
            "x9@tm_2",
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap();

    // 队 A 的 t2 依赖 `t1`，而**队 A 根本没有 t1**。
    let mut dependent = task("t2", TEAM);
    dependent.depends_on = vec!["t1".into()];
    manager.create_task(dependent).unwrap();

    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_200)
        .expect_err("本队没有 t1：依赖不得被队 B 的 t1 满足");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(
        err.to_string().contains(TEAM),
        "错误必须点名本队（依赖解析在队内）：{err}"
    );

    // 本队的 t1 建出来但还没 done → 仍然不能认领（依赖是「done」而不是「存在」）。
    manager.create_task(task("t1", TEAM)).unwrap();
    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_300)
        .expect_err("本队 t1 还是 pending");
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");

    // 本队 t1 完成后才可以。
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_400)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some("ok"),
            None,
            1_500,
        )
        .unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_600)
        .expect("本队依赖已满足");
}

/// 序号是**数值**序：`t10` 之后是 `t11`（字符串比较会退回 `t2`）。
#[test]
fn the_task_sequence_grows_numerically_past_t9() {
    let manager = seeded();
    for id in ["t9", "t10"] {
        manager.create_task(task(id, TEAM)).unwrap();
    }
    let ToolReply::Task(next) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "next", "body": "work", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    assert_eq!(next.id, "t11", "`max(id)` 字符串比较会得到 t9 → t10 重撞");
}

/// `task_claim` → `ToolReply::Task`（`claimed` + owner = 调用者）。
#[test]
fn task_claim_returns_the_claimed_task() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    let reply = call(
        &manager,
        &worker(W1),
        "task_claim",
        &json!({"task_id": "t1"}),
    )
    .unwrap();
    let ToolReply::Task(task) = reply else {
        panic!("task_claim 必须返回 Task，实际 {reply:?}");
    };
    assert_eq!(task.state, TeamTaskState::Claimed);
    assert_eq!(task.owner.as_deref(), Some(W1));
    assert!(task.claimed_at.is_some());
}

/// `task_list` → `ToolReply::Tasks`（可按 state 过滤；无过滤 = 全部）。
#[test]
fn task_list_returns_the_board_and_honours_the_state_filter() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager.create_task(task("t2", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
        .unwrap();

    let ToolReply::Tasks(all) = call(&manager, &worker(W1), "task_list", &json!({})).unwrap()
    else {
        panic!("task_list 必须返回 Tasks");
    };
    assert_eq!(all.len(), 2);

    let ToolReply::Tasks(pending) = call(
        &manager,
        &worker(W1),
        "task_list",
        &json!({"state": "pending"}),
    )
    .unwrap() else {
        panic!("必须是 Tasks");
    };
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, "t1");

    let err = call(
        &manager,
        &worker(W1),
        "task_list",
        &json!({"state": "nonsense"}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
}

// ───────────────────────────────────────────────────────────────
// `team_close`（决策层）+ 关闭中的写门禁 + `team_list`
// ───────────────────────────────────────────────────────────────

/// `Closed` 的字段摊平成测试结构，让每条断言都能点名自己保护哪条不变量。
#[derive(Debug)]
struct ClosedReply {
    team_id: String,
    member_id: Option<String>,
    members_closed: Vec<String>,
    members_failed: Vec<(String, String)>,
    team_state: TeamState,
    notes: Vec<String>,
}

fn closed_reply(reply: ToolReply) -> ClosedReply {
    match reply {
        ToolReply::Closed {
            team_id,
            member_id,
            members_closed,
            members_failed,
            team_state,
            notes,
        } => ClosedReply {
            team_id,
            member_id,
            members_closed,
            members_failed,
            team_state,
            notes,
        },
        other => panic!("team_close 必须返回 Closed，实际 {other:?}"),
    }
}

/// 单成员关闭：目标由 `member_id` 指明，**进程还没关**（那是执行层的事）。
///
/// 两条同时钉住：① 决定层不声称已关（`members_closed` 还空着 —— 两相位）；
/// ② `graceful` 本期不兑现必须在 `notes` 里**明说**（红线 14 的诚实面）。
#[test]
fn team_close_of_one_member_names_the_target_and_admits_graceful_is_a_no_op() {
    let manager = seeded();
    let reply = closed_reply(
        call(
            &manager,
            &lead(),
            "team_close",
            &json!({"member_id": W2, "graceful": true}),
        )
        .unwrap(),
    );

    assert_eq!(reply.team_id, TEAM);
    assert_eq!(reply.member_id.as_deref(), Some(W2));
    assert!(
        reply.members_closed.is_empty(),
        "决定层还没关掉任何东西：{:?}",
        reply.members_closed
    );
    assert!(reply.members_failed.is_empty());
    assert_eq!(reply.team_state, TeamState::Open, "关一个成员不改团队状态");
    assert!(
        reply.notes.iter().any(|note| note.contains("graceful")),
        "graceful 没兑现必须写在 notes 里：{:?}",
        reply.notes
    );
    assert!(
        !reply.notes.iter().any(|note| note.contains("lead")),
        "关一个成员时不该出现「队长 PTY 不关」这种噪音（那是整队关闭的事实）：{:?}",
        reply.notes
    );
    // 审计里留下「被要求过 graceful」这一条（与「做过」严格区分）。
    let events = manager.events(TEAM).unwrap();
    assert!(
        events
            .iter()
            .any(|event| event.kind == manager::EVENT_CLOSE_REQUEST
                && event
                    .detail
                    .as_deref()
                    .is_some_and(|d| d.contains("graceful=true"))),
        "必须记录 graceful_requested：{events:?}"
    );
}

/// 整队关闭：`open → closing`，返回待关列表（**不含队长**）。
#[test]
fn team_close_without_a_member_id_closes_the_whole_team() {
    let manager = seeded();
    let reply = closed_reply(call(&manager, &lead(), "team_close", &json!({})).unwrap());

    assert_eq!(reply.team_id, TEAM);
    assert_eq!(reply.member_id, None, "整队关闭没有单一目标");
    assert_eq!(
        reply.members_closed,
        vec![W1.to_owned(), W2.to_owned()],
        "待关列表 = 全部 worker（队长是发起方，不在里面）"
    );
    assert_eq!(reply.team_state, TeamState::Closing);
    assert_eq!(
        manager.team(TEAM).unwrap().state,
        TeamState::Closing,
        "状态必须真的落到库里（不是只在载荷里说说）"
    );
}

/// 队长成员不能走单成员关闭：关队长 = 关队。
#[test]
fn team_close_refuses_to_close_the_lead_as_a_member() {
    let manager = seeded();
    let err = call(&manager, &lead(), "team_close", &json!({"member_id": LEAD})).unwrap_err();
    let AppError::Conflict(message) = err else {
        panic!("关队长必须 Conflict，实际 {err:?}");
    };
    assert!(message.contains(LEAD), "{message}");
    assert!(
        message.contains("without `member_id`"),
        "必须指向正确的路径：{message}"
    );
}

/// `closing` 期间写操作一律拒绝（理由里带当前状态），读操作仍然可用。
///
/// 保护的不变量：状态机不是摆设 —— 一个正在解散的队不该还能 spawn / 派活 / 认领，
/// 但队长必须还能看到「还剩谁」（`team_status` / `task_list` / `team_list`）并重试关闭。
#[test]
fn a_closing_team_refuses_writes_but_answers_reads() {
    let manager = seeded();
    manager
        .begin_team_close(TEAM, crate::common::utils::time::now_millis())
        .unwrap();

    for (wire, args) in [
        (
            "team_spawn",
            json!({"agent_id": "claude-code", "name": "w9"}),
        ),
        (
            "task_create",
            json!({"title": "t", "body": "b", "assignee": W1}),
        ),
        ("task_update", json!({"task_id": "t1", "state": "done"})),
        ("team_send", json!({"to": W1, "message": "hi"})),
        ("team_wait", json!({"on": {"members": [W1]}})),
    ] {
        let err = call(&manager, &lead(), wire, &args).unwrap_err();
        let AppError::Conflict(message) = err else {
            panic!("{wire} 在 closing 里必须 Conflict，实际 {err:?}");
        };
        assert!(
            message.contains("closing"),
            "{wire} 的理由必须带当前状态：{message}"
        );
        assert!(
            message.contains(wire),
            "{wire} 的错误必须点名工具：{message}"
        );
    }

    // `task_claim` 是 worker 专属工具：队长这一格已被授权矩阵关掉（见
    // `authorize::tests::matrix_is_enforced_cell_by_cell`），所以 closing 判据要用
    // worker 主体来验证 —— 否则量到的是授权拒绝而不是状态拒绝。
    let err = call(
        &manager,
        &worker(W1),
        "task_claim",
        &json!({"task_id": "t1"}),
    )
    .unwrap_err();
    let AppError::Conflict(message) = err else {
        panic!("task_claim 在 closing 里必须 Conflict，实际 {err:?}");
    };
    assert!(message.contains("closing"), "{message}");
    assert!(message.contains("task_claim"), "{message}");

    // 读仍然可用（关队期间要看还剩谁）。
    for wire in ["team_status", "task_list", "team_list"] {
        assert!(
            call(&manager, &lead(), wire, &json!({})).is_ok(),
            "{wire} 在 closing 里必须可读"
        );
    }
    // 关闭本身必须可重试（否则一个关不干净的队永远关不了）。
    assert!(call(&manager, &lead(), "team_close", &json!({})).is_ok());
    // 重试是幂等的：状态没被重新推进，审计也不重复。
    let begins = manager
        .events(TEAM)
        .unwrap()
        .into_iter()
        .filter(|event| event.kind == manager::EVENT_CLOSE_BEGIN)
        .count();
    assert_eq!(begins, 1, "重复进入 closing 不得重复记审计");
}

/// `Closed` 载荷的**线上键名**（camelCase）与变体名逐字钉住。
///
/// 这条载荷会进模型上下文（`content[0].text`），键名错了不会有任何报错 ——
/// 队长只是读不到 `teamState` / `membersClosed`，于是它对「还剩谁」的判断永远是空的。
#[test]
fn the_closed_payload_uses_the_documented_wire_keys() {
    let manager = seeded();
    let reply = call(&manager, &lead(), "team_close", &json!({"member_id": W2})).unwrap();
    let json = serde_json::to_value(&reply).unwrap();
    let body = json
        .get("closed")
        .unwrap_or_else(|| panic!("变体名必须是 `closed`：{json}"));
    let mut keys: Vec<&str> = body
        .as_object()
        .unwrap_or_else(|| panic!("载荷必须是对象：{json}"))
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "memberId",
            "membersClosed",
            "membersFailed",
            "notes",
            "teamId",
            "teamState",
        ],
        "载荷键集变了就必须同步模型侧的读法"
    );
}

/// `team_list`：列出**这台机器上**的团队（跨队只读，worker 也能调）。
#[test]
fn team_list_lists_every_team_and_is_readable_by_a_worker() {
    let manager = seeded();
    let ToolReply::TeamList(list) = call(&manager, &worker(W1), "team_list", &json!({})).unwrap()
    else {
        panic!("team_list 必须返回 TeamList");
    };
    let ids: Vec<&str> = list
        .teams
        .iter()
        .map(|team| team.team_id.as_str())
        .collect();
    assert_eq!(ids, vec![TEAM, OTHER], "同毫秒建队时按 id 升序");
    assert!(!list.truncated);
    let team = &list.teams[0];
    assert_eq!(team.state, TeamState::Open);
    assert_eq!(team.member_count, 2, "成员数不含队长");
    assert_eq!(team.lead_agent_id, "claude-code");
}

/// 入参缺失 / 类型错时的错误必须点名参数与工具（可读性契约）。
#[test]
fn missing_arguments_name_the_parameter_and_the_tool() {
    let manager = seeded();
    let err = call(&manager, &lead(), "team_send", &json!({"to": W2})).unwrap_err();
    let AppError::InvalidInput(message) = err else {
        panic!("缺参必须是 InvalidInput，实际 {err:?}");
    };
    assert!(message.contains("message"), "{message}");
    assert!(message.contains("team_send"), "{message}");

    let err = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "depends_on": "t1", "assignee": W1}),
    )
    .unwrap_err();
    let AppError::InvalidInput(message) = err else {
        panic!("类型错必须是 InvalidInput，实际 {err:?}");
    };
    assert!(message.contains("depends_on"), "{message}");

    // 空白串与缺失同属「没给」，不得当成一个合法的状态值。
    let err = call(
        &manager,
        &lead(),
        "task_update",
        &json!({"task_id": "t1", "state": "  "}),
    )
    .unwrap_err();
    let AppError::InvalidInput(message) = err else {
        panic!("空白 state 必须是 InvalidInput，实际 {err:?}");
    };
    assert!(message.contains("state"), "{message}");
}

/// `workspace` 只接受 `shared` / `read_only`（`worktree` 属 P4，需要 git 建树）。
#[test]
fn task_create_workspace_accepts_only_the_implemented_variants() {
    let manager = seeded();
    let ToolReply::Task(shared) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "workspace": "shared", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    assert_eq!(shared.workspace, Workspace::Shared);

    let ToolReply::Task(ro) = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "workspace": "read_only", "assignee": W1}),
    )
    .unwrap() else {
        panic!("必须是 Task");
    };
    assert_eq!(ro.workspace, Workspace::ReadOnly);

    let err = call(
        &manager,
        &lead(),
        "task_create",
        &json!({"title": "t", "body": "b", "workspace": "worktree", "assignee": W1}),
    )
    .unwrap_err();
    let AppError::InvalidInput(message) = err else {
        panic!("worktree 必须是 InvalidInput，实际 {err:?}");
    };
    assert!(message.contains("worktree"), "{message}");
}

/// 可选参数的类型错**不得**被静默当成「没给」。
///
/// 保护的不变量：`workspace: 42` 若被当成 `None`，任务会惄无声息地落到
/// `Workspace::Shared`（共享工作区）而不是报错 —— 那是一个**看起来成功了**的写操作，
/// 成员随后会在一个错的 cwd 里干活 (`task_update` 的 `summary` 同理)。
#[test]
fn wrong_argument_types_are_rejected_instead_of_ignored() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    let cases = [
        (
            "task_create",
            json!({"title": "t", "body": "b", "workspace": 42, "assignee": W1}),
            "workspace",
        ),
        (
            "task_update",
            json!({"task_id": "t1", "state": "done", "summary": ["x"]}),
            "summary",
        ),
        ("team_close", json!({"member_id": 7}), "member_id"),
    ];
    for (wire, args, key) in cases {
        let err = call(&manager, &lead(), wire, &args).unwrap_err();
        let AppError::InvalidInput(message) = err else {
            panic!("{wire}/{key} 必须是 InvalidInput，实际 {err:?}");
        };
        assert!(message.contains(key), "{message}");
    }
}

// ── 团队配置（方案 C）：池子 / 上限 / 默认值 ─────────────────────────

/// 池外的 `agent_id` 被拒，且错误里**列出池子**并指向改配置的工具。
///
/// 保护的不变量（拒绝，不静默过滤）：面板上勾的池子必须真的生效；而只说「不行」不说
/// 「允许谁」，队长只能靠枚举 —— 它会把回合花在一串必然失败的调用上。
#[test]
fn a_spawn_outside_the_team_pool_is_refused_with_the_pool() {
    let manager = configured_team(&TeamConfig {
        allowed_agent_ids: vec!["pi".into()],
        ..TeamConfig::default()
    });
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &spawn_args("claude-code", "w9"),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    let message = err.to_string();
    assert!(
        message.contains("claude-code"),
        "必须点名被拒的 id：{message}"
    );
    assert!(message.contains("pi"), "必须列出池子：{message}");
    assert!(
        message.contains("team_options"),
        "必须指向「从哪读/改配置」：{message}"
    );
    // 拒绝路径上不得留下成员行（成员行 = 可查询状态的承诺）。
    assert!(manager.member("w9@tm_1").is_none(), "被拒的请求不得落库");
    assert!(manager.store().list_members(TEAM).unwrap().len() == 1);
}

/// 池内的 `agent_id` 照常通过（否则上面那条可能只是「碰巧全拒」）。
#[test]
fn a_spawn_inside_the_team_pool_succeeds() {
    let manager = configured_team(&TeamConfig {
        allowed_agent_ids: vec!["claude-code".into()],
        ..TeamConfig::default()
    });
    let spawned = spawn_ok(&manager, &lead(), &spawn_args("claude-code", "w9"));
    assert_eq!(spawned.member_id, "w9@tm_1");
}

/// 空池 = **不限制**：默认团队什么都能 spawn（入场不该强迫用户先勾选）。
#[test]
fn an_empty_pool_allows_every_launchable_cli() {
    let manager = configured_team(&TeamConfig::default());
    for (agent_id, name) in [("claude-code", "w1"), ("pi", "w2")] {
        let spawned = spawn_ok(&manager, &lead(), &spawn_args(agent_id, name));
        assert_eq!(
            manager.member(&spawned.member_id).unwrap().agent_id,
            agent_id
        );
    }
}

/// 第 `max_members + 1` 个成员被拒，错误里带上限与当前数量；**队长不计入**。
///
/// 队长在花名册里（`lead@tm_1`）但不在名额里：它是这个队的第一个主体，不是被 spawn
/// 出来的。把队长算进去的后果是「上限 = 1 的队连一个成员都加不了」。
#[test]
fn the_member_limit_is_enforced_and_the_lead_does_not_count() {
    let manager = configured_team(&TeamConfig {
        max_members: 1,
        ..TeamConfig::default()
    });
    spawn_ok(&manager, &lead(), &spawn_args("claude-code", "w1"));

    let err = call(&manager, &lead(), "team_spawn", &spawn_args("pi", "w2")).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    let message = err.to_string();
    assert!(message.contains("limit is 1"), "必须带上限：{message}");
    assert!(
        message.contains("already has 1 members"),
        "必须带当前数量（不含队长）：{message}"
    );

    // 被拒之后：花名册里只有 w1 + 队长，库里同样两行。
    assert!(manager.member("w2@tm_1").is_none());
    assert_eq!(manager.store().list_members(TEAM).unwrap().len(), 2);
    assert_eq!(manager.member_count(TEAM), 1, "队长不计入成员数");
}

/// 缺省值**来自团队列**（不是硬编码常量），且落库值是团队默认值。
///
/// 三列全部取非默认值：`model = Some(…)` / `workspace = ReadOnly` /
/// `approval_policy = Bypass`。把任何一处改回常量（`None` / `Shared` / `Queue`）
/// 这条都会红 —— 而那种偏差的后果是「用户在面板上配了默认值，它从未生效过」。
///
/// 断言的是**落库行**（`store.get_member`），不是 `spawn` 的返回值：返回值只带三个
/// 字段（红线 14 的输出侧），看它无法证明缺省值进了成员行。
#[test]
fn spawn_defaults_come_from_the_team_row() {
    let manager = configured_team(&TeamConfig {
        default_model: Some("team-default-model".into()),
        default_workspace: Workspace::ReadOnly,
        default_approval_policy: ApprovalPolicy::Bypass,
        ..TeamConfig::default()
    });
    // 只给必填的两项：`workspace` / `model` / `approval_policy` 全部省掉。
    let args = json!({"agent_id": "claude-code", "name": "w9"});
    let spawned = spawn_ok(&manager, &lead(), &args);

    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .expect("成员必须已落库");
    assert_eq!(stored.model.as_deref(), Some("team-default-model"));
    assert_eq!(stored.workspace, Workspace::ReadOnly);
    assert_eq!(stored.approval_policy, ApprovalPolicy::Bypass);
}

/// 入参**优先于**团队默认值（否则配置会覆盖队长的显式选择）。
#[test]
fn explicit_spawn_arguments_win_over_the_team_defaults() {
    let manager = configured_team(&TeamConfig {
        default_model: Some("team-default-model".into()),
        default_workspace: Workspace::ReadOnly,
        default_approval_policy: ApprovalPolicy::Bypass,
        ..TeamConfig::default()
    });
    let spawned = spawn_ok(
        &manager,
        &lead(),
        &json!({
            "agent_id": "claude-code",
            "name": "w9",
            "workspace": {"kind": "shared"},
            "model": "explicit-model",
            "approval_policy": "interactive",
        }),
    );
    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.model.as_deref(), Some("explicit-model"));
    assert_eq!(stored.workspace, Workspace::Shared);
    assert_eq!(stored.approval_policy, ApprovalPolicy::Interactive);
}

/// persona（v19）：团队缺省角色 → 成员行携带**快照**，且 persona 的审批/工作区
/// 预设插在「显式参数」与「团队缺省」之间（比团队泛用缺省更具体）。
#[test]
fn the_team_default_persona_becomes_a_snapshot_on_the_member_row() {
    let manager = configured_team(&TeamConfig {
        default_persona: Some("研究员".into()),
        default_approval_policy: ApprovalPolicy::Bypass,
        default_workspace: Workspace::ReadOnly,
        ..TeamConfig::default()
    });
    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "Research only; never edit production code.".into(),
            cli_preference: None,
            approval_policy: Some(ApprovalPolicy::Queue),
            default_workspace: Some(Workspace::Shared),
            created_at: 1,
        })
        .unwrap();

    let spawned = spawn_ok(
        &manager,
        &lead(),
        &json!({"agent_id": "claude-code", "name": "w9"}),
    );
    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .expect("成员必须已落库");
    let persona = stored.persona.expect("缺省角色必须落成快照");
    assert_eq!(persona.name, "研究员");
    assert_eq!(
        persona.preamble,
        "Research only; never edit production code."
    );
    // persona 的预设压过团队缺省：审批 Queue（不是 Bypass）、工作区 Shared（不是 ReadOnly）。
    assert_eq!(stored.approval_policy, ApprovalPolicy::Queue);
    assert_eq!(stored.workspace, Workspace::Shared);
}

/// 显式参数 > persona > 团队缺省：队长的显式选择压过角色预设。
#[test]
fn explicit_arguments_win_over_the_persona_overrides() {
    let manager = configured_team(&TeamConfig {
        default_persona: Some("研究员".into()),
        ..TeamConfig::default()
    });
    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "R".into(),
            cli_preference: None,
            approval_policy: Some(ApprovalPolicy::Queue),
            default_workspace: Some(Workspace::Shared),
            created_at: 1,
        })
        .unwrap();
    let spawned = spawn_ok(
        &manager,
        &lead(),
        &json!({
            "agent_id": "claude-code",
            "name": "w9",
            "approval_policy": "bypass",
            "workspace": {"kind": "read_only"},
        }),
    );
    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.approval_policy, ApprovalPolicy::Bypass);
    assert_eq!(stored.workspace, Workspace::ReadOnly);
    // persona 仍然落行：它决定「怎么干活」，与审批/工作区覆盖是两件事。
    assert_eq!(stored.persona.unwrap().name, "研究员");
}

/// 显式 persona 压过团队缺省（两个都给时用显式的）。
#[test]
fn an_explicit_persona_wins_over_the_team_default() {
    let manager = configured_team(&TeamConfig {
        default_persona: Some("研究员".into()),
        ..TeamConfig::default()
    });
    for (name, preamble) in [("研究员", "Research."), ("实现者", "Implement.")] {
        manager
            .save_role(RolePreset {
                name: name.into(),
                preamble: preamble.into(),
                cli_preference: None,
                approval_policy: None,
                default_workspace: None,
                created_at: 1,
            })
            .unwrap();
    }
    let spawned = spawn_ok(
        &manager,
        &lead(),
        &json!({"agent_id": "claude-code", "name": "w9", "persona": "实现者"}),
    );
    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.persona.unwrap().name, "实现者");
}

/// 成员位角色预设（v20）：spawn 不传 persona 时，该 agent 的 role_hint 自动生效 ——
/// 「预设」由用户决定，不由模型自觉（队长一字不提，后端照样注入人设）。
#[test]
fn the_pool_role_hint_applies_when_spawn_omits_persona() {
    let manager = configured_team(&TeamConfig {
        role_hints: vec![crate::agent::team::types::AgentRoleHint {
            agent_id: "pi".into(),
            persona: "研究员".into(),
        }],
        ..TeamConfig::default()
    });
    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "Research only.".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        })
        .unwrap();
    let spawned = spawn_ok(&manager, &lead(), &json!({"agent_id": "pi", "name": "w9"}));
    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.persona.unwrap().name, "研究员");
}

/// 显式参数仍然压过 role_hint（队长点名 > 面板预设）。
#[test]
fn an_explicit_persona_beats_the_role_hint() {
    let manager = configured_team(&TeamConfig {
        role_hints: vec![crate::agent::team::types::AgentRoleHint {
            agent_id: "pi".into(),
            persona: "研究员".into(),
        }],
        ..TeamConfig::default()
    });
    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "R".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        })
        .unwrap();
    manager
        .save_role(RolePreset {
            name: "实现者".into(),
            preamble: "I".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 2,
        })
        .unwrap();
    let spawned = spawn_ok(
        &manager,
        &lead(),
        &json!({"agent_id": "pi", "name": "w9", "persona": "实现者"}),
    );
    let stored = manager
        .store()
        .get_member(&spawned.member_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.persona.unwrap().name, "实现者");
}

/// 未知 persona ⇒ `NotFound` 并**列出可用名单**（与池子拒绝同一模式）。
#[test]
fn an_unknown_persona_is_refused_with_the_available_list() {
    let manager = configured_team(&TeamConfig::default());
    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "R".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        })
        .unwrap();
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &json!({"agent_id": "claude-code", "name": "w9", "persona": "不存在的"}),
    )
    .unwrap_err();
    match err {
        AppError::NotFound(message) => {
            assert!(message.contains("unknown persona"), "{message}");
            assert!(message.contains("不存在的"), "{message}");
            assert!(message.contains("研究员"), "必须列出可用名单：{message}");
        }
        other => panic!("必须是 NotFound，实际 {other:?}"),
    }
    // 被拒的 spawn 不得落库（成员行不存在）。
    assert!(manager.member("w9@tm_1").is_none());
}

/// 团队默认 model 也会进 argv：控制字符必须在这里被拒（不是等执行层 panic）。
#[test]
fn a_team_default_model_with_control_characters_is_refused() {
    let manager = configured_team(&TeamConfig {
        default_model: Some("so\nnet".into()),
        ..TeamConfig::default()
    });
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &json!({"agent_id": "claude-code", "name": "w9"}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(err.to_string().contains("control characters"), "{err}");
    assert!(manager.member("w9@tm_1").is_none());
}

/// `team_options`（MCP 出口）与别的出口**同一个函数**：载荷逐字等于
/// `options_for(team, member_count)`。
///
/// 判据的形态是「比对可见行为」而不是「读源码找函数名」：把这里改成自己拼一份清单
/// （哪怕只少一个成员），这条就会红。
#[test]
fn team_options_is_the_same_derivation_as_the_panel() {
    let manager = configured_team(&TeamConfig {
        allowed_agent_ids: vec!["pi".into(), "claude-code".into()],
        default_model: Some("team-default-model".into()),
        max_members: 2,
        ..TeamConfig::default()
    });
    spawn_ok(&manager, &lead(), &spawn_args("claude-code", "w1"));

    let reply = call(&manager, &lead(), "team_options", &json!({})).unwrap();
    let ToolReply::Options(options) = reply else {
        panic!("team_options 必须返回 Options，实际 {reply:?}");
    };

    let team = manager.team(TEAM).expect("团队行");
    assert_eq!(options, options_for(&team, manager.member_count(TEAM)));
    assert_eq!(options.defaults.max_members, 2);
    assert_eq!(options.defaults.member_count, 1);
    assert_eq!(options.defaults.remaining(), 1);
    assert_eq!(
        options.defaults.default_model.as_deref(),
        Some("team-default-model")
    );
    let ids: Vec<&str> = options
        .members
        .iter()
        .map(|row| row.agent_id.as_str())
        .collect();
    assert_eq!(ids, vec!["claude-code", "pi"]);

    // 成员（worker）也能读（只读面，授权矩阵里与 `team_status` 同列）。
    let as_worker = call(&manager, &worker(W1), "team_options", &json!({})).unwrap();
    assert_eq!(as_worker, ToolReply::Options(options));
}

/// 未知团队 → `NotFound`（队长凭证是签发时真实存在过的产物，走到这里说明团队行没了）。
#[test]
fn team_options_for_a_missing_team_is_not_found() {
    let manager = configured_team(&TeamConfig::default());
    let err = call(
        &manager,
        // 团队行不存在的队长凭证（内存镜像里没有 `tm_gone`）。
        &principal("ghost@tm_gone", MemberRole::Lead, "tm_gone"),
        "team_options",
        &json!({}),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}

// ── P2.4：`team_wait`（异步入口）──────────────────────────────

/// 已满足 → `ToolReply::Wait(Satisfied)`，且**载荷只有快照**。
///
/// 保护的不变量：`team_wait` 走 `call_async` 时与同步工具共用同一份翻译/授权/校验
/// （本用例的入参形状就是 schema 里 `on.members` 那一格），并且返回值是
/// `WaitOutcome` 而不是自由文本（红线 4）。
/// 红线 3 的机器判据：`call_async` 的非阻塞分支必须把同步工具**推进阻塞池**。
///
/// # 为什么是源码级断言而不是行为断言
///
/// 两种实现的**外部可观测行为完全相同** —— 差别只在于「哪条线程持锁写库」。
/// 没有可注入的探针就无法在运行时区分它们（有 Spy 也测不到"占没占 worker"）。
/// 所以这里退回源码判据：它至少能把「有人删掉 spawn_blocking」变成一条红测试。
///
/// 真正的端到端证明要靠压测（多 Agent 并发 + IPC 延迟），不在单测层。
#[test]
fn synchronous_tools_are_dispatched_on_the_blocking_pool() {
    let source = include_str!("core.rs");
    let start = source
        .find("pub async fn call_async")
        .expect("call_async 存在");
    // 字符安全切片：源码里有中文，按**字节**切片会撞 UTF-8 边界。
    let body: String = source[start..].chars().take(2_000).collect();
    assert!(
        body.contains(concat!("spawn", "_blocking")),
        "call_async 必须把同步工具推进阻塞池（红线 3）：rusqlite 是阻塞 API，\
         在 tokio worker 上持锁写库会拖垮同批的 IPC / LSP / 终端任务"
    );
    assert!(
        body.contains("ToolName::TeamWait"),
        "team_wait 必须留在异步侧：它的等待循环不碰 SQLite，阻塞它等于白占一个 worker"
    );
}

#[tokio::test]
async fn team_wait_returns_a_satisfied_snapshot() {
    let manager = seeded();
    manager
        .observe_signal(
            W1,
            crate::agent::team::types::MemberSignal::TurnCompleted,
            1_000,
        )
        .unwrap();

    let reply = call_async(
        &rt(),
        &manager,
        &lead(),
        Arc::new(view::NoSessions),
        "team_wait",
        &json!({"on": {"members": [W1]}, "until": "idle", "timeout_s": 5}),
    )
    .await
    .unwrap();

    let ToolReply::Wait(WaitOutcome::Satisfied { snapshot }) = reply else {
        panic!("必须是 Wait(Satisfied)，实际 {reply:?}");
    };
    assert_eq!(snapshot.team_id, TEAM);
    assert_eq!(snapshot.members.len(), 1);
    assert_eq!(snapshot.members[0].member_id, W1);
}

/// 超时**不是错误**：`call_async` 返回 `Ok(Wait(Timeout))`，方便队长读现状。
///
/// 保护的不变量：design §4.3「超时不报错」。若这里返回 `Err`，MCP 层会把它映成
/// `-32000`，模型只会重试同一个调用（而不是换策略）。
#[tokio::test]
async fn team_wait_times_out_without_an_error() {
    let manager = seeded();
    let reply = call_async(
        &rt(),
        &manager,
        &lead(),
        Arc::new(view::NoSessions),
        "team_wait",
        &json!({"on": {"members": [W1]}, "until": "declared", "timeout_s": 1}),
    )
    .await
    .unwrap();
    let ToolReply::Wait(WaitOutcome::Timeout { snapshot }) = reply else {
        panic!("必须是 Wait(Timeout)，实际 {reply:?}");
    };
    assert_eq!(snapshot.members[0].state, MemberState::Spawned);
}

/// worker 也能调 `team_wait`（design §3.2 两角色均放行）。
///
/// 保护的不变量：授权只看角色，而 `team_wait` 不是队长专属 —— 成员等同伴是合法的。
/// 同时这是 `call_async` **没有**另写一套授权逻辑的反证（若它复制了一份矩阵，
/// 这里就会漏掉 `TeamWait` 那一格）。
#[tokio::test]
async fn worker_may_call_team_wait() {
    let manager = seeded();
    manager
        .observe_signal(
            W2,
            crate::agent::team::types::MemberSignal::TurnCompleted,
            1_000,
        )
        .unwrap();
    let reply = call_async(
        &rt(),
        &manager,
        &worker(W1),
        Arc::new(view::NoSessions),
        "team_wait",
        &json!({"on": {"members": [W2]}, "until": "idle", "timeout_s": 5}),
    )
    .await
    .unwrap();
    assert!(
        matches!(reply, ToolReply::Wait(WaitOutcome::Satisfied { .. })),
        "{reply:?}"
    );
}

/// 同步入口拿到 `team_wait` 必须明确拒绝（不返回一个假的「已超时」）。
///
/// 保护的不变量：两入口并存时，「选错入口」的错误必须是响亮的。静默降级成
/// `Timeout{snapshot}` 会让队长把「实现走错分支」读成「队友还没做完」。
#[test]
fn sync_entry_point_refuses_team_wait() {
    let manager = seeded();
    let err = call(
        &manager,
        &lead(),
        "team_wait",
        &json!({"on": {"members": [W1]}}),
    )
    .unwrap_err();
    let AppError::Unsupported(message) = err else {
        panic!("同步入口必须是 Unsupported，实际 {err:?}");
    };
    assert!(message.contains("call_async"), "{message}");
}

/// `on` 的形状校验：缺 / 空 / 同时给 members+tasks / 类型错，都要点名参数。
///
/// 保护的不变量：空目标集若被放过，`satisfied` 会立刻（或永不）返回 ——
/// 两种都是「看起来成功但什么也没等」。同时给 members 与 tasks 则语义含混
/// （成员空闲 ≠ 它手上的任务 done），必须让调用方选一个。
#[tokio::test]
async fn team_wait_rejects_malformed_targets() {
    let manager = seeded();
    let cases = [
        json!({}),
        json!({"on": {}}),
        json!({"on": {"members": []}}),
        json!({"on": {"members": [W1], "tasks": ["t1"]}}),
        json!({"on": {"members": "w1@tm_1"}}),
        json!({"on": {"members": [""]}}),
        json!({"on": {"members": [7]}}),
    ];
    for args in cases {
        let err = call_async(
            &rt(),
            &manager,
            &lead(),
            Arc::new(view::NoSessions),
            "team_wait",
            &args,
        )
        .await
        .unwrap_err();
        let AppError::InvalidInput(message) = err else {
            panic!("{args} 必须是 InvalidInput，实际 {err:?}");
        };
        assert!(message.contains("on"), "{args}: {message}");
    }
}

/// 未知 `until` → `InvalidInput` 并列出三个合法值（模型据此自我纠正）。
#[tokio::test]
async fn team_wait_rejects_unknown_until() {
    let manager = seeded();
    let err = call_async(
        &rt(),
        &manager,
        &lead(),
        Arc::new(view::NoSessions),
        "team_wait",
        &json!({"on": {"members": [W1]}, "until": "finished"}),
    )
    .await
    .unwrap_err();
    let AppError::InvalidInput(message) = err else {
        panic!("必须是 InvalidInput，实际 {err:?}");
    };
    for wire in ["declared", "idle", "any"] {
        assert!(message.contains(wire), "{message}");
    }
}

/// `timeout_s`：缺省 1800、**超过上限截到 1800（不报错）**、非法值拒绝。
///
/// 保护的不变量：「队长多给不该失败」与「写错的 0 不能被静默当成默认值」是两条方向
/// 相反的规则，用**同一个**解析函数的表格钉住，避免它们被分散到两处各改一半。
#[test]
fn timeout_defaults_clamps_and_rejects() {
    let parse = |args: serde_json::Value| wait_timeout("team_wait", &args);
    assert_eq!(
        parse(json!({})).unwrap(),
        std::time::Duration::from_secs(1800)
    );
    assert_eq!(
        parse(json!({"timeout_s": 60})).unwrap(),
        std::time::Duration::from_secs(60)
    );
    assert_eq!(
        parse(json!({"timeout_s": 99_999})).unwrap(),
        std::time::Duration::from_secs(1800),
        "超过上限必须截断而不是报错"
    );
    for bad in [
        json!({"timeout_s": 0}),
        json!({"timeout_s": -5}),
        json!({"timeout_s": "60"}),
    ] {
        let err = parse(bad.clone()).unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{bad}: {err:?}");
    }
}

/// 目标必须**属于本队**：外队成员 / 不存在一律 `NotFound`（不泄漏别队花名册）。
#[tokio::test]
async fn team_wait_on_a_foreign_or_unknown_target_is_not_found() {
    let manager = seeded();
    for args in [
        json!({"on": {"members": [OUTSIDER]}}),
        json!({"on": {"members": ["nobody@tm_1"]}}),
        json!({"on": {"tasks": ["t404"]}}),
    ] {
        let err = call_async(
            &rt(),
            &manager,
            &lead(),
            Arc::new(view::NoSessions),
            "team_wait",
            &args,
        )
        .await
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{args}: {err:?}");
    }
}

/// 等任务：`tasks` 目标在 done 后满足，且载荷只有任务行。
#[tokio::test]
async fn team_wait_on_tasks_reports_the_task_rows() {
    let manager = seeded();
    manager.create_task(task("t1", TEAM)).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some("ok"),
            None,
            1_100,
        )
        .unwrap();

    let reply = call_async(
        &rt(),
        &manager,
        &lead(),
        Arc::new(view::NoSessions),
        "team_wait",
        &json!({"on": {"tasks": ["t1"]}, "until": "declared", "timeout_s": 1}),
    )
    .await
    .unwrap();
    let ToolReply::Wait(WaitOutcome::Satisfied { snapshot }) = reply else {
        panic!("必须是 Wait(Satisfied)，实际 {reply:?}");
    };
    assert!(snapshot.members.is_empty());
    assert_eq!(snapshot.tasks.len(), 1);
    assert_eq!(snapshot.tasks[0].state, TeamTaskState::Done);
    assert_eq!(snapshot.tasks[0].owner.as_deref(), Some(W1));
}

/// `team_close` 对已 `Dead` 的成员必须 `Conflict`（重复关闭是无意义写操作）。
#[test]
fn team_close_rejects_an_already_dead_member() {
    let manager = seeded();
    manager
        .observe_signal(W2, crate::agent::team::types::MemberSignal::Exited, 1_000)
        .unwrap();
    let err = call(&manager, &lead(), "team_close", &json!({"member_id": W2})).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
}

// ───────────────────────────────────────────────────────────────
// P2.5a：`team_spawn` 的决策部分（准入 + 落库；起进程在 2.5b）
// ───────────────────────────────────────────────────────────────

/// `MemberCreated` 的字段摊平成测试结构，让每条断言都能点名自己保护哪条不变量。
#[derive(Debug)]
struct Spawned {
    member_id: String,
    tier: AdmissionTier,
    unverified: Vec<String>,
}

/// `team_spawn` 的最小合法入参。
fn spawn_args(agent_id: &str, name: &str) -> serde_json::Value {
    json!({"agent_id": agent_id, "name": name, "workspace": {"kind": "shared"}})
}

/// 队长 spawn 成功，并把 `MemberCreated` 摊平。
///
/// **前置**：人数护栏要求「板上已有未终结任务指派给这个成员」（`team_spawn` 只为
/// 被指派到的人起进程）。这里按 `name` 先写一张带 `assignee` 的任务 —— 模拟队长
/// 的真实顺序（先写计划再起人）。护栏本身的拒绝路径用 `call` 直测，不走本夹具。
fn spawn_ok(manager: &TeamManager, principal: &TeamPrincipal, args: &serde_json::Value) -> Spawned {
    let name = args["name"].as_str().expect("fixture name").trim();
    call(
        manager,
        principal,
        "task_create",
        &json!({
            "title": format!("work for {name}"),
            "body": "fixture task",
            "assignee": format!("{name}@{}", principal.team_id),
        }),
    )
    .expect("fixture: 先写带指派的任务");
    match call(manager, principal, "team_spawn", args) {
        Ok(ToolReply::MemberCreated {
            member_id,
            tier,
            unverified,
        }) => Spawned {
            member_id,
            tier,
            unverified,
        },
        other => panic!("team_spawn 必须返回 MemberCreated，实际 {other:?}"),
    }
}

/// Lead spawn 一个 A 档成员：成员落库、状态 `Spawned`、库里只有 hash。
///
/// 保护的不变量（design §5.1 的两相位）：`team_spawn` 只**决定**（准入 + 落库），
/// **不**起进程 —— 所以返回的是 `MemberCreated`（成员已落库、待执行层起进程），
/// 成员此刻是 `Spawned` 而不是 `Running`。若这里直接写 `Running`，2.5b 的 PTY 失败
/// 就会留下一个“看起来在跑”但没有进程的成员。
#[test]
fn lead_spawns_a_worker_and_the_member_lands_like_a_decision() {
    let manager = seeded();
    let mut args = spawn_args("claude-code", " w9 ");
    args["model"] = json!("opus");
    let spawned = spawn_ok(&manager, &lead(), &args);

    // id 形如 `{name}@{team}` —— 名字首尾空白被 trim。
    assert_eq!(spawned.member_id, "w9@tm_1");

    let member = manager
        .member("w9@tm_1")
        .expect("成员必须落库（内存 + store）");
    assert_eq!(member.team_id, TEAM);
    assert_eq!(member.name, "w9");
    // 本步只允许 spawn worker：队长是已有会话，不是 spawn 出来的。
    assert_eq!(member.role, MemberRole::Worker);
    assert_eq!(member.agent_id, "claude-code");
    assert_eq!(member.model.as_deref(), Some("opus"));
    assert_eq!(member.state, MemberState::Spawned);
    assert_eq!(member.tier, AdmissionTier::A);
    assert_eq!(member.channel, WorkerChannel::CLI_MEMBER);
    assert_eq!(member.result_channel, ResultChannel::Mcp);
    assert_eq!(member.mcp_injection, McpInjection::Argv);
    // 默认审批策略是 Queue（design §6.1：不冒泡进队长对话）。
    assert_eq!(member.approval_policy, ApprovalPolicy::Queue);
    assert_eq!(member.last_seq, 0);
    // 未封存（进程状态不在成员行上：v22 起由 `live_sessions` 回答）。
    assert_eq!(member.sealed_at, None);
    assert_eq!(member.workspace, Workspace::Shared);
    // 凭证尚未签发：空 hash ⇒ 不可认证。明文由执行层取一次，不经过模型上下文。
    assert!(
        member.token_hash.is_empty(),
        "spawn 不得顺带签发凭证（否则明文会进 tools/call 的返回，进而进会话历史）"
    );

    // 回复只带「队长能行动的信息」：没有 env、没有凭证、没有执行参数。
    // `unverified` 是准入表那一列的**原样搬运**（不是空列表）：本行的诚实面现在
    // 包含「preamble argv 只验到参数解析」，它会原封不动地交给队长。
    assert_eq!(spawned.tier, AdmissionTier::A);
    let expected: Vec<String> = admission_for("claude-code")
        .expect("admitted")
        .unverified
        .iter()
        .map(|note| (*note).to_owned())
        .collect();
    assert_eq!(spawned.unverified, expected, "{spawned:?}");
    assert!(
        !spawned.unverified.is_empty(),
        "本行有一条未验证事实（preamble 只验了参数解析），必须回给队长"
    );
}

/// **执行层的输入全部可从成员行重新推导**（所以它们不必随工具返回走）。
///
/// 保护的不变量：`ToolReply::MemberCreated` 只带 `member_id` / `tier` / `unverified`，
/// 而 2.5b 装配 PTY 需要的一切（env、MCP 注入方式、传输、旁路参数）都必须能从
/// **已落库的那一行** 算回来。本用例把四个推导入口各走一遍：
///
/// | 执行层需要 | 推导式 |
/// | --- | --- |
/// | env | `identity::member_env(team_id, member_id)` |
/// | 注入方式 / 传输 | `admission_for(member.agent_id)` |
/// | 旁路参数 | 上一行 + `member.approval_policy` |
///
/// 反证形式：只要哪天有人把某个字段从 `TeamMember` 上删了（或成需求时忘了落库），
/// 这里就红 —— 而不是等到 2.5b 在运行时发现“推不出来”。
#[test]
fn member_row_carries_everything_the_executor_needs() {
    let manager = seeded();
    let mut args = spawn_args("claude-code", "w9");
    args["approval_policy"] = json!("bypass");
    let spawned = spawn_ok(&manager, &lead(), &args);
    let member = manager.member(&spawned.member_id).expect("member");

    // ① env：只由两个 id 决定（不依赖任何请求态）。
    let env = identity::member_env(
        &member.team_id,
        &member.id,
        &crate::common::paths::team_share_dir_under(&std::env::temp_dir(), &member.team_id),
    );
    let keys: Vec<&str> = env.iter().map(|(key, _)| key.as_str()).collect();
    assert!(keys.contains(&identity::TEAM_ID_ENV), "{env:?}");
    assert!(keys.contains(&identity::TEAM_MEMBER_ID_ENV), "{env:?}");

    // ② + ③ 注入方式 / 传输 / 旁路参数：全部从准入表 + 成员行算出。
    let admission = admission_for(&member.agent_id).expect("member.agent_id 必须在准入表里");
    assert_eq!(member.mcp_injection, admission.mcp_injection);
    // 入站通道不是表的事实（一律 PTY）；表只提供注入方式 / 传输 / 旁路参数。
    assert_eq!(member.channel, WorkerChannel::CLI_MEMBER);
    assert_eq!(admission.result_channel(), member.result_channel);
    assert_eq!(spawned.tier, tier_of(admission));
    assert_eq!(
        admission.bypass_args(member.approval_policy),
        vec!["--dangerously-skip-permissions".to_owned()],
        "Bypass 策略 + claude-code 那一行 = 它自己的旁路开关"
    );
}

/// 执行层签发的**明文 token** 与库里那份 hash 必须对得上（否则成员是个哑巴）。
///
/// 保护的不变量：design §3.1「落库只存 sha256，明文只下发一次」；且**下发点在执行层**
/// 而不是工具返回（工具返回会进模型上下文）。如果签发时把明文当成 hash 存了、或者
/// 两者用的是不同摘要，这里会失败；而不是等到成员首次调用工具才得到 401。
#[test]
fn the_issued_token_resolves_through_the_stored_hash() {
    let manager = seeded();
    let spawned = spawn_ok(&manager, &lead(), &spawn_args("claude-code", "w9"));

    // 执行层取凭证：明文**只在这一行出现**，随即被用掉。
    let token = manager
        .issue_token(&spawned.member_id, 1_500)
        .expect("issue");

    let member = manager
        .store()
        .list_members(TEAM)
        .expect("读库")
        .into_iter()
        .find(|row| row.id == spawned.member_id)
        .expect("落库的成员行");
    // 主体表由**库里的 hash** 作 key（与 2.5b 的 `principals` 同形状）。
    // env 的值也从两个 id 推导（`member_env` 是唯一实现处，不靠回复传），
    let env: std::collections::HashMap<String, String> = identity::member_env(
        &member.team_id,
        &member.id,
        &crate::common::paths::team_share_dir_under(&std::env::temp_dir(), &member.team_id),
    )
    .into_iter()
    .collect();
    let expected = TeamPrincipal {
        team_id: env
            .get(identity::TEAM_ID_ENV)
            .expect("env 里必须有 team id")
            .clone(),
        member_id: env
            .get(identity::TEAM_MEMBER_ID_ENV)
            .expect("env 里必须有 member id")
            .clone(),
        role: MemberRole::Worker,
        channel: member.channel,
        tier: member.tier,
    };
    let principals = std::collections::HashMap::from([(member.token_hash, expected.clone())]);

    assert_eq!(
        identity::resolve_principal(&principals, &token),
        Some(&expected),
        "签发的明文 token 必须能命中库里的 hash"
    );
    assert!(identity::resolve_principal(&principals, "wrong").is_none());
}

/// 授权格：worker 调 `team_spawn` → `Conflict`（design §3.2）。
///
/// 保护的不变量：**成员不能建成员** —— 否则任意成员都能无限扇出，绕过队长的
/// 工作量控制；这条判定在 `authorize`（纯函数），所以拒绝时一个成员都不会落库。
#[test]
fn worker_cannot_spawn_members() {
    let manager = seeded();
    let err = call(
        &manager,
        &worker(W1),
        "team_spawn",
        &spawn_args("claude-code", "w9"),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    // 拒绝必须发生在落库之前（授权先行）。
    assert!(manager.member("w9@tm_1").is_none());
}

/// 未知 agent / `dsh` → `NotFound`，且 message 含准入表的已知 id 清单。
///
/// 保护的不变量：错误是写给队长模型的提示。`dsh` 特别重要（它 hook 能上报，
/// 很容易被当成可用成员），所以它的拒绝理由必须点名「没有 `AgentConfig`」。
#[test]
fn unknown_agent_is_not_found_and_the_refusal_lists_spawnable_ids() {
    let manager = seeded();
    for (agent_id, expected) in [
        ("no-such-agent", "spawnable agent ids"),
        ("dsh", "no `AgentConfig`"),
    ] {
        let err = call(&manager, &lead(), "team_spawn", &spawn_args(agent_id, "w9")).unwrap_err();
        let AppError::NotFound(message) = err else {
            panic!("{agent_id} 必须是 NotFound，实际 {err:?}");
        };
        assert!(message.contains(expected), "{agent_id}: {message}");
        for admission in crate::agent::team::admission::ADMISSIONS {
            assert!(
                message.contains(admission.agent_id),
                "{agent_id} 的拒绝信息漏了 {}：{message}",
                admission.agent_id
            );
        }
        assert!(manager.member("w9@tm_1").is_none(), "拒绝时不得落库");
    }
}

/// 成员名在**入口**就 sanitize：`@` / 控制字符 / 超长全部 `InvalidInput`。
///
/// 三条判据各挡一个具体坏结果（见 [`member_name`] 的表）：
///
/// - `@`：`{name}@{team}` 解析错位 = 身份可伪造（`evil@w1@tm_1` 与 `evil` 前缀混淆）；
/// - `\0`：2.5b 的 `Command::env` 会 **panic**（OS 层 env 不允许 NUL）；
/// - `\n`：日志行与 sentinel 行被劈成两行；
/// - 超长：花名册与每次 `tools/call` 的载荷被一个随手写的长串撑大。
///
/// 全部拒绝而非清洗：id 是标识符，静默改写会让队长拿到的 id 与它请求的名字不一致，
/// 而它下一步还要用这个 id 派活。
#[test]
fn member_name_is_sanitised_at_the_boundary() {
    let manager = seeded();
    let roster_before = manager
        .store()
        .list_members(TEAM)
        .expect("seeded roster")
        .len();
    let too_long = "w".repeat(65);
    for (name, expected) in [
        ("evil@w1", "@"),
        ("w\u{0}1", "control characters"),
        ("w\n1", "control characters"),
        (too_long.as_str(), "the limit is 64"),
    ] {
        let err = call(
            &manager,
            &lead(),
            "team_spawn",
            &spawn_args("claude-code", name),
        )
        .unwrap_err();
        let AppError::InvalidInput(message) = err else {
            panic!("{name:?} 必须是 InvalidInput，实际 {err:?}");
        };
        assert!(message.contains(expected), "{name:?}: {message}");
    }
    // 一条都没落库（拒绝发生在 `add_member` 之前）。
    assert_eq!(
        manager.store().list_members(TEAM).expect("roster").len(),
        roster_before
    );

    // 正例对照：恰好到上限的名字可以建（否则上面的拒绝可能是「永远拒」）。
    let at_limit = "w".repeat(64);
    let spawned = spawn_ok(&manager, &lead(), &spawn_args("claude-code", &at_limit));
    assert_eq!(spawned.member_id, format!("{at_limit}@{TEAM}"));
}

/// `model` / `workspace.path` 与 `name` 共用**同一条**控制字符判据。
///
/// 保护的不变量：三个字段最终都会离开 JSON 世界（env / argv / 文件系统），
/// 而 `\0` 在那三处都不可表示 —— 2.5b 会在 `Command::env` / `Command::arg` 上 panic。
/// 一处漏判 = 一个只在 spawn 时爆的远距离故障，所以判据只有一个实现（`reject_control_chars`）。
#[test]
fn control_characters_are_rejected_on_every_injected_field() {
    let manager = seeded();
    let mut args = spawn_args("claude-code", "w9");
    args["model"] = json!("opus\n--dangerously-skip-permissions");
    let err = call(&manager, &lead(), "team_spawn", &args).unwrap_err();
    assert!(
        matches!(&err, AppError::InvalidInput(m) if m.contains("control characters")),
        "{err:?}"
    );

    // 第二形态：路径里的 NUL（绝对路径由 manifest 目录拼出 —— 红线 13；NUL 由 `format!`
    // 追加，所以这里**没有**手写平台绝对路径字面量）。
    let nul_path = format!("{}/w9\u{0}", env!("CARGO_MANIFEST_DIR"));
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &json!({
            "agent_id": "claude-code",
            "name": "w9",
            "workspace": {"kind": "worktree", "path": nul_path}
        }),
    )
    .unwrap_err();
    assert!(
        matches!(&err, AppError::InvalidInput(m) if m.contains("control characters")),
        "{err:?}"
    );
    assert!(manager.member("w9@tm_1").is_none(), "拒绝时不得落库");
}

/// 重名 → `Conflict`（`manager.add_member` 的既有判定，本层只负责让它报）。
///
/// 保护的不变量：成员 id 唯一性由**一个**地方裁决；dispatch 另写一份预检会让
/// 「内存已插入但落库失败」这类半截状态重新变成可能。
#[test]
fn a_duplicate_member_name_is_a_conflict() {
    let manager = seeded();
    let err = call(
        &manager,
        &lead(),
        "team_spawn",
        &spawn_args("claude-code", "w1"),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    // 原成员未被覆盖（token_hash 仍是夹具里的值）。
    assert_eq!(manager.member(W1).unwrap().token_hash, "deadbeef");
}

/// `workspace.kind = "worktree"` 的 path 规则：**必填且必须绝对**。
///
/// 保护的不变量：
/// - 缺 path 时**不能**静默降级成 `Shared` —— 那是「以为在做隔离的活，实际和别的
///   成员共用同一个 cwd」，而共享 cwd 下的 hook 归因只能靠 env（design §5.4）；
/// - 相对路径也不能收：本层不触盘，而 2.5b 的 `git worktree` / PTY 会按**进程 cwd**
///   解析它 —— 那是一条已定的错误，只是失败点被推到很远的地方。
#[test]
fn worktree_workspace_requires_an_absolute_path() {
    let manager = seeded();
    for (workspace, expected) in [
        (json!({"kind": "worktree"}), "workspace.path"),
        (
            json!({"kind": "worktree", "path": "wt/w9"}),
            "must be absolute",
        ),
        (json!({"kind": "pathless"}), "workspace.kind"),
    ] {
        let err = call(
            &manager,
            &lead(),
            "team_spawn",
            &json!({"agent_id": "claude-code", "name": "w9", "workspace": workspace}),
        )
        .unwrap_err();
        let AppError::InvalidInput(message) = err else {
            panic!("{workspace} 必须是 InvalidInput，实际 {err:?}");
        };
        assert!(message.contains(expected), "{workspace}: {message}");
    }
    // 拒绝时不得落库（防止半截成员）。
    assert!(manager.member("w9@tm_1").is_none());

    // 正例对照：给了**绝对** path 就能建（否则上面的拒绝可能是「永远拒」）。
    // 起点由 manifest 目录推导（红线 13：不手写 POSIX 绝对路径）。
    let worktree = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wt/w9");
    let spawn = spawn_ok(
        &manager,
        &lead(),
        &json!({
            "agent_id": "claude-code",
            "name": "w9",
            "workspace": {"kind": "worktree", "path": worktree}
        }),
    );
    assert_eq!(
        manager.member(&spawn.member_id).unwrap().workspace,
        Workspace::Worktree { path: worktree }
    );
}

/// B 档 agent（`omp`，无 MCP 表面）：没有工具面 ⇒ **建不出成员**；`result = Sentinel`。
///
/// 保护的不变量（红线 14 声明即实现）：向一个没有 MCP 面的 CLI 声明「它有工具面」
/// 会让它连 `task_claim` 都调不了（花名册里一个永远不动的名字）；而 `result_channel`
/// 必须说真话 —— 它的结果只能从 sentinel 行里捞。
///
/// 注意 `channel` 不在这条判据里：CLI 成员的入站通道一律 `Pty`（`WorkerChannel::CLI_MEMBER`），
/// 「能不能用工具」由 `has_mcp()` 表达。
#[test]
fn tier_b_agent_is_refused_before_a_member_row_exists() {
    let manager = seeded();
    // 档位与通道仍是**表的事实**（B 档：能报不能收）—— 测试直接从准入表读，
    // 因为 `team_spawn` 已经不再允许建出这样一个成员（C5）。
    let admission = admission_for("omp").expect("omp 在准入表里");
    assert!(!admission.has_mcp(), "无工具面 ⇒ 收不到任务");
    assert_eq!(admission.result_channel(), ResultChannel::Sentinel);
    assert_eq!(admission.mcp_injection, McpInjection::None);
    assert_eq!(admission.transport, None, "没有已实现的 MCP 通道");
    assert!(!admission.unverified.is_empty(), "能力缺口必须诚实列出");

    // 早拒，且理由可读（AC7b）：`team_spawn` 说清楚为什么现在不能建它。
    let err = spawn(&manager, &lead(), &spawn_args("omp", "w9"))
        .expect_err("无 MCP 面的 CLI 必须被早期拒绝");
    assert!(matches!(err, AppError::Unsupported(_)), "{err:?}");
    assert!(err.to_string().contains("no MCP surface"), "{err}");
    // 关键：拒绝路径上**没有**留下成员行（否则花名册里会多一个永远不动的名字）。
    assert!(manager.member("w9@tm_1").is_none());
}

/// C 档 agent（`grok`，无 hook **但**有 MCP 工具面）：`result = Sentinel`。
///
/// **这条专门防「按档位一刀切」**：把 C 档一律映射成 `channel=None` 会白白丢掉
/// grok 可用的 MCP 面（research/admission-matrix.md §3.4 的反例：能收不能报）。
/// 两个通道是**两个维度**，不是档位的两个别名。
#[test]
fn tier_c_agent_with_mcp_is_still_refused_until_its_injection_lands() {
    let manager = seeded();
    // **档位与注入方式是两列，不能互相推**：grok 是 C 档（无 hook）但**有** MCP 面 ——
    // 把 C 档一律映射成 `channel=None` 会白白丢掉它能收消息的那一面。
    let admission = admission_for("grok").expect("grok 在准入表里");
    assert_eq!(tier_of(admission), AdmissionTier::C);
    assert!(admission.has_mcp(), "有 MCP 面（能用工具）");
    assert_eq!(
        admission.result_channel(),
        ResultChannel::Sentinel,
        "但它报不上来（无 hook）"
    );
    assert_eq!(admission.mcp_injection, McpInjection::Subcommand);
    assert_eq!(
        admission.transport,
        Some(crate::agent::team::admission::McpTransport::Http)
    );

    // 但 v1 **建不出来**：注入方式是子命令（`grok mcp add`），执行层只会启动参数注入。
    // 建出来再失败更糟 —— 成员起得来、tool 面静默不可见（红线 14）。
    let err = spawn(&manager, &lead(), &spawn_args("grok", "w9"))
        .expect_err("注入档未实现的 CLI 必须被早期拒绝");
    assert!(matches!(err, AppError::Unsupported(_)), "{err:?}");
    assert!(err.to_string().contains("Subcommand"), "{err}");
    assert!(manager.member("w9@tm_1").is_none());
}

/// `approval_policy = "bypass"` → 启动参数等于**该 agent 表里**那一行。
///
/// 保护的不变量（红线 15）：旁路开关是 per-CLI 数据。断言的是「取值来自准入表」
/// 而不是某个字面量分支 —— 换成 `codebuddy` 必须拿到它自己的两段参数。
///
/// 同时钉住「执行层不需要额外通道」：两个输入（准入表行 + 成员行的
/// `approval_policy`）都已在库/表里，所以返回里没有任何 veto 参数无关字段。
#[test]
fn bypass_policy_forwards_the_pinned_cli_args() {
    let manager = seeded();
    for (agent_id, expected) in [
        ("claude-code", vec!["--dangerously-skip-permissions"]),
        ("codebuddy", vec!["-y", "--dangerously-skip-permissions"]),
    ] {
        // 每行一个不同的成员名（成员 id 是 `{name}@{team}`，重名会 `Conflict`）。
        let mut args = spawn_args(agent_id, &format!("w-{agent_id}"));
        args["approval_policy"] = json!("bypass");
        let spawned = spawn_ok(&manager, &lead(), &args);

        let member = manager.member(&spawned.member_id).unwrap();
        assert_eq!(member.approval_policy, ApprovalPolicy::Bypass);
        let expected: Vec<String> = expected.iter().map(|arg| (*arg).to_owned()).collect();
        let admission = admission_for(&member.agent_id).expect("admitted");
        assert_eq!(
            admission.bypass_args(member.approval_policy),
            expected,
            "{agent_id} 的旁路参数"
        );
    }
    // 默认（不给 approval_policy）= Queue ⇒ 一个参数都不追加。
    let spawned = spawn_ok(&manager, &lead(), &spawn_args("claude-code", "w8"));
    let member = manager.member(&spawned.member_id).unwrap();
    assert_eq!(member.approval_policy, ApprovalPolicy::Queue);
    assert!(
        admission_for("claude-code")
            .unwrap()
            .bypass_args(member.approval_policy)
            .is_empty(),
        "非 Bypass 策略不得追加任何参数"
    );
}

/// `approval_policy` 闭集：未知值 / 非字符串 → `InvalidInput`（不静默降级）。
///
/// 保护的不变量：把 `"bypass "` 静默当成默认 Queue 的后果是「队长以为已经旁路，
/// 成员却卡在审批上」—— 失败点离家很远。
#[test]
fn unknown_approval_policy_is_rejected() {
    let manager = seeded();
    for policy in [json!("yolo"), json!(3)] {
        let mut args = spawn_args("claude-code", "w9");
        args["approval_policy"] = policy.clone();
        let err = call(&manager, &lead(), "team_spawn", &args).unwrap_err();
        assert!(
            matches!(err, AppError::InvalidInput(_)),
            "{policy}: {err:?}"
        );
    }
    assert!(manager.member("w9@tm_1").is_none());
}
