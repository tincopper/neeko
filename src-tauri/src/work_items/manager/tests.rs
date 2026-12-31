use super::support::next_auto_stage;
use super::{StageEvent, WorkItemManager};
use crate::common::error::AppError;
use crate::common::utils::time::now_millis;
use crate::work_items::store::WorkItemStore;
use crate::work_items::types::{
    CreateWorkItem, NewRun, Priority, RunMode, RunRef, RunRefKind, RunState, StageDriver,
    StagePlan, UpdateWorkItem, DEFAULT_STAGES,
};

const T0: i64 = 1_700_000_000_000;

fn manager() -> WorkItemManager {
    WorkItemManager::with_store(WorkItemStore::open_in_memory().unwrap())
}

fn create_input(title: &str) -> CreateWorkItem {
    CreateWorkItem {
        project_id: "p1".to_owned(),
        title: title.to_owned(),
        body: None,
        stage: None,
        priority: None,
        labels: None,
        assignee: None,
    }
}

fn update_input(id: &str) -> UpdateWorkItem {
    UpdateWorkItem {
        id: id.to_owned(),
        title: None,
        body: None,
        priority: None,
        labels: None,
        assignee: None,
    }
}

fn new_run(work_item_id: &str) -> NewRun {
    NewRun {
        work_item_id: work_item_id.to_owned(),
        mode: RunMode::Single,
        run_ref: RunRef {
            kind: RunRefKind::Session,
            id: "sess-1".to_owned(),
            sub: None,
        },
        state: RunState::Running,
        label: "空闲".to_owned(),
    }
}

/// 缺省的 stage 是轨首项，`created_at` 与 `updated_at` 同时刻，未设的可空字段是 `None`。
#[test]
fn create_defaults_to_the_first_stage() {
    let manager = manager();
    let item = manager.create_at(create_input("修个 bug"), T0).unwrap();

    assert!(
        item.id.starts_with("wi_"),
        "id 形如 wi_<uuid>，实际：{}",
        item.id
    );
    assert_eq!(item.stage, DEFAULT_STAGES[0]);
    assert_eq!(item.title, "修个 bug");
    assert_eq!(item.body, "", "缺省正文是空串而不是 NULL");
    assert_eq!(item.priority, None);
    assert!(item.labels.is_empty());
    assert_eq!(item.assignee, None);
    assert_eq!((item.created_at, item.updated_at), (T0, T0));
    assert_eq!(manager.get(&item.id).unwrap(), item, "写进去的要读得回来");
}

/// 空标题被拒（前后空白不算标题）。
#[test]
fn create_rejects_a_blank_title() {
    let manager = manager();
    let err = manager
        .create_at(create_input("   \t "), T0)
        .expect_err("空标题必须失败");
    assert!(
        matches!(err, AppError::InvalidInput(ref message) if message.contains("title")),
        "实际：{err:?}"
    );
}

/// 空 project_id 被拒：工作项是项目级事实，没有「不属于任何项目」的合法形态。
#[test]
fn create_rejects_an_empty_project_id() {
    let manager = manager();
    let mut input = create_input("T");
    input.project_id = "  ".to_owned();
    let err = manager
        .create_at(input, T0)
        .expect_err("空项目 id 必须失败");
    assert!(
        matches!(err, AppError::InvalidInput(ref message) if message.contains("project_id")),
        "实际：{err:?}"
    );
}

/// 未知 stage 被拒，且消息里带可选值（前端不必再拉一次阶段轨）。
#[test]
fn create_rejects_an_unknown_stage_listing_the_allowed_ones() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Doing".to_owned());
    let err = manager
        .create_at(input, T0)
        .expect_err("未知 stage 必须失败");
    let message = format!("{err:?}");
    assert!(message.contains("Doing"), "实际：{message}");
    for stage in DEFAULT_STAGES {
        assert!(message.contains(stage), "缺少可选值 {stage}：{message}");
    }
}

