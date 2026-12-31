//! `work_items::types` 单测。

use super::*;
use serde_json::json;

/// 缺省的边 = 相邻两两、双向，没有跨阶段直达，也没有自环。
#[test]
fn default_plan_connects_only_adjacent_stages() {
    let plan = StagePlan::default();
    assert_eq!(
        plan.stages,
        DEFAULT_STAGES.map(str::to_owned).to_vec(),
        "阶段轨必须逐字等于 DEFAULT_STAGES"
    );
    assert_eq!(
        plan.transitions.len(),
        2 * (DEFAULT_STAGES.len() - 1),
        "4 个相邻关口 × 双向 = 8 条边；任何别的数字都意味着跨阶段或自环"
    );
    let pairs: Vec<(&str, &str)> = plan
        .transitions
        .iter()
        .map(|edge| (edge.from.as_str(), edge.to.as_str()))
        .collect();
    for stage in &plan.stages {
        assert!(
            !pairs.contains(&(stage.as_str(), stage.as_str())),
            "`{stage}` 不该有自环"
        );
    }
}

/// 正反两个方向都通过 —— 拖回上一列是合法动作（design §11.5 的灰色圆只挡跨阶段）。
#[test]
fn adjacent_transitions_work_in_both_directions() {
    let plan = StagePlan::default();
    for pair in DEFAULT_STAGES.windows(2) {
        assert!(
            plan.can_transition(pair[0], pair[1]),
            "{} -> {} 必须允许",
            pair[0],
            pair[1]
        );
        assert!(
            plan.can_transition(pair[1], pair[0]),
            "{} -> {} 必须允许",
            pair[1],
            pair[0]
        );
    }
}

/// 跨阶段直达被拒：必须一步步经过中间 stage。
#[test]
fn skipping_a_stage_is_rejected() {
    let plan = StagePlan::default();
    assert!(!plan.can_transition("Backlog", "Review"));
    assert!(!plan.can_transition("Backlog", "Done"));
    assert!(!plan.can_transition("In Progress", "Done"));
    assert!(!plan.can_transition("Ready", "Review"));
    // 反例的反照面：相邻的一步必须仍然通过，否则上面几条会被「全都拒」蒙过去。
    assert!(plan.can_transition("Ready", "In Progress"));
}

/// 未知 stage（两个方向都要拒）：输入错误不能被当成「没有边」以外的东西。
#[test]
fn unknown_stages_are_rejected() {
    let plan = StagePlan::default();
    assert!(!plan.can_transition("Nope", "Ready"));
    assert!(!plan.can_transition("Ready", "Nope"));
    assert!(!plan.can_transition("Nope", "Nope"));
    assert!(plan.neighbors("Nope").is_empty());
    assert!(!plan.has_stage("Nope"));
    assert!(plan.has_stage("In Progress"));
}

/// 同阶段不是流转（空操作会让列表顺序无故跳动）。
#[test]
fn a_stage_to_itself_is_not_a_transition() {
    let plan = StagePlan::default();
    for stage in &plan.stages {
        assert!(!plan.can_transition(stage, stage));
    }
}

/// 直接可达目标按阶段顺序给出（拒绝消息与 Stage Rail 都读它）。
#[test]
fn neighbors_are_the_direct_targets_in_stage_order() {
    let plan = StagePlan::default();
    assert_eq!(plan.neighbors("Backlog"), vec!["Ready".to_owned()]);
    assert_eq!(
        plan.neighbors("In Progress"),
        vec!["Ready".to_owned(), "Review".to_owned()]
    );
    assert_eq!(
        plan.neighbors("Review"),
        vec!["In Progress".to_owned(), "Done".to_owned()]
    );
    assert_eq!(plan.neighbors("Done"), vec!["Review".to_owned()]);
}

/// 缺省阶段 = 轨首项；空轨退回文档里的首项而不是让 create 失败。
#[test]
fn the_initial_stage_is_the_head_of_the_track() {
    assert_eq!(StagePlan::default().initial_stage(), DEFAULT_STAGES[0]);
    assert_eq!(
        StagePlan::from_stages(vec!["Todo".to_owned(), "Doing".to_owned()]).initial_stage(),
        "Todo"
    );
    assert_eq!(
        StagePlan::from_stages(Vec::new()).initial_stage(),
        DEFAULT_STAGES[0]
    );
}

/// 自定义轨同样只连相邻两两 —— 规则属于派生函数，不属于缺省值。
#[test]
fn a_custom_track_gets_the_same_adjacency_rule() {
    let plan = StagePlan::from_stages(vec![
        "Todo".to_owned(),
        "Doing".to_owned(),
        "Shipped".to_owned(),
    ]);
    assert_eq!(plan.transitions.len(), 4);
    assert!(plan.can_transition("Todo", "Doing"));
    assert!(plan.can_transition("Shipped", "Doing"));
    assert!(!plan.can_transition("Todo", "Shipped"));
}

