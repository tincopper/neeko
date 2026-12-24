//! Headless CLI profile 表与纯函数（argv / 输出清理 / codex JSONL 解析）。

/// headless 输出形态。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HeadlessOutput {
    PlainText,
    CodexJsonl,
}

/// 一个支持「无会话一次性执行」的 CLI 描述。
pub(crate) struct HeadlessProfile {
    pub key: &'static str,
    pub base_args: &'static [&'static str],
    pub model_flag: &'static str,
    /// 需要追加在最后的 stdin prompt 标记（codex 的 `-`）；其余从 stdin 直读。
    pub stdin_marker: Option<&'static str>,
    pub output: HeadlessOutput,
}

const CLAUDE_PROFILE: HeadlessProfile = HeadlessProfile {
    key: "claude",
    base_args: &[
        "-p",
        "--no-session-persistence",
        "--output-format",
        "text",
        "--permission-mode",
        "dontAsk",
        "--disallowedTools",
        "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch",
    ],
    model_flag: "--model",
    stdin_marker: None,
    output: HeadlessOutput::PlainText,
};

const PI_PROFILE: HeadlessProfile = HeadlessProfile {
    key: "pi",
    base_args: &["-p", "--no-session", "--no-tools"],
    model_flag: "--model",
    stdin_marker: None,
    output: HeadlessOutput::PlainText,
};

const CODEX_PROFILE: HeadlessProfile = HeadlessProfile {
    key: "codex",
    base_args: &[
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--color",
        "never",
        "--json",
        "-c",
        "notify=[]",
    ],
    model_flag: "-m",
    stdin_marker: Some("-"),
    output: HeadlessOutput::CodexJsonl,
};

/// 命令 basename（去目录、去 `.exe` / `.cmd` 后缀、小写）。
fn command_basename(command: &str) -> String {
    let trimmed = command.trim();
    let base = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    for suffix in [".exe", ".cmd"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            return stripped.to_string();
        }
    }
    base
}

/// 按命令 basename 或 agent id 查找 headless profile。
///
/// 先看 `command`（权威：用户自定义 id 指向 claude 二进制也能命中），不命中再看 `id`
/// （内置 `claude-code` / `codex` 的 command 可能为空或被覆盖）。
pub(crate) fn profile_for_command_or_id(
    command: &str,
    agent_id: &str,
) -> Option<&'static HeadlessProfile> {
    if !command.trim().is_empty() {
        match command_basename(command).as_str() {
            "claude" => return Some(&CLAUDE_PROFILE),
            "pi" => return Some(&PI_PROFILE),
            "codex" => return Some(&CODEX_PROFILE),
            _ => {}
        }
    }
    match agent_id.trim() {
        "claude-code" => Some(&CLAUDE_PROFILE),
        "pi" => Some(&PI_PROFILE),
        "codex" => Some(&CODEX_PROFILE),
        _ => None,
    }
}

/// 组装最终 argv：base_args →（有模型时）model flag+值 → stdin marker（必须最后）。
pub(crate) fn build_headless_args(
    profile: &HeadlessProfile,
    model_id: Option<&str>,
) -> Vec<String> {
    let mut args: Vec<String> = profile.base_args.iter().map(|s| (*s).to_string()).collect();
    if let Some(model) = model_id.map(str::trim).filter(|m| !m.is_empty()) {
        args.push(profile.model_flag.to_string());
        args.push(model.to_string());
    }
    if let Some(marker) = profile.stdin_marker {
        args.push(marker.to_string());
    }
    args
}

/// 清理模型输出：CRLF 归一为 LF、去首尾空白、去整体包裹的代码围栏（内部空白不动）。
pub(crate) fn clean_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    let trimmed = normalized.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        if let Some(nl) = rest.find('\n') {
            let body = &rest[nl + 1..];
            if let Some(body) = body.strip_suffix("```") {
                return body.trim().to_string();
            }
        }
    }
    trimmed.to_string()
}

