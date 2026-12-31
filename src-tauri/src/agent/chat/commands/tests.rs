//! Agent Chat 命令层回归测试。

use super::context::{build_context, resolve_workspace_ctx};
use super::request::StreamRequest;
use super::stream::ensure_continuable;
use crate::AppError;

/// 续写已失效的会话必须返回 Conflict —— 不得静默新建。
///
/// 队列与恢复的后续 prompt 都带 `sessionId` 意图续写同一条 native 会话；
/// 静默换会话会让用户在下一条消息里丢掉上下文，且前端无从察觉。
#[test]
fn continuation_of_a_missing_session_is_a_conflict() {
    let err = ensure_continuable(false, "ac_gone", "opencode").expect_err("失效会话续写必须报错");
    assert!(matches!(err, AppError::Conflict(_)), "实测 {err:?}");
    assert!(
        err.to_string().contains("ac_gone"),
        "错误必须携带失效会话 id，实测 {err}"
    );
}

/// 仍被当前 agent + workspace 拥有的会话照常续写。
#[test]
fn continuation_of_an_owned_session_is_allowed() {
    assert!(ensure_continuable(true, "ac_live", "opencode").is_ok());
}

/// M1: `StreamRequest` deserializes a camelCase `modelId` string into
/// `Option<String>` (the model-picking chain start).
#[test]
fn stream_request_deserializes_model_field() {
    let json = r#"{
        "agentId": "opencode",
        "workspace": { "projectId": "proj-1", "worktreePath": null },
        "prompt": "hello",
        "modelId": "anthropic/claude-sonnet-4-5"
    }"#;
    let req: StreamRequest = serde_json::from_str(json).expect("deserialize");
    assert_eq!(req.model_id.as_deref(), Some("anthropic/claude-sonnet-4-5"));
}

/// **执行地址必填**：缺 `workspace` 的请求必须反序列化失败 ——
/// 没有它就只能按主仓跑，那正是 worktree 单元静默跑主仓的根因。
/// 这里钉住「没有兼容分支」这件事本身。
#[test]
fn stream_request_without_workspace_is_rejected() {
    let json = r#"{"agentId":"opencode","projectId":"p1","prompt":"hi"}"#;
    let err = serde_json::from_str::<StreamRequest>(json)
        .expect_err("缺 workspace 必须失败，不得回退主仓");
    assert!(
        err.to_string().contains("workspace"),
        "错误必须指向缺失的字段，实测 {err}"
    );
}

/// 项目身份**只**来自地址：请求体里没有第二个 `projectId` 字段可读。
///
/// 旧载荷残留的顶层 `projectId` 被忽略（serde 默认），既不会覆盖地址分量，
/// 也不能单独成立 —— 否则「cwd 取地址、会话 id/通知取另一个」的错配又回来了。
#[test]
fn project_identity_comes_from_address_only() {
    let json = r#"{
        "agentId": "opencode",
        "projectId": "stale-p0",
        "workspace": { "projectId": "p1", "worktreePath": null },
        "prompt": "hi"
    }"#;
    let req: StreamRequest = serde_json::from_str(json).expect("deserialize");
    assert_eq!(req.project_id(), "p1", "顶层 projectId 不得覆盖地址分量");
}

/// worktree 单元：地址透传进上下文，cwd 由解析器给出（不是 project_id）。
#[test]
fn stream_request_deserializes_worktree_address() {
    let json = r#"{
        "agentId": "opencode",
        "workspace": { "projectId": "p1", "worktreePath": "/tmp/p1-wt" },
        "prompt": "hi"
    }"#;
    let req: StreamRequest = serde_json::from_str(json).expect("deserialize");
    assert_eq!(req.workspace.project_id, "p1");
    assert_eq!(req.workspace.worktree_path.as_deref(), Some("/tmp/p1-wt"));
}

