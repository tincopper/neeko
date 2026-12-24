//! Headless 一次性执行：stdin 送 prompt、透传用户 env 并注入静音键、取消/超时树杀。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::oneshot;

use crate::common::agent::types::AgentConfig;
use crate::common::error::AppError;
use crate::common::executor::factory::ExecTarget;
use crate::common::executor::ExecError;
use crate::common::executor::ExecOutput;
use crate::common::identity_env::{AMBIENT_KEYS, NEEKO_HOOK_SILENT};
use crate::core::exec;

use super::profile::{clean_text, parse_codex_jsonl, HeadlessOutput, HeadlessProfile};
use super::types::aborted_error;

/// 过滤身份键（含用户配置里伪造的静音/会话 id）后注入 `NEEKO_HOOK_SILENT=1`。
pub(crate) fn build_headless_env(
    base: &std::collections::BTreeMap<String, String>,
) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = base
        .iter()
        .filter(|(key, _)| !AMBIENT_KEYS.contains(&key.as_str()))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    env.push((NEEKO_HOOK_SILENT.to_string(), "1".to_string()));
    env
}

/// 截取 stderr 尾部 500 字符并压平换行控制字符（错误消息单行可读）。
fn stderr_tail(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let chars: Vec<char> = text.chars().collect();
    let start = chars.len().saturating_sub(500);
    chars[start..]
        .iter()
        .map(|c| if c.is_control() { ' ' } else { *c })
        .collect()
}

/// 解释一次 headless 执行的输出（纯函数，可单测）。
pub(crate) fn interpret_headless_output(
    profile: &HeadlessProfile,
    output: &ExecOutput,
    program: &str,
) -> Result<String, AppError> {
    if output.exit_code != 0 {
        return Err(AppError::Agent(format!(
            "{program} exited {}: {}",
            output.exit_code,
            stderr_tail(&output.stderr)
        )));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    match profile.output {
        HeadlessOutput::PlainText => Ok(clean_text(&stdout)),
        HeadlessOutput::CodexJsonl => parse_codex_jsonl(&stdout).map_err(AppError::Agent),
    }
}

/// 执行一次 headless 翻译 turn。
#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_headless_turn(
    target: &ExecTarget,
    cwd: &str,
    agent: &AgentConfig,
    profile: &'static HeadlessProfile,
    model_id: Option<&str>,
    prompt: &str,
    cancel_rx: oneshot::Receiver<()>,
    timeout: Duration,
) -> Result<String, AppError> {
    let program = if agent.command.trim().is_empty() {
        profile.key
    } else {
        agent.command.trim()
    };
    let base_env = agent.resolved_chat_env().map_err(AppError::InvalidInput)?;
    let env_owned = build_headless_env(&base_env);
    let env_refs: Vec<(&str, &str)> = env_owned
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let args_owned = super::profile::build_headless_args(profile, model_id);
    let args_refs: Vec<&str> = args_owned.iter().map(String::as_str).collect();

    let timed_out = Arc::new(AtomicBool::new(false));
    let timed_out_for_cancel = Arc::clone(&timed_out);
    let cancel = async move {
        tokio::select! {
            _ = cancel_rx => {}
            _ = tokio::time::sleep(timeout) => {
                timed_out_for_cancel.store(true, Ordering::SeqCst);
            }
        }
    };

    let spec = exec::SpawnSpec::new()
        .with_cwd(Some(cwd))
        .with_env(&env_refs)
        .kill_tree();
    let result =
        exec::run_stdin_cancellable(target, program, &args_refs, spec, prompt.as_bytes(), cancel)
            .await;

    match result {
        Ok(output) => interpret_headless_output(profile, &output, program),
        Err(ExecError::Killed) => Err(aborted_error(timed_out.load(Ordering::SeqCst))),
        Err(err) => Err(AppError::Agent(format!("{program} 执行失败: {err}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::chat::translation::profile::profile_for_command_or_id;

    #[test]
    fn env_strips_session_identity_and_injects_silent_flag() {
        let mut base = std::collections::BTreeMap::new();
        base.insert("NEEKO_SESSION_ID".into(), "ac_stale".into());
        base.insert("NEEKO_HOOK_SILENT".into(), "0".into());
        base.insert("OPENCODE_API_KEY".into(), "secret".into());
        let env = build_headless_env(&base);
        assert!(env.iter().all(|(k, _)| k != "NEEKO_SESSION_ID"));
        assert!(env
            .iter()
            .any(|(k, v)| k == "NEEKO_HOOK_SILENT" && v == "1"));
        assert!(env
            .iter()
            .any(|(k, v)| k == "OPENCODE_API_KEY" && v == "secret"));
        assert_eq!(
            env.iter().filter(|(k, _)| k == "NEEKO_HOOK_SILENT").count(),
            1
        );
    }

    #[test]
    fn interprets_plain_text_and_codex_jsonl_outputs() {
        let claude = profile_for_command_or_id("claude", "").unwrap();
        let out = ExecOutput {
            stdout: b"```json\n[\"a\"]\n```\n".to_vec(),
            stderr: vec![],
            exit_code: 0,
        };
        assert_eq!(
            interpret_headless_output(claude, &out, "claude").unwrap(),
            "[\"a\"]"
        );

        let codex = profile_for_command_or_id("codex", "").unwrap();
        let out = ExecOutput {
            stdout:
                br#"{"type":"item.completed","item":{"type":"agent_message","text":"[\"b\"]"}}"#
                    .to_vec(),
            stderr: vec![],
            exit_code: 0,
        };
        assert_eq!(
            interpret_headless_output(codex, &out, "codex").unwrap(),
            "[\"b\"]"
        );
    }

    #[test]
    fn nonzero_exit_maps_to_agent_error_with_stderr_tail() {
        let claude = profile_for_command_or_id("claude", "").unwrap();
        let out = ExecOutput {
            stdout: vec![],
            stderr: b"boom\nline".to_vec(),
            exit_code: 2,
        };
        let err = interpret_headless_output(claude, &out, "claude").unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("claude exited 2"), "{msg}");
        assert!(msg.contains("boom line"), "{msg}");
    }
}