/// 解析 codex `--json` 事件流，返回最后一条 `agent_message` 文本。
///
/// `turn.failed` 优先于任何已产出的 `agent_message`：模型在失败前可能已经吐出部分
/// 文本，但那不是完整的合法终态；吞掉失败会让上层把残缺文本当成译文。
pub(crate) fn parse_codex_jsonl(stdout: &str) -> Result<String, String> {
    let mut last_text: Option<String> = None;
    let mut last_error: Option<String> = None;

    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        match value.get("type").and_then(serde_json::Value::as_str) {
            Some("item.completed") => {
                let item = value.get("item");
                let is_agent_message = item
                    .and_then(|i| i.get("type"))
                    .and_then(serde_json::Value::as_str)
                    == Some("agent_message");
                if is_agent_message {
                    if let Some(text) = item
                        .and_then(|i| i.get("text"))
                        .and_then(serde_json::Value::as_str)
                    {
                        if !text.trim().is_empty() {
                            last_text = Some(text.to_string());
                        }
                    }
                }
            }
            Some("turn.failed") => {
                let message = value
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(serde_json::Value::as_str)
                    .filter(|m| !m.trim().is_empty())
                    .unwrap_or("codex turn failed");
                last_error = Some(message.to_string());
            }
            _ => {}
        }
    }

    if let Some(error) = last_error {
        return Err(error);
    }
    if let Some(text) = last_text.as_deref() {
        return Ok(clean_text(text));
    }
    Err("codex 未产出 agent_message".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn claude() -> &'static HeadlessProfile {
        profile_for_command_or_id("claude", "whatever").expect("claude profile")
    }

    #[test]
    fn claude_args_are_sessionless_and_never_bare() {
        let args = build_headless_args(claude(), Some("claude-sonnet"));
        assert_eq!(args[0], "-p");
        assert!(args.contains(&"--no-session-persistence".to_string()));
        assert!(args.contains(&"--output-format".to_string()));
        assert!(args.contains(&"text".to_string()));
        assert!(args.contains(&"--permission-mode".to_string()));
        assert!(args.contains(&"dontAsk".to_string()));
        // 模型 flag + 值在末尾（Claude 无 stdin marker）
        assert_eq!(args[args.len() - 2], "--model");
        assert_eq!(args[args.len() - 1], "claude-sonnet");
        // 禁止 --bare（会禁用 OAuth/keychain）
        assert!(!args.iter().any(|a| a == "--bare"));
    }

    #[test]
    fn pi_args_are_sessionless_and_tool_free() {
        let args = build_headless_args(
            profile_for_command_or_id("/usr/local/bin/pi", "x").unwrap(),
            None,
        );
        assert_eq!(args, vec!["-p", "--no-session", "--no-tools"]);
    }

    #[test]
    fn codex_args_ephemeral_json_and_stdin_marker_last() {
        let profile = profile_for_command_or_id("C:\\Tools\\codex.cmd", "x").unwrap();
        let args = build_headless_args(profile, Some("gpt-5"));
        assert_eq!(args[0], "exec");
        assert!(args.contains(&"--ephemeral".to_string()));
        assert!(args.contains(&"--skip-git-repo-check".to_string()));
        assert!(args.contains(&"--sandbox".to_string()));
        assert!(args.contains(&"read-only".to_string()));
        assert!(args.contains(&"--json".to_string()));
        let c_idx = args.iter().position(|a| a == "-c").unwrap();
        assert_eq!(args[c_idx + 1], "notify=[]");
        let m_idx = args.iter().position(|a| a == "-m").unwrap();
        assert_eq!(args[m_idx + 1], "gpt-5");
        assert_eq!(args.last().map(String::as_str), Some("-"));
    }

    #[test]
    fn blank_model_id_is_not_forwarded() {
        let args = build_headless_args(claude(), Some("   "));
        assert!(!args.iter().any(|a| a == "--model"));
    }

    #[test]
    fn profile_matches_command_basename_then_id_fallback() {
        assert_eq!(
            profile_for_command_or_id("/x/claude.exe", "a").unwrap().key,
            "claude"
        );
        assert_eq!(profile_for_command_or_id("pi", "a").unwrap().key, "pi");
        assert_eq!(
            profile_for_command_or_id("", "claude-code").unwrap().key,
            "claude"
        );
        assert_eq!(profile_for_command_or_id("", "codex").unwrap().key, "codex");
        assert!(profile_for_command_or_id("opencode", "opencode").is_none());
        assert!(profile_for_command_or_id("gemini", "gemini").is_none());
    }

    #[test]
    fn clean_text_normalizes_crlf_and_strips_code_fence() {
        assert_eq!(clean_text("  hello\r\nworld  "), "hello\nworld");
        assert_eq!(clean_text("```json\n[\"a\"]\n```"), "[\"a\"]");
        assert_eq!(clean_text("```\n[ \"a\", \"b\" ]\n```"), "[ \"a\", \"b\" ]");
        assert_eq!(clean_text("a  b"), "a  b");
    }

    #[test]
    fn parse_codex_jsonl_takes_last_agent_message() {
        let stdout = r#"{"type":"thread.started"}
{"type":"item.completed","item":{"type":"reasoning","text":"thinking"}}
{"type":"item.completed","item":{"type":"agent_message","text":"first"}}
{"type":"item.completed","item":{"type":"agent_message","text":"[\"你好\"]"}}
not json at all
{"type":"turn.completed"}
"#;
        assert_eq!(parse_codex_jsonl(stdout).unwrap(), "[\"你好\"]");
    }

    #[test]
    fn parse_codex_jsonl_reports_turn_failed_and_missing_message() {
        let failed = r#"{"type":"turn.failed","error":{"message":"rate limited"}}"#;
        assert_eq!(parse_codex_jsonl(failed).unwrap_err(), "rate limited");
        assert!(parse_codex_jsonl(r#"{"type":"turn.completed"}"#).is_err());
    }

    #[test]
    fn parse_codex_jsonl_failure_wins_over_an_earlier_agent_message() {
        let stdout = r#"{"type":"item.completed","item":{"type":"agent_message","text":"[\"partial\"]"}}
{"type":"turn.failed","error":{"message":"stream interrupted"}}
"#;
        assert_eq!(
            parse_codex_jsonl(stdout).unwrap_err(),
            "stream interrupted",
            "turn.failed 后不得把先前的残缺 agent_message 当成成功结果"
        );
    }

    #[test]
    fn parse_codex_jsonl_without_failure_still_returns_last_agent_message() {
        let stdout = r#"{"type":"item.completed","item":{"type":"agent_message","text":"first"}}
{"type":"item.completed","item":{"type":"agent_message","text":"last"}}
{"type":"turn.completed"}
"#;
        assert_eq!(parse_codex_jsonl(stdout).unwrap(), "last");
    }
}