/// `model` is optional — requests without it default to `None`.
#[test]
fn stream_request_model_absent_defaults_none() {
    let json = r#"{"agentId":"opencode","workspace":{"projectId":"p"},"prompt":"hi"}"#;
    let req: StreamRequest = serde_json::from_str(json).expect("deserialize");
    assert!(req.model_id.is_none());
}

/// 上下文**同时**携带地址与它的执行根，且地址 key 由地址本体投影（不是再声明一份分量）。
#[test]
fn context_carries_address_and_its_resolved_root() {
    let req = StreamRequest {
        agent_id: "opencode".into(),
        workspace: crate::common::git::WorkspaceSession::of("p1", Some("/repo/wt".into())),
        prompt: "hi".into(),
        files: vec![],
        skills: vec![],
        mode: None,
        session_id: None,
        model_id: None,
        topic: None,
    };
    let ctx = build_context(&req, "/repo/wt", "s1");
    assert_eq!(ctx.cwd, "/repo/wt");
    // key 的**形态**由 `workspace_ref.rs` 的 golden 钉住；这里钉「同源」：
    // 回显地址只能由地址本体投影，不能在上下文里另存一份分量。
    assert_eq!(
        ctx.workspace_key(),
        req.workspace.key(),
        "回显地址必须与发起地址同源"
    );
}

/// **AC1 / AC2：cwd 就是该 Workspace 的根**（主仓单元 = 项目根；worktree 单元 = 工作树根）。
///
/// 这是本任务的语义核心：修前 `resolve_project_ctx` 恒取 `project.path`，worktree 视图会
/// 静默在主仓执行。夹具路径一律由 `tempdir()` 推导（红线 13）。
#[tokio::test]
async fn workspace_ctx_cwd_follows_the_unit_not_the_project() {
    let tmp = tempfile::tempdir().expect("fixture: tempdir");
    let (state, project_id) = crate::common::testing::plain_project_state(&tmp);
    let project_root = state
        .project_manager
        .lock()
        .expect("fixture: project_manager")
        .get_project(&project_id)
        .expect("fixture: project registered")
        .path
        .clone();
    // 解析结果是 canonical 形态（`/private/...` on macOS），基线同样归一后再比。
    let project_root = std::fs::canonicalize(&project_root)
        .expect("fixture: canonical project root")
        .display()
        .to_string();

    // AC2：主 checkout —— cwd = 项目根，与修前行为一致。
    let (name, env, cwd) = resolve_workspace_ctx(
        &state,
        &crate::common::git::WorkspaceSession::main(&project_id),
    )
    .await
    .expect("resolve main checkout");
    assert_eq!(cwd, project_root, "主仓单元的 cwd 必须等于项目根");
    assert_eq!(name, "proj", "显示名来自项目登记表");
    assert_eq!(env, "local");

    // AC1：linked worktree —— cwd = 工作树根（不是主仓）。
    let worktree = tmp.path().join("proj-wt");
    std::fs::create_dir_all(&worktree).expect("fixture: worktree dir");
    let workspace =
        crate::common::git::WorkspaceSession::of(&project_id, Some(worktree.display().to_string()));
    let (_, _, cwd) = resolve_workspace_ctx(&state, &workspace)
        .await
        .expect("resolve linked worktree");
    assert_ne!(cwd, project_root, "worktree 单元的 cwd 不得退回主仓");
    assert!(
        cwd.ends_with("proj-wt"),
        "worktree 单元的 cwd 必须是工作树根，实测 {cwd}"
    );
}

/// 未知项目 → `NotFound`（而不是退回项目 id 当 cwd）。
#[tokio::test]
async fn workspace_ctx_rejects_unknown_project() {
    let tmp = tempfile::tempdir().expect("fixture: tempdir");
    let state = crate::common::testing::isolated_state(&tmp);
    let err = resolve_workspace_ctx(
        &state,
        &crate::common::git::WorkspaceSession::main("missing-project"),
    )
    .await
    .expect_err("未登记项目必须失败");
    assert!(
        matches!(err, AppError::NotFound(_)),
        "必须是 NotFound（而非把项目 id 当 cwd），实测 {err:?}"
    );
}