/// 标题 trim、标签去空白去重、优先级解析、空白负责人 → 未分配。
#[test]
fn create_normalises_its_inputs() {
    let manager = manager();
    let mut input = create_input("  带空白的标题  ");
    input.stage = Some(" Ready ".to_owned());
    input.priority = Some(" p1 ".to_owned());
    input.labels = Some(vec![
        " bug ".to_owned(),
        "bug".to_owned(),
        String::new(),
        "   ".to_owned(),
        "ui".to_owned(),
    ]);
    input.assignee = Some("   ".to_owned());

    let item = manager.create_at(input, T0).unwrap();
    assert_eq!(item.title, "带空白的标题");
    assert_eq!(item.stage, "Ready");
    assert_eq!(item.priority, Some(Priority::P1));
    assert_eq!(item.labels, vec!["bug".to_owned(), "ui".to_owned()]);
    assert_eq!(item.assignee, None, "空白负责人等于未分配");
}

/// 未知优先级文本被拒（不接受 `P0` 这种大小写变体：落库口径是小写）。
#[test]
fn create_rejects_an_unknown_priority() {
    let manager = manager();
    let mut input = create_input("T");
    input.priority = Some("P0".to_owned());
    let err = manager
        .create_at(input, T0)
        .expect_err("未知优先级必须失败");
    assert!(
        matches!(err, AppError::InvalidInput(ref message) if message.contains("p0")),
        "消息要列出可选值，实际：{err:?}"
    );
}

/// `update` 推进 `updated_at`，`created_at` 一动不动（时间戳由注入给出，不 sleep）。
#[test]
fn update_advances_updated_at_and_keeps_created_at() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let mut input = update_input(&created.id);
    input.title = Some("改过的标题".to_owned());
    let updated = manager.update_at(input, T0 + 5).unwrap();

    assert_eq!(updated.created_at, T0, "创建时间是不可变的");
    assert_eq!(updated.updated_at, T0 + 5);
    assert!(created.created_at <= created.updated_at);
    assert!(created.updated_at <= updated.updated_at);
    assert_eq!(manager.get(&created.id).unwrap(), updated);
}

/// `update` **改不了 stage**：这是编译期事实（`UpdateWorkItem` 没有该字段），
/// 这条用例把它钉成行为契约 —— 绕过 transition 就等于绕过流转合法性。
#[test]
fn update_leaves_the_stage_alone() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let mut input = update_input(&created.id);
    input.title = Some("T2".to_owned());
    input.priority = Some("p3".to_owned());
    let updated = manager.update_at(input, T0 + 1).unwrap();

    assert_eq!(updated.stage, created.stage);
}

/// 不存在的 id → `NotFound`（不是静默成功，也不是 panic）。
#[test]
fn update_reports_not_found_for_an_unknown_id() {
    let manager = manager();
    let err = manager
        .update_at(update_input("wi_missing"), T0)
        .expect_err("未知 id 必须失败");
    assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
}

/// 空串 = 清空可空字段（Tauri 的扁平解码无法区分「没传」与「传了 null」）。
#[test]
fn update_clears_nullable_fields_with_an_empty_string() {
    let manager = manager();
    let mut input = create_input("T");
    input.priority = Some("p2".to_owned());
    input.assignee = Some("tincopper".to_owned());
    input.labels = Some(vec!["bug".to_owned()]);
    let created = manager.create_at(input, T0).unwrap();

    let mut input = update_input(&created.id);
    input.priority = Some(String::new());
    input.assignee = Some("   ".to_owned());
    input.labels = Some(Vec::new());
    let updated = manager.update_at(input, T0 + 1).unwrap();

    assert_eq!(updated.priority, None);
    assert_eq!(updated.assignee, None);
    assert!(updated.labels.is_empty());
}

