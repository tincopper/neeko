//! `agent::team::types` 单测。

use super::*;
use std::path::PathBuf;

/// 统一的 JSON 往返断言 —— 只在测试里存在，所以不需要宏。
fn roundtrip<T>(value: T)
where
    T: serde::Serialize + serde::de::DeserializeOwned + PartialEq + std::fmt::Debug,
{
    let json = serde_json::to_string(&value).unwrap();
    let back: T = serde_json::from_str(&json).unwrap();
    assert_eq!(back, value, "roundtrip failed for {json}");
}

/// IPC 契约：每个枚举都必须能 JSON 往返，否则前端拿到的字面量与后端不一致
/// （红线 5 的同族问题：双端只在常量层对齐）。
#[test]
fn every_unit_enum_roundtrips_through_json() {
    roundtrip(TeamState::Open);
    roundtrip(TeamState::Closing);
    roundtrip(TeamState::Sealed);
    roundtrip(MemberRole::Lead);
    roundtrip(MemberRole::Worker);
    roundtrip(MemberState::Spawned);
    roundtrip(MemberState::Running);
    roundtrip(MemberState::Awaiting);
    roundtrip(MemberState::Idle);
    roundtrip(MemberState::Done);
    roundtrip(MemberState::Failed);
    roundtrip(MemberState::Offline);
    roundtrip(MemberState::Stalled);
    roundtrip(TeamTaskState::Pending);
    roundtrip(TeamTaskState::Claimed);
    roundtrip(TeamTaskState::InProgress);
    roundtrip(TeamTaskState::AwaitingApproval);
    roundtrip(TeamTaskState::Done);
    roundtrip(TeamTaskState::Failed);
    roundtrip(TeamTaskState::Blocked);
    roundtrip(TeamTaskState::Proposed);
    roundtrip(WorkerChannel::Mcp);
    roundtrip(WorkerChannel::Pty);
    roundtrip(WorkerChannel::None);
    roundtrip(ResultChannel::Mcp);
    roundtrip(ResultChannel::Sentinel);
    roundtrip(ResultChannel::None);
    roundtrip(AdmissionTier::A);
    roundtrip(AdmissionTier::B);
    roundtrip(AdmissionTier::C);
    roundtrip(ApprovalPolicy::Interactive);
    roundtrip(ApprovalPolicy::Queue);
    roundtrip(ApprovalPolicy::Bypass);
    roundtrip(McpInjection::Argv);
    roundtrip(McpInjection::ConfigDir);
    roundtrip(McpInjection::Subcommand);
    roundtrip(McpInjection::ConfigFile);
    roundtrip(McpInjection::None);
    roundtrip(MemberSignal::TurnCompleted);
    roundtrip(MemberSignal::ApprovalRequested);
    roundtrip(MemberSignal::InputRequested);
    roundtrip(MemberSignal::Failed);
    roundtrip(MemberSignal::Exited);
    roundtrip(DoneVerification::Verified);
    roundtrip(DoneVerification::Unverified);
    roundtrip(ArtifactKind::Path);
    roundtrip(ArtifactKind::Commit);
    roundtrip(ArtifactKind::PullRequest);
}

/// 枚举落库的 TEXT 值必须是 snake_case（`store::text_of` 依赖它）——
/// 改名会静默把历史行读成「未知变体」，所以在这里钉一次字面量。
#[test]
fn enum_wire_names_are_the_documented_snake_case() {
    let pairs = [
        (
            serde_json::to_string(&TeamTaskState::InProgress).unwrap(),
            "\"in_progress\"",
        ),
        (
            serde_json::to_string(&MemberState::Awaiting).unwrap(),
            "\"awaiting\"",
        ),
        (serde_json::to_string(&AdmissionTier::A).unwrap(), "\"a\""),
        (
            serde_json::to_string(&MemberSignal::TurnCompleted).unwrap(),
            "\"turn_completed\"",
        ),
        (
            serde_json::to_string(&DoneVerification::Unverified).unwrap(),
            "\"unverified\"",
        ),
    ];
    for (actual, expected) in pairs {
        assert_eq!(actual, expected);
    }
}

/// 带数据的变体（`Workspace::Worktree`）也要能往返，且路径保持绝对语义。
#[test]
fn workspace_worktree_roundtrips_preserving_path() {
    let ws = Workspace::Worktree {
        path: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wt"),
    };
    let json = serde_json::to_string(&ws).unwrap();
    let back: Workspace = serde_json::from_str(&json).unwrap();
    assert_eq!(back, ws);
}

/// 结构体走 camelCase（IPC 面向）：字段名一旦改成 snake_case，
/// 前端 `invoke` 的入参会静默全丢。
#[test]
fn task_struct_serialises_fields_as_camel_case() {
    let task = TeamTask {
        id: "t1".into(),
        team_id: "tm_1".into(),
        title: "T".into(),
        body: "B".into(),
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
    };
    let json = serde_json::to_value(&task).unwrap();
    assert!(json.get("leaseTtl").is_some(), "{json}");
    assert!(json.get("summaryTruncated").is_some(), "{json}");
    assert!(json.get("dependsOn").is_some(), "{json}");
    assert!(json.get("lease_ttl").is_none(), "{json}");
}

