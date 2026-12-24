//! 翻译请求 DTO 与共享常量 / 上下文构造。

use std::time::Duration;

use crate::agent::chat::adapter::AgentContext;
use crate::common::error::AppError;
use crate::common::git::WorkspaceSession;

/// 单批翻译超时（覆盖 headless 单 turn 与会话式单 turn）。
pub(crate) const TURN_TIMEOUT: Duration = Duration::from_secs(120);

/// 用户取消 / 批次超时的展示文案（两条执行路径共用，见 [`aborted_error`]）。
const MSG_CANCELLED: &str = "翻译已取消";
const MSG_TIMED_OUT: &str = "翻译批次超时已终止";

/// 有界终止的统一错误映射：`timed_out` 为真 → 超时（[`AppError::Agent`]），
/// 否则 → 用户取消（[`AppError::InvalidInput`]）。
///
/// 抽出的直接原因：headless（`process_once`）与会话式（`session_once`）两条路径
/// 各写了一遍同样的 `if timed_out { … } else { … }`，文案与变体都是**跨路径契约** ——
/// 前端只看到展示文本，一处改成「已停止」另一处还是「已取消」时不会有任何测试报错。
pub(crate) fn aborted_error(timed_out: bool) -> AppError {
    if timed_out {
        AppError::Agent(MSG_TIMED_OUT.into())
    } else {
        AppError::InvalidInput(MSG_CANCELLED.into())
    }
}

/// 翻译临时会话 id 前缀（服务端 hook 静音判据共用）。
pub(crate) const TR_SESSION_ID_PREFIX: &str = "tr_";

/// Request body for a one-shot translation turn.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslationRequest {
    /// Agent identifier (user-selected in the translation toolbar).
    pub agent_id: String,
    /// Project identifier (binding context, same as agent chat).
    pub project_id: String,
    /// Fully assembled translation prompt (built by the frontend pipeline:
    /// target language + numbered segments + output format).
    pub prompt: String,
    /// Model ID (user-selected). `None` → agent default.
    #[serde(default)]
    pub model_id: Option<String>,
}

/// Generate a translation session id: `tr_{project_prefix}_{nanos:hex}`.
/// The `tr_` prefix marks the session as ephemeral (no resume cursor).
pub(crate) fn new_translation_session_id(project_id: &str) -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let prefix: String = project_id.chars().take(8).collect();
    format!("{TR_SESSION_ID_PREFIX}{prefix}_{nanos:x}")
}

/// Build the agent context for a translation turn (fixed `auto` mode, no
/// files / skills — the prompt carries the whole payload).
///
/// `ephemeral: true`：adapter 可据此禁用权限 / 标记临时会话（OpenCode 用固定 title + deny）。
pub(crate) fn build_translation_context(
    req: &TranslationRequest,
    workspace: WorkspaceSession,
    cwd: &str,
    project_name: &str,
    env: &str,
    session_id: &str,
) -> AgentContext {
    AgentContext {
        agent_id: req.agent_id.clone(),
        session_id: session_id.to_string(),
        cwd: cwd.to_string(),
        workspace,
        project_name: project_name.to_string(),
        env: env.to_string(),
        skills: vec![],
        files: vec![],
        mode: "auto".into(),
        prompt: req.prompt.clone(),
        model_id: req.model_id.clone(),
        ephemeral: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aborted_error_distinguishes_timeout_from_cancel() {
        assert!(matches!(aborted_error(true), AppError::Agent(_)));
        assert!(matches!(aborted_error(false), AppError::InvalidInput(_)));
        assert!(aborted_error(true).to_string().contains("超时"));
        assert!(aborted_error(false).to_string().contains("取消"));
    }

    #[test]
    fn translation_session_id_has_tr_prefix_and_project_hint() {
        let sid = new_translation_session_id("neeko-app");
        assert!(sid.starts_with("tr_neeko-ap_"), "unexpected id: {sid}");
        let other = new_translation_session_id("neeko-app");
        assert_ne!(sid, other, "ids must be unique across calls");
    }

    #[test]
    fn translation_context_is_read_only_and_auto() {
        let req = TranslationRequest {
            agent_id: "opencode".into(),
            project_id: "p1".into(),
            prompt: "translate this".into(),
            model_id: Some("m1".into()),
        };
        let ctx = build_translation_context(
            &req,
            WorkspaceSession::main("p1"),
            "/tmp/demo",
            "demo",
            "local",
            "tr_x_1",
        );
        assert_eq!(ctx.mode, "auto");
        assert!(ctx.files.is_empty());
        assert!(ctx.skills.is_empty());
        assert!(ctx.ephemeral);
        assert_eq!(ctx.prompt, "translate this");
        assert_eq!(ctx.model_id, Some("m1".into()));
        assert_eq!(ctx.project_name, "demo");
        assert_eq!(ctx.env, "local");
        assert_eq!(ctx.cwd, "/tmp/demo");
        assert_eq!(ctx.workspace_key(), WorkspaceSession::main("p1").key());
    }
}