/// 流转一次一步、可回退、且推进 `updated_at`。
#[test]
fn transition_walks_one_stage_at_a_time() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let ready = manager.transition_at(&created.id, "Ready", T0 + 1).unwrap();
    assert_eq!(ready.stage, "Ready");
    assert_eq!(ready.updated_at, T0 + 1);

    let back = manager
        .transition_at(&created.id, "Backlog", T0 + 2)
        .unwrap();
    assert_eq!(
        back.stage, "Backlog",
        "回到上一阶段是合法动作（不是单向轨）"
    );

    let again = manager.transition_at(&created.id, "Ready", T0 + 3).unwrap();
    assert_eq!(again.stage, "Ready");
    assert!(again.created_at <= again.updated_at);
}

/// 跨阶段直跳被拒，消息里带当前 stage 与合法目标集合。
#[test]
fn transition_rejects_a_skipped_stage_with_the_allowed_targets() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let err = manager
        .transition_at(&created.id, "Review", T0 + 1)
        .expect_err("跨阶段必须失败");
    let message = format!("{err:?}");
    assert!(
        message.contains("Backlog"),
        "当前 stage 必须在消息里：{message}"
    );
    assert!(
        message.contains("(allowed: Ready)"),
        "合法目标集合必须是相邻的那一个：{message}"
    );
    assert_eq!(
        manager.get(&created.id).unwrap().stage,
        DEFAULT_STAGES[0],
        "被拒的流转不得改库"
    );
}

/// 未知目标 / 原地不动都按非法流转拒绝。
#[test]
fn transition_rejects_unknown_and_identical_targets() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let err = manager
        .transition_at(&created.id, "Nope", T0 + 1)
        .expect_err("未知 stage 必须失败");
    assert!(matches!(err, AppError::InvalidInput(_)));

    let err = manager
        .transition_at(&created.id, DEFAULT_STAGES[0], T0 + 2)
        .expect_err("原地不动不是流转");
    assert!(matches!(err, AppError::InvalidInput(_)));
}

/// 不存在的 id → `NotFound`。
#[test]
fn transition_reports_not_found_for_an_unknown_id() {
    let manager = manager();
    let err = manager
        .transition_at("wi_missing", "Ready", T0)
        .expect_err("未知 id 必须失败");
    assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
}

/// 删除：第一次成功，第二次 `NotFound`（幂等被拒绝，不是静默成功）。
#[test]
fn delete_reports_not_found_on_the_second_call() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    manager.delete(&created.id).unwrap();
    let err = manager.delete(&created.id).expect_err("重复删除必须失败");
    assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
}

/// 执行记录必须挂在存在的工作项上，且指针 + 快照原样落库。
#[test]
fn record_run_persists_the_pointer_and_the_snapshot() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let run = manager.record_run_at(new_run(&created.id), T0 + 7).unwrap();
    assert!(run.id.starts_with("run_"), "id 形如 run_<uuid>：{}", run.id);
    assert_eq!(run.work_item_id, created.id);
    assert_eq!(run.mode, RunMode::Single);
    assert_eq!(run.run_ref.kind, RunRefKind::Session);
    assert_eq!(run.snapshot.state, RunState::Running);
    assert_eq!(run.snapshot.captured_at, T0 + 7, "快照时间 = 记录时间");
    assert_eq!(manager.runs(&created.id).unwrap(), vec![run]);
}

/// 不存在的父项 → `NotFound`（而不是外键的英文报错）。
#[test]
fn record_run_reports_not_found_for_an_unknown_work_item() {
    let manager = manager();
    let err = manager
        .record_run_at(new_run("wi_missing"), T0)
        .expect_err("未知工作项必须失败");
    assert!(
        matches!(err, AppError::NotFound(ref message) if message.contains("wi_missing")),
        "实际：{err:?}"
    );
}