/// `TaskRef` 是 `(team_id, id)` 的配对：`TeamTask::key()` 必须把**两列**都带上。
///
/// 变异验证：把 `key()` 改成只带 `id` 时本用例变红 —— 而那个形状的症状（两个队的
/// `t1` 互相覆盖）在单队测试里完全看不出来。
#[test]
fn a_task_key_carries_both_halves() {
    let task = TeamTask {
        id: "t1".into(),
        team_id: "tm_1".into(),
        title: "T".into(),
        body: "B".into(),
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
    };
    assert_eq!(
        task.key(),
        TaskRef::new("tm_1", "t1"),
        "键必须同时带 team_id 与 id"
    );
    // Display 只给错误信息 / 日志用（线上是 `{teamId, id}` 对象，不是这个字符串）。
    assert_eq!(task.key().to_string(), "tm_1/t1");
    // 同样的 id、不同的队 ⇒ 不同的键（Hash/Eq 是内存镜像的依赖）。
    assert_ne!(task.key(), TaskRef::new("tm_2", "t1"));
}

/// 旧行（没有 `summary_truncated` 列出现的版本）反序列化不能失败：
/// 该字段带 `#[serde(default)]`，缺省即 `false`。
#[test]
fn missing_summary_truncated_defaults_to_false() {
    let json = r#"{
        "id":"t1","teamId":"tm_1","title":"T","body":"B","state":"pending",
        "owner":null,"workspace":"shared","dependsOn":[],"claimedAt":null,
        "leaseTtl":1800,"summary":null,"artifacts":[],"reclaimCount":0
    }"#;
    let task: TeamTask = serde_json::from_str(json).unwrap();
    assert!(!task.summary_truncated);
}

/// `Team` 的线上键集**逐字**钉住（camelCase）。
///
/// 与 `TaskCard` / `TeamSession` 同一条规则：字段名对了不代表 wire 上名字对了，
/// 而前端对 `Team` 有一个 TS 镜像（`src/shared/types/team.ts`）—— 那边读的是
/// `allowedAgentIds` / `maxMembers` / `defaultApprovalPolicy` 这些键。
/// 新增一个配置列而漏了这句断言，代价是前端拿到 `undefined` 而不报错。
#[test]
fn team_serialises_its_configuration_as_camel_case_keys() {
    let team = Team {
        id: "tm_1".into(),
        name: "T".into(),
        lead_agent_id: "pi".into(),
        project_path: PathBuf::from("root"),
        // 线上键集的判据（下方）：`projectId` 与 `projectPath` 是**两个**不同的键 ——
        // 合并它们就等于把「环境归属」和「工作区根」搞成同一件事。
        project_id: "p1".into(),
        // 工作区身份的另一半（v23）：`workspaceWorktree` 必须出现在线上键集里，
        // 否则前端读 `team.workspaceWorktree` 会拿到 `undefined` 而不报错。
        workspace_worktree: Some(PathBuf::from("wt")),
        created_at: 1,
        sealed_at: None,
        state: TeamState::Open,
        allowed_agent_ids: vec!["pi".into()],
        default_model: Some("m".into()),
        default_workspace: Workspace::Shared,
        default_approval_policy: ApprovalPolicy::Queue,
        default_persona: Some("研究员".into()),
        role_hints: Vec::new(),
        max_members: 2,
    };
    let json = serde_json::to_value(&team).unwrap();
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
            "allowedAgentIds",
            "createdAt",
            "defaultApprovalPolicy",
            "defaultModel",
            "defaultPersona",
            "defaultWorkspace",
            "id",
            "leadAgentId",
            "maxMembers",
            "name",
            "projectId",
            "projectPath",
            "roleHints",
            "sealedAt",
            "state",
            "workspaceWorktree",
        ]
    );
    roundtrip(team);
}

/// 配置缺省：`max_members` 缺失 ≠ `0`（`0` 是一个被区间拒绝的值）。
///
/// 这条区分就是「没给」与「给错了」的机器形式：`0` 必须是一个**可被判错的输入**，
/// 不能被 serde 缺省悄悄吸收成 4。
#[test]
fn team_config_defaults_are_the_documented_ones() {
    let default = TeamConfig::default();
    assert!(default.allowed_agent_ids.is_empty(), "空池 = 不限制");
    assert_eq!(default.default_model, None, "None = 让 CLI 用自己的默认");
    assert_eq!(default.default_workspace, Workspace::Shared);
    assert_eq!(default.default_approval_policy, ApprovalPolicy::Queue);
    assert_eq!(default.max_members, DEFAULT_MAX_MEMBERS);

    // 整个字段缺失 = 缺省值。
    let empty: TeamConfig = serde_json::from_str("{}").unwrap();
    assert_eq!(empty, default);

    // 显式给 0 必须原样到达校验层（而不是被吸收成 4）。
    let zero: TeamConfig = serde_json::from_str(r#"{"maxMembers":0}"#).unwrap();
    assert_eq!(zero.max_members, 0);

    // 线上口径 = camelCase（面板传的就是这套键）。
    let json = serde_json::to_value(&default).unwrap();
    assert!(json.get("maxMembers").is_some(), "{json}");
    assert!(json.get("allowedAgentIds").is_some(), "{json}");
    assert!(json.get("max_members").is_none(), "{json}");
}