/// 载荷上界按**字符**切，且短文案一个字都不动。
#[test]
fn truncate_label_respects_the_payload_bound() {
    let short = "空闲 ⚠ 未声明";
    assert_eq!(truncate_label(short), short);

    let exact = "a".repeat(RUN_LABEL_MAX_CHARS);
    assert_eq!(truncate_label(&exact), exact);

    let long = "中".repeat(RUN_LABEL_MAX_CHARS + 10);
    let cut = truncate_label(&long);
    assert_eq!(cut.chars().count(), RUN_LABEL_MAX_CHARS);
    // 按字节切会留下 40 个非法序列，按字符切不会。
    assert_eq!(cut.len(), RUN_LABEL_MAX_CHARS * "中".len());
}

/// 枚举的 serde 表示必须逐字等于落库文本 —— 否则库里与线上会用两套词汇。
#[test]
fn every_enum_serialises_as_its_stored_text() {
    let priorities = [Priority::P0, Priority::P1, Priority::P2, Priority::P3];
    for value in priorities {
        let text = value.as_str();
        assert_eq!(serde_json::to_value(value).unwrap(), json!(text));
        assert_eq!(Priority::try_from(text).unwrap(), value);
    }

    let modes = [RunMode::Single, RunMode::Team, RunMode::Flow];
    for value in modes {
        let text = value.as_str();
        assert_eq!(serde_json::to_value(value).unwrap(), json!(text));
        assert_eq!(RunMode::try_from(text).unwrap(), value);
    }

    let kinds = [RunRefKind::Session, RunRefKind::Team, RunRefKind::Flow];
    for value in kinds {
        let text = value.as_str();
        assert_eq!(serde_json::to_value(value).unwrap(), json!(text));
        assert_eq!(RunRefKind::try_from(text).unwrap(), value);
    }

    let states = [
        RunState::Queued,
        RunState::Running,
        RunState::Awaiting,
        RunState::Done,
        RunState::Failed,
        RunState::Unknown,
    ];
    for value in states {
        let text = value.as_str();
        assert_eq!(serde_json::to_value(value).unwrap(), json!(text));
        assert_eq!(RunState::try_from(text).unwrap(), value);
    }
}

/// 非法文本返回错误而不是 panic —— 库里出现脏值时，读路径必须能说清哪一列。
#[test]
fn unknown_enum_text_is_an_error_not_a_panic() {
    assert!(Priority::try_from("p9").is_err());
    assert!(
        Priority::try_from("P0").is_err(),
        "大小写不宽容（落库口径是小写）"
    );
    assert!(RunMode::try_from("").is_err());
    assert!(RunState::try_from("blocked").is_err());
    assert!(RunRefKind::try_from("team_task").is_err());
    assert!(RunMode::try_from("single").is_ok());
}

/// 前端读的是 `item.projectId` / `item.updatedAt`（同 `agent/team/types/`）。
#[test]
fn work_item_uses_camel_case_wire_keys() {
    let item = WorkItem {
        id: "wi_1".into(),
        project_id: "p1".into(),
        title: "Title".into(),
        body: "body".into(),
        stage: "Backlog".into(),
        priority: Some(Priority::P2),
        labels: vec!["bug".into()],
        assignee: Some("me".into()),
        created_at: 1,
        updated_at: 2,
    };
    let json = serde_json::to_value(&item).unwrap();
    let mut keys: Vec<&str> = json
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "assignee",
            "body",
            "createdAt",
            "id",
            "labels",
            "priority",
            "projectId",
            "stage",
            "title",
            "updatedAt",
        ]
    );
    assert_eq!(json["priority"], json!("p2"));
    assert_eq!(item, serde_json::from_value(json).unwrap());
}

/// 执行记录的线上形状：`ref`（关键字改名）+ `snapshot.capturedAt`。
#[test]
fn work_item_run_exposes_ref_and_captured_at() {
    let run = WorkItemRun {
        id: "run_1".into(),
        work_item_id: "wi_1".into(),
        mode: RunMode::Single,
        run_ref: RunRef {
            kind: RunRefKind::Session,
            id: "sess-1".into(),
            sub: None,
        },
        snapshot: RunSnapshot {
            state: RunState::Running,
            label: "空闲".into(),
            captured_at: 7,
        },
        created_at: 8,
    };
    let json = serde_json::to_value(&run).unwrap();
    assert_eq!(json["mode"], json!("single"));
    assert_eq!(json["ref"]["kind"], json!("session"));
    assert_eq!(json["ref"]["id"], json!("sess-1"));
    assert_eq!(json["snapshot"]["state"], json!("running"));
    assert_eq!(json["snapshot"]["capturedAt"], json!(7));
    assert_eq!(json["createdAt"], json!(8));
    assert_eq!(json["workItemId"], json!("wi_1"));
    assert_eq!(run, serde_json::from_value(json).unwrap());
}

/// 阶段轨的线上键：`stages` + `transitions[{from,to}]`。
#[test]
fn stage_plan_uses_camel_case_wire_keys() {
    let json = serde_json::to_value(StagePlan::default()).unwrap();
    assert_eq!(
        json["stages"].as_array().unwrap().len(),
        DEFAULT_STAGES.len()
    );
    assert_eq!(json["transitions"][0]["from"], json!("Backlog"));
    assert_eq!(json["transitions"][0]["to"], json!("Ready"));
}