/// 快照文案被截到边界，且**返回对象与落库那一行逐字相同**（两份真相源的反例）。
#[test]
fn record_run_truncates_the_label_and_returns_what_it_stored() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let mut input = new_run(&created.id);
    input.label = "空闲 ⚠ 未声明".repeat(40);
    let returned = manager.record_run_at(input, T0).unwrap();

    assert_eq!(
        returned.snapshot.label.chars().count(),
        crate::work_items::types::RUN_LABEL_MAX_CHARS
    );
    assert_eq!(manager.runs(&created.id).unwrap(), vec![returned]);
}

/// 没有执行记录的工作项返回空列表，且删除后同样是空（不报错）。
#[test]
fn runs_of_an_unknown_work_item_are_empty() {
    let manager = manager();
    assert!(manager.runs("wi_missing").unwrap().is_empty());

    let created = manager.create_at(create_input("T"), T0).unwrap();
    manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();
    manager.delete(&created.id).unwrap();
    assert!(
        manager.runs(&created.id).unwrap().is_empty(),
        "父项删掉后执行记录必须一起消失（CASCADE）"
    );
}

/// 阶段轨的唯一来源：命令与判定读的是同一份。
#[test]
fn the_stage_plan_is_a_single_source() {
    let plan = WorkItemManager::stage_plan();
    assert_eq!(plan.stages, DEFAULT_STAGES.map(str::to_owned).to_vec());
    assert!(plan.can_transition("Ready", "In Progress"));
}

/// 时间戳的真实来源不会悄悄退回 1970（`SystemTime` 早于 epoch 时才退 0）。
#[test]
fn now_millis_keeps_the_epoch_zero_as_an_unreachable_fallback() {
    assert!(now_millis() > 0);
}

/// team 记录能落库：`mode = team` + `ref.kind = team` 由**独立**写入方（应用组合根）
/// 提交，manager 不做档位政策（那是命令入口的事）。
#[test]
fn a_team_run_is_stored_with_its_team_pointer() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();

    let run = manager
        .record_run_at(
            NewRun {
                work_item_id: created.id,
                mode: RunMode::Team,
                run_ref: RunRef {
                    kind: RunRefKind::Team,
                    id: "tm_1".to_owned(),
                    sub: None,
                },
                state: RunState::Running,
                label: "refactor".to_owned(),
            },
            T0 + 1,
        )
        .unwrap();

    assert_eq!(run.mode, RunMode::Team);
    assert_eq!(run.run_ref.kind, RunRefKind::Team);
    assert_eq!(run.run_ref.id, "tm_1");
    assert_eq!(manager.run(&run.id).unwrap(), run, "按 id 读得回同一行");
}

/// 刷新只改快照三列（档位 / 指针 / 创建时间原样），且把 `capturedAt` 推到注入的“现在”。
#[test]
fn refreshing_a_run_updates_only_the_snapshot() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();
    let original = manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();

    let refreshed = manager
        .refresh_run_at(&original.id, RunState::Done, "3/3 done", T0 + 99)
        .unwrap();

    assert_eq!(refreshed.mode, original.mode);
    assert_eq!(refreshed.run_ref, original.run_ref);
    assert_eq!(refreshed.created_at, original.created_at);
    assert_eq!(refreshed.snapshot.state, RunState::Done);
    assert_eq!(refreshed.snapshot.label, "3/3 done");
    assert_eq!(refreshed.snapshot.captured_at, T0 + 99);
    assert_eq!(manager.runs(&created.id).unwrap(), vec![refreshed]);
}

/// 刷一条不存在的记录是 `NotFound`（不是静默成功，也不是 `Unknown`）。
#[test]
fn refreshing_a_missing_run_is_not_found() {
    let manager = manager();
    let err = manager
        .refresh_run_at("run_missing", RunState::Running, "x", T0)
        .expect_err("未知记录必须失败");
    assert!(
        matches!(err, AppError::NotFound(ref message) if message.contains("run_missing")),
        "实际：{err:?}"
    );
}

/// 刷新同样截断 `label`：返回给调用方的对象与落库那一行逐字相同（不出现
/// 「面板 130 字、重启后 120 字」两份真相源）。
#[test]
fn refreshing_truncates_the_label_like_the_insert_does() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();
    let original = manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();

    let long = "长".repeat(crate::work_items::types::RUN_LABEL_MAX_CHARS + 10);
    let refreshed = manager
        .refresh_run_at(&original.id, RunState::Running, &long, T0 + 2)
        .unwrap();

    assert_eq!(
        refreshed.snapshot.label.chars().count(),
        crate::work_items::types::RUN_LABEL_MAX_CHARS
    );
    assert_eq!(manager.run(&original.id).unwrap(), refreshed);
}

/// 父项删掉后按 id 读那条记录是 `NotFound`（CASCADE 之后不得返回旧值）。
#[test]
fn a_run_vanishes_with_its_work_item() {
    let manager = manager();
    let created = manager.create_at(create_input("T"), T0).unwrap();
    let run = manager.record_run_at(new_run(&created.id), T0 + 1).unwrap();
    manager.delete(&created.id).unwrap();

    let err = manager
        .run(&run.id)
        .expect_err("父项删掉后记录必须一起消失");
    assert!(matches!(err, AppError::NotFound(_)), "实际：{err:?}");
}

// ══════════════════════════════════════════════════════════════════
// 阶段机（design §13）
// ══════════════════════════════════════════════════════════════════

/// 缺省轨的驱动表与闸门：只有 `Review` 要人确认，其余向前推进由执行事件驱动。
#[test]
fn the_default_plan_declares_drivers_and_gates() {
    let plan = WorkItemManager::stage_plan();
    let driver = |from: &str, to: &str| plan.edge(from, to).map(|edge| edge.driver);

    assert_eq!(
        driver("Ready", "In Progress"),
        Some(StageDriver::RunStarted)
    );
    assert_eq!(
        driver("In Progress", "Review"),
        Some(StageDriver::RunSettled)
    );
    assert_eq!(driver("Backlog", "Ready"), Some(StageDriver::Manual));
    assert_eq!(driver("Review", "Done"), Some(StageDriver::Manual));
    // 回退边一律人工：自动把卡片往回推等于替用户否定自己刚才的判断。
    assert_eq!(driver("In Progress", "Ready"), Some(StageDriver::Manual));
    assert!(plan.is_gated("Review"));
    assert!(!plan.is_gated("In Progress"));
}

/// 自定义轨（`from_stages`）默认全人工、无闸门：自动流转必须显式声明。
#[test]
fn a_custom_plan_has_no_automatic_edges() {
    let plan = StagePlan::from_stages(vec!["Todo".to_owned(), "Doing".to_owned()]);

    assert!(
        plan.transitions
            .iter()
            .all(|edge| edge.driver == StageDriver::Manual),
        "未声明的边不得自带自动驱动"
    );
    assert!(plan.gates.is_empty());
    assert_eq!(next_auto_stage(&plan, "Todo", StageEvent::RunStarted), None);
}

/// `Ready` 上记一条执行记录 ⇒ 自动进 `In Progress`（执行真的起来了）。
#[test]
fn recording_a_run_advances_ready_to_in_progress() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Ready".to_owned());
    let item = manager.create_at(input, T0).unwrap();

    manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    assert_eq!(manager.get(&item.id).unwrap().stage, "In Progress");
}

/// 从 `Backlog` 直接跑：`Backlog → Ready` 只是可选的人工 groom，不该拦住「跑了活」。
#[test]
fn run_started_crosses_a_manual_groom_edge() {
    let manager = manager();
    let item = manager.create_at(create_input("T"), T0).unwrap();
    assert_eq!(item.stage, DEFAULT_STAGES[0], "新建默认在首项");

    manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    assert_eq!(manager.get(&item.id).unwrap().stage, "In Progress");
}

/// 执行结束 ⇒ 自动落到闸门阶段 `Review`（「跑完了，去看」）。
#[test]
fn run_settled_lands_on_the_review_gate() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Ready".to_owned());
    let item = manager.create_at(input, T0).unwrap();
    let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    manager
        .refresh_run_at(&run.id, RunState::Done, "done", T0 + 2)
        .unwrap();

    let advanced = manager.get(&item.id).unwrap();
    assert_eq!(advanced.stage, "Review");
    assert_eq!(advanced.updated_at, T0 + 2, "推进也要刷新 updated_at");
}

/// **`unknown` 不是「执行结束」**：它只说执行域里查不到了（团队被删 / 会话丢了）。
///
/// 把查不到当结束，会把「用户删了一个团队」记成「活干完了」，阶段被自动推到 Review
/// —— 一条从未完成的执行就这样进了验收队列。
#[test]
fn an_unknown_refresh_does_not_settle_the_run() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Ready".to_owned());
    let item = manager.create_at(input, T0).unwrap();
    let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    manager
        .refresh_run_at(&run.id, RunState::Unknown, "no longer available", T0 + 2)
        .unwrap();

    assert_eq!(
        manager.get(&item.id).unwrap().stage,
        "In Progress",
        "查不到 ≠ 结束了：不得自动推进"
    );
}

/// 失败**是**一次结束：落到 Review 闸门让人看一眼（不是替用户宣布完成）。
#[test]
fn a_failed_refresh_settles_the_run() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Ready".to_owned());
    let item = manager.create_at(input, T0).unwrap();
    let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    manager
        .refresh_run_at(&run.id, RunState::Failed, "failed", T0 + 2)
        .unwrap();

    assert_eq!(manager.get(&item.id).unwrap().stage, "Review");
}

/// `Review` 是闸门：自动事件**不得**把它推走，「真的做完了」只能由人说。
#[test]
fn a_gated_stage_is_never_left_automatically() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Review".to_owned());
    let item = manager.create_at(input, T0).unwrap();

    let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();
    assert_eq!(
        manager.get(&item.id).unwrap().stage,
        "Review",
        "重跑不离开闸门"
    );

    manager
        .refresh_run_at(&run.id, RunState::Done, "done", T0 + 2)
        .unwrap();
    assert_eq!(manager.get(&item.id).unwrap().stage, "Review");
}

/// `runSettled` 不得跨过另一类自动边（`Backlog` 上收到一个「结束」没有可走的路）。
#[test]
fn a_settle_event_does_not_cross_a_start_edge() {
    let plan = WorkItemManager::stage_plan();
    assert_eq!(
        next_auto_stage(&plan, DEFAULT_STAGES[0], StageEvent::RunSettled),
        None
    );
}

/// 同一终态重复刷新只推进一次（`refresh_run_at` 只在「首次进终态」时驱动机器）。
#[test]
fn settling_a_run_twice_advances_only_once() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Ready".to_owned());
    let item = manager.create_at(input, T0).unwrap();
    let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    manager
        .refresh_run_at(&run.id, RunState::Done, "done", T0 + 2)
        .unwrap();
    let once = manager.get(&item.id).unwrap();
    manager
        .refresh_run_at(&run.id, RunState::Done, "done", T0 + 3)
        .unwrap();
    let twice = manager.get(&item.id).unwrap();

    assert_eq!(twice.stage, once.stage);
    assert_eq!(twice.updated_at, once.updated_at, "重复报告不得再写一次");
}

/// 非终态刷新（`running` → `awaiting`）不推进阶段：执行还在跑。
#[test]
fn a_running_refresh_does_not_advance_the_stage() {
    let manager = manager();
    let mut input = create_input("T");
    input.stage = Some("Ready".to_owned());
    let item = manager.create_at(input, T0).unwrap();
    let run = manager.record_run_at(new_run(&item.id), T0 + 1).unwrap();

    manager
        .refresh_run_at(&run.id, RunState::Awaiting, "waiting", T0 + 2)
        .unwrap();

    assert_eq!(manager.get(&item.id).unwrap().stage, "In Progress");
}
