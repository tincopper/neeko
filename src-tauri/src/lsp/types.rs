use serde::{Deserialize, Serialize};

use crate::AppError;

// ── LSP Event Constants ─────────────────────────────────────────────────
// Single source of truth for all LSP-related event names emitted to the frontend.
//
// **事件名是协议常量，身份随载荷走**（红线 5）：项目路径由用户/操作系统决定，字母表
// 无界（空格 / `.` / `\` / `$` …），而 Tauri 2 只接受 `[alnum - / : _]`。把路径拼进
// 名字会让订阅在「项目名含特殊符号」时**整体失效**（`Event name must include only
// alphanumeric characters, -, /, : and _`）。因此这四个名字里不含任何插值，
// 跨项目路由由载荷的 `projectPath` 字段承担（前端唯一收口：`lspEventStream.ts`）。

/// LSP 诊断推送事件：`lsp-diagnostics`（载荷 `{ projectPath, uri, diagnostics, version }`）。
pub const LSP_DIAG_EVENT: &str = "lsp-diagnostics";

/// LSP work-done 进度事件：`lsp-progress`
/// （载荷 `{ projectPath, languageId, token, kind, message, percentage }`）。
pub const LSP_PROGRESS_EVENT: &str = "lsp-progress";

/// 服务端 `workspace/applyEdit` 请示的转发事件：`lsp-apply-edit`。
/// The server asks the client to apply a WorkspaceEdit; we hand it to the
/// editor instead of answering MethodNotFound（载荷 `{ projectPath, languageId, edit }`，
/// `edit` 为原始 `WorkspaceEdit`，后端不解析）。
pub const LSP_APPLY_EDIT_EVENT: &str = "lsp-apply-edit";

/// LSP 会话生命周期事件：`lsp-session`
/// （载荷 `{ projectPath, languageId, status, message, progressPct }`）。
pub const LSP_SESSION_EVENT: &str = "lsp-session";

/// Auto-install progress event: `lsp-install-progress`
/// (frontend mirror: `src/shared/events.ts` `LSP_INSTALL_PROGRESS_EVENT`).
pub const LSP_INSTALL_PROGRESS_EVENT: &str = "lsp-install-progress";

/// LSP session lifecycle events.
pub mod session_events {
    /// Server process is starting.
    pub const STARTING: &str = "starting";
    /// Server is ready to accept requests.
    pub const READY: &str = "ready";
    /// An error occurred (carries message).
    pub const ERROR: &str = "error";
    /// Session has been stopped.
    pub const STOPPED: &str = "stopped";
}

/// LSP profile detection event name.
pub const LSP_PROFILE_EVENT: &str = "lsp-project-profile";

/// Maximum size (in bytes) for auto-opened documents via IPC.
pub const MAX_AUTO_OPEN_FILE_SIZE: usize = 2 * 1024 * 1024; // 2 MB

/// 单次 IPC **响应体**的字节上限（红线 4）。
///
/// 口径与 `common::git::parsers::DIFF_PAYLOAD_MAX_BYTES` 同族：宁可让一次超大查询
/// 明确失败，也不把无界 JSON 丢进 Tauri IPC（`textDocument/references` 在大仓返回
/// 上万条 Location ≈ 数 MB，`documentSymbol` / 带 documentation 的 completion 同理）。
/// 消费点：`commands::lsp_request` 与 `commands::lsp_transport`。
pub const LSP_RESPONSE_MAX_BYTES: usize = 2 * 1024 * 1024; // 2 MiB

/// 校验一次 IPC 响应体的字节数是否在预算内（红线 4）。
///
/// **超限直接失败，不截断**：截断的 JSON 会让前端解析出半个结果（例如 references
/// 只剩一部分位置，用户以为仓库里只有这些引用），比一条能自解释的错误更难诊断。
/// 文案含实际字节数、method、预算值与收窄建议 —— 用户/AI 才能直接采取行动。
pub(crate) fn enforce_response_bytes(method: &str, bytes: usize) -> Result<(), AppError> {
    let budget = LSP_RESPONSE_MAX_BYTES;
    if bytes <= budget {
        return Ok(());
    }
    Err(AppError::Lsp(format!(
        "LSP response for {method} is {bytes} bytes, over the {budget}-byte \
         IPC budget; narrow the request (references: scope the query to fewer files or a \
         smaller range; documentSymbol: query a single file; workspace/symbol: use a more \
         specific query). The payload was not truncated."
    )))
}

/// Serializable LSP session info for the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspSessionInfo {
    /// Language identifier (e.g. "rust", "go").
    pub language_id: String,
    /// Project filesystem path.
    pub project_path: String,
    /// Server binary name (e.g. "rust-analyzer").
    pub server_name: String,
    /// Session status string (starting, ready, error).
    pub status: String,
    /// Optional human-readable status message.
    pub status_message: Option<String>,
    /// Optional progress percentage.
    pub progress_pct: Option<u32>,
}

/// Runtime metadata for a language server (submenu footer).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LspServerInfo {
    /// Parsed version string (e.g. "1.97.1").
    pub version: String,
    /// Short commit hash when available.
    pub commit: String,
    /// Build / release date when available (YYYY-MM-DD).
    pub build_date: String,
    /// Process RSS in megabytes (snapshot at request time).
    pub memory_mb: f64,
    /// 最近一次启动尝试的终态（`None` = 该键从未尝试过）。证据宿主是身份键
    /// （`attempt_diagnostics`），不随进程存活与否变化。
    #[serde(default)]
    pub outcome: Option<LspAttemptOutcome>,
}

/// 一次 LSP 启动尝试的终态记录（前端「View logs」与子菜单的数据源之一）。
///
/// 失败原因**已内联证据尾部**；`status` 与 `LspSessionStatus::as_str()` 同词表
/// （`ready` | `error`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LspAttemptOutcome {
    /// 与 `LspSessionStatus::as_str()` 同词表：`ready` | `error`。
    pub status: String,
    /// 失败原因（含 stderr 尾部 / 插件安装提示）。
    pub message: Option<String>,
    /// 终态时刻（与日志条目同一时间源）。
    pub finished_at: String,
}

/// One stderr / log line captured from an LSP server process.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LspServerLogEntry {
    /// ISO-8601 timestamp.
    pub timestamp: String,
    /// Log level: debug | info | warn | error.
    pub level: String,
    /// Raw log message line.
    pub message: String,
    /// 证据来源域（[`LogSource`]）。**由写入方声明**，不从文本反推。
    ///
    /// 缺省 = `protocol`：既有写入点（探针 / 装配 / 安装）都是协议层事实，
    /// 旧载荷无此字段时反序列化不得失败（`#[serde(default)]`）。
    #[serde(default)]
    pub source: LogSource,
}

/// 日志条目的来源域：**服务器的自评严重度（`level`）不是对用户的严重度**。
///
/// 事故（2026-12-08）：jdtls 把 Eclipse/m2e 的内部异常（如 Java Model code 964）
/// 经 `window/logMessage` 以 `MessageType.Error` 发出，`level` 映射成 `error` 后
/// 与「服务器起不来」在面板里长得一模一样 —— 用户无法从文本判断该不该管。
///
/// 域是**与 `level` 正交**的第二维：`level` 保留服务器自评严重度，域表达「这行是谁说的」。
/// 禁止用「降级 level」实现折叠 —— 那会让证据在按 level 过滤时消失。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LogSource {
    /// 启动 / 握手 / 退出 / 重启预算 / 安装等**客户端可操作**的生命周期事实。
    Lifecycle,
    /// JSON-RPC 协议层事实（默认：既有写入点大多属此类）。
    #[default]
    Protocol,
    /// 服务器自身的内部诊断（Eclipse/m2e 异常、反编译引擎噪音、`window/logMessage`）。
    ServerInternal,
}

impl LspServerInfo {
    /// Empty / unknown metadata used when version parse or process lookup fails.
    #[must_use]
    pub const fn unknown() -> Self {
        Self {
            version: String::new(),
            commit: String::new(),
            build_date: String::new(),
            memory_mb: 0.0,
            outcome: None,
        }
    }
}

/// 服务器自述的导航相关能力（**布尔投影**，不是原始 capabilities）。
///
/// 为什么只回布尔：UI 只需要门控（gutter 图标 / 层次视图可用性），而 LSP 能力字段是
/// 未归一的 `boolean | { … }` 联合形态 —— 把原始 JSON 交给 UI 层等于让每个消费侧各自
/// 再写一遍「true 或对象都算支持」。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspServerNavigationCapabilities {
    /// `implementationProvider` 支持（`textDocument/implementation`）。
    pub implementation: bool,
    /// `typeHierarchyProvider` 支持（层次视图，本期只做门控）。
    pub type_hierarchy: bool,
}

impl LspServerNavigationCapabilities {
    /// 从 `initialize` 响应做布尔投影。
    ///
    /// **入参是完整的 initialize 结果，不是它的 `capabilities` 字段**：
    /// `parse_initialize_response` 存的就是 `resp.result`（形如
    /// `{ "capabilities": { … }, "serverInfo": { … } }`）。这里显式下钻一层，
    /// 同时接受已经展开的形态 —— 2026-12-05 实测：只在顶层找 `implementationProvider`
    /// 恒为 `false`（gopls 明明自述 true），lens 因此永远不注册。
    ///
    /// 判据：`true` 或对象形态（服务器可附带 `workDoneProgress` 等选项）都算支持；
    /// 缺失 / `false` / 其它形态一律不支持。键名按规范逐字取，**不认别名**。
    #[must_use]
    pub fn from_server_capabilities(initialize_result: &serde_json::Value) -> Self {
        let caps = initialize_result
            .get("capabilities")
            .filter(|value| value.is_object())
            .unwrap_or(initialize_result);
        Self {
            implementation: is_supported(caps, "implementationProvider"),
            type_hierarchy: is_supported(caps, "typeHierarchyProvider"),
        }
    }
}

/// 该键的形态为 `true` 或对象即视为支持（见 [`LspServerNavigationCapabilities`]）。
fn is_supported(caps: &serde_json::Value, key: &str) -> bool {
    matches!(
        caps.get(key),
        Some(serde_json::Value::Bool(true)) | Some(serde_json::Value::Object(_))
    )
}

/// Split `"name (commit date)"` → `("commit date", "name")`.
///
/// Returns `None` when there is no well-formed trailing/parenthetical group, so the
/// caller keeps its line-derived fallback instead of branching three levels deep.
fn split_parenthetical(text: &str) -> Option<(&str, &str)> {
    let open = text.rfind('(')?;
    let close = text[open..].find(')')?;
    Some((text[open + 1..open + close].trim(), text[..open].trim()))
}

/// Best-effort parse of language-server version-probe stdout/stderr.
///
/// Handles common shapes:
/// - `rust-analyzer 1.97.1 (8bab26f4 2026-07-14)`
/// - `golang.org/x/tools/gopls v0.16.1`（`gopls version` 子命令输出）
/// - `Version 5.4.2`
/// - `go version go1.26.4 darwin/arm64`（gopls 的探测目标是 Go 工具链，见
///   `plugin/builtins/go.rs`；保留 `go` 前缀，让「server 版本」栏里一眼看出
///   这是工具链而非服务器自身版本）
#[must_use]
pub fn parse_server_version_output(output: &str) -> LspServerInfo {
    let line = output
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();

    if line.is_empty() {
        return LspServerInfo::unknown();
    }

    let mut version = String::new();
    let mut commit = String::new();
    let mut build_date = String::new();

    // Go 工具链探测输出：`go version go1.26.4 darwin/arm64`。通用 semver 提取会把
    // `go1.26.4` 当成普通 token 并剥掉 `go` 前缀 —— 这会让「server 版本」栏显示
    // `1.26.4`，与 gopls 自身版本号无法区分。保留完整 token（含 `go` 前缀）。
    if let Some(rest) = line.strip_prefix("go version ") {
        if let Some(token) = rest.split_whitespace().next() {
            if token.len() > 2
                && token.starts_with("go")
                && token[2..]
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_digit())
            {
                return LspServerInfo {
                    version: token.to_string(),
                    ..LspServerInfo::unknown()
                };
            }
        }
    }

    // Prefer parenthetical: (commit date) or (commit)
    if let Some((inner, before)) = split_parenthetical(&line) {
        let parts: Vec<&str> = inner.split_whitespace().collect();
        // The parenthetical opens with the short commit hash (when present).
        if let Some(first) = parts.first().filter(|f| !f.is_empty()) {
            commit = (*first).to_string();
        }
        if let Some(date) = parts.get(1).filter(|d| d.len() >= 8 && d.contains('-')) {
            build_date = (*date).to_string();
        }
        // version is last token before '('
        version = extract_version_token(before).unwrap_or_else(|| before.to_string());
    }

    if version.is_empty() {
        version = extract_version_token(&line).unwrap_or_else(|| line.clone());
    }

    // Strip leading 'v'
    if version.starts_with('v') || version.starts_with('V') {
        let rest = &version[1..];
        if rest.starts_with(|c: char| c.is_ascii_digit()) {
            version = rest.to_string();
        }
    }

    LspServerInfo {
        version,
        commit,
        build_date,
        memory_mb: 0.0,
        outcome: None,
    }
}

fn extract_version_token(s: &str) -> Option<String> {
    // Find a token that looks like a semver (optionally prefixed with v)
    for token in s.split_whitespace().rev() {
        let t = token.trim_matches(|c: char| c == ',' || c == ';');
        let bare = t
            .strip_prefix('v')
            .or_else(|| t.strip_prefix('V'))
            .unwrap_or(t);
        if bare.chars().next().is_some_and(|c| c.is_ascii_digit()) && bare.contains('.') {
            return Some(bare.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 事件名是对外协议（前端 `src/shared/events.ts` 镜像）。
    /// 值一旦漂移，前端 `listen` 会**静默失联** —— 历史上 `LSP_PROGRESS_EVENT`
    /// 就曾写成 `lsp-project-`（与实际 emit 的 `lsp-progress` 不符）。这里钉死线上格式。
    /// 四个名字都**不含插值**：身份走载荷 `projectPath`（路径字母表无界，Tauri 事件名
    /// 只接受 `[alnum - / : _]`）。
    #[test]
    fn event_names_match_frontend_mirror() {
        assert_eq!(LSP_DIAG_EVENT, "lsp-diagnostics");
        assert_eq!(LSP_PROGRESS_EVENT, "lsp-progress");
        assert_eq!(LSP_SESSION_EVENT, "lsp-session");
        assert_eq!(LSP_APPLY_EDIT_EVENT, "lsp-apply-edit");
        assert_eq!(LSP_INSTALL_PROGRESS_EVENT, "lsp-install-progress");
        assert_eq!(LSP_PROFILE_EVENT, "lsp-project-profile");
    }

    /// 服务器能力只做**布尔投影**（design §3.2）：`true` 与对象形态都算支持，缺失/`false`
    /// 算不支持。两种形态都要钉，因为消费侧（gutter / 层次视图门控）只认布尔。
    #[test]
    fn navigation_capabilities_project_true_and_object_forms_to_true() {
        let caps = serde_json::json!({
            "implementationProvider": true,
            "typeHierarchyProvider": { "workDoneProgress": false },
        });
        let projected = LspServerNavigationCapabilities::from_server_capabilities(&caps);
        assert!(projected.implementation, "true 形态算支持");
        assert!(
            projected.type_hierarchy,
            "对象形态（服务器附带 options）也算支持"
        );
    }

    /// **真实形态**：`initialize` 结果是 `{ capabilities: {…}, serverInfo }` ——
    /// 必须在 `capabilities` 下找键（2026-12-05 事故：只在顶层找，gopls 恒判不支持）。
    #[test]
    fn navigation_capabilities_unwrap_the_initialize_result() {
        let initialize_result = serde_json::json!({
            "capabilities": {
                "implementationProvider": true,
                "typeHierarchyProvider": { "workDoneProgress": true },
            },
            "serverInfo": { "name": "gopls", "version": "v0.23.0" },
        });
        let projected =
            LspServerNavigationCapabilities::from_server_capabilities(&initialize_result);
        assert!(
            projected.implementation,
            "initialize 结果必须下钻 capabilities"
        );
        assert!(projected.type_hierarchy);
    }

    /// 非规范键名不参与判定（缺失 / `false` / 未知键一律不支持）。
    #[test]
    fn navigation_capabilities_default_to_false_and_ignore_unknown_keys() {
        // 复数形态不是规范字段，也不是任何实测来源 —— 不得凭它点亮门控。
        let unknown = serde_json::json!({ "implementationsProvider": true });
        assert_eq!(
            LspServerNavigationCapabilities::from_server_capabilities(&unknown),
            LspServerNavigationCapabilities::default()
        );

        let disabled = serde_json::json!({
            "implementationProvider": false,
            "typeHierarchyProvider": null,
        });
        let projected = LspServerNavigationCapabilities::from_server_capabilities(&disabled);
        assert_eq!(projected, LspServerNavigationCapabilities::default());
        assert_eq!(
            LspServerNavigationCapabilities::from_server_capabilities(&serde_json::json!({})),
            LspServerNavigationCapabilities::default()
        );
    }

    /// 线格式（前端 `LspServerNavigationCapabilitiesDto` 逐字对应）：camelCase 键名。
    #[test]
    fn navigation_capabilities_serialize_as_camel_case_booleans() {
        let value = serde_json::to_value(LspServerNavigationCapabilities {
            implementation: true,
            type_hierarchy: false,
        })
        .expect("serialize");
        assert_eq!(
            value,
            serde_json::json!({ "implementation": true, "typeHierarchy": false })
        );
    }

    #[test]
    fn parse_rust_analyzer_version() {
        let info = parse_server_version_output("rust-analyzer 1.97.1 (8bab26f4 2026-07-14)\n");
        assert_eq!(info.version, "1.97.1");
        assert_eq!(info.commit, "8bab26f4");
        assert_eq!(info.build_date, "2026-07-14");
    }

    #[test]
    fn parse_gopls_version() {
        let info = parse_server_version_output("golang.org/x/tools/gopls v0.16.1\n");
        assert_eq!(info.version, "0.16.1");
        assert!(info.commit.is_empty());
    }

    /// gopls 的探测目标是 Go 工具链（`go version`，见 `plugin/builtins/go.rs`）。
    /// 保留 `go` 前缀：工具链版本与服务器版本是两个东西，混用会误导诊断。
    #[test]
    fn parse_go_toolchain_version() {
        let info = parse_server_version_output("go version go1.26.4 darwin/arm64\n");
        assert_eq!(info.version, "go1.26.4");
        assert!(info.commit.is_empty());
        assert!(info.build_date.is_empty());
    }

    /// 非 `go version` 开头的行不走工具链分支（其它形态不受影响）。
    #[test]
    fn parse_version_go_prefix_lookalike_still_semver() {
        // 服务器自身叫 "gopherls" 之类的行不得被误判。
        let info = parse_server_version_output("gopherls --version 1.2.3\n");
        assert_eq!(info.version, "1.2.3");
    }

    #[test]
    fn parse_version_keyword() {
        let info = parse_server_version_output("Version 5.4.2\n");
        assert_eq!(info.version, "5.4.2");
    }

    #[test]
    fn server_info_serializes_camel_case() {
        let info = LspServerInfo {
            version: "1.0.0".into(),
            commit: "abc".into(),
            build_date: "2026-01-01".into(),
            memory_mb: 12.5,
            outcome: Some(LspAttemptOutcome {
                status: "error".into(),
                message: Some("boom".into()),
                finished_at: "123".into(),
            }),
        };
        let v = serde_json::to_value(&info).unwrap();
        assert_eq!(v["version"], "1.0.0");
        assert_eq!(v["buildDate"], "2026-01-01");
        assert_eq!(v["memoryMb"], 12.5);
        assert_eq!(v["commit"], "abc");
        // outcome 是可选增量字段：序列化 camelCase，缺省（None）时不出现。
        assert_eq!(v["outcome"]["status"], "error");
        assert_eq!(v["outcome"]["message"], "boom");
        assert_eq!(v["outcome"]["finishedAt"], "123");
        let without: LspServerInfo = serde_json::from_value(serde_json::json!({
            "version": "1.0.0",
            "commit": "",
            "buildDate": "",
            "memoryMb": 0.0,
        }))
        .unwrap();
        assert!(without.outcome.is_none(), "缺字段必须回落 None（向后兼容）");
    }

    #[test]
    fn log_entry_serializes_camel_case() {
        let entry = LspServerLogEntry {
            timestamp: "2026-07-29T00:00:00Z".into(),
            level: "warn".into(),
            message: "hello".into(),
            source: LogSource::Protocol,
        };
        let v = serde_json::to_value(&entry).unwrap();
        assert_eq!(v["timestamp"], "2026-07-29T00:00:00Z");
        assert_eq!(v["level"], "warn");
        assert_eq!(v["message"], "hello");
        assert_eq!(v["source"], "protocol");
    }

    /// AC1（向后兼容）：旧载荷无 `source` 字段时反序列化必须成功，并取缺省域。
    ///
    /// 缺省值定为 `protocol` 而非「未知」：既有写入点（探针 / 装配 / 安装）都是协议层
    /// 事实，缺字段的老数据按同一语义读回才不会凭空多出一类「未知」条目。
    #[test]
    fn log_entry_without_source_deserializes_to_protocol() {
        let legacy = serde_json::json!({
            "timestamp": "2026-07-29T00:00:00Z",
            "level": "error",
            "message": "legacy line"
        });
        let entry: LspServerLogEntry =
            serde_json::from_value(legacy).expect("旧载荷缺 source 不得反序列化失败");
        assert_eq!(entry.source, LogSource::Protocol);
    }

    /// 三个域必须各自有稳定的线上词表（前端按它折叠；改名即破坏契约）。
    #[test]
    fn log_source_wire_names_are_stable() {
        for (source, wire) in [
            (LogSource::Lifecycle, "lifecycle"),
            (LogSource::Protocol, "protocol"),
            (LogSource::ServerInternal, "server-internal"),
        ] {
            assert_eq!(
                serde_json::to_value(source).unwrap(),
                serde_json::json!(wire),
                "来源域的线上名是跨端契约"
            );
        }
    }

    /// LSP spec 3.17：`Diagnostic.code` 为 number|string。三态序列化往返：
    /// string（如 gopls 的 "UndeclaredName"）/ number（如 tsserver 的 2339）/
    /// 缺失（`#[serde(default)]`）都不得报错或丢失。
    #[test]
    fn diagnostic_code_roundtrips_string_number_and_missing() {
        let base = serde_json::json!({
            "range": {
                "start": { "line": 55, "character": 12 },
                "end": { "line": 55, "character": 15 }
            },
            "severity": 1,
            "message": "undefined: fmt",
            "source": "compiler"
        });

        // string code 往返
        let mut with_str = base.clone();
        with_str["code"] = serde_json::json!("UndeclaredName");
        let d: LspDiagnostic = serde_json::from_value(with_str).unwrap();
        assert_eq!(
            d.code.as_ref().and_then(serde_json::Value::as_str),
            Some("UndeclaredName")
        );
        assert_eq!(serde_json::to_value(&d).unwrap()["code"], "UndeclaredName");

        // number code 往返
        let mut with_num = base.clone();
        with_num["code"] = serde_json::json!(1234);
        let d: LspDiagnostic = serde_json::from_value(with_num).unwrap();
        assert_eq!(
            d.code.as_ref().and_then(serde_json::Value::as_i64),
            Some(1234)
        );
        assert_eq!(serde_json::to_value(&d).unwrap()["code"], 1234);

        // 缺失 → None（serde default），不报错
        let without: LspDiagnostic = serde_json::from_value(base).unwrap();
        assert!(without.code.is_none());
    }

    // ── IPC 响应字节预算（红线 4）──────────────────────────────────────

    /// 测试内复述预算值，**刻意不引用**该常量名（目标仓库判据要求常量名只出现在
    /// 「定义 + 唯一执行点」）：这里复述数值同样能把边界钉死 —— 预算改大改小都会
    /// 让本用例变红。
    const BUDGET_BYTES: usize = 2 * 1024 * 1024;

    /// 超预算必须**失败**（不是截断）：截断的 JSON 前端解析出半个结果，比失败更难诊断。
    /// 文案必须自解释：字节数 + method + 预算 + 收窄建议。
    #[test]
    fn response_budget_rejects_oversized_payload() {
        let method = "textDocument/references";
        let err = enforce_response_bytes(method, BUDGET_BYTES + 1)
            .expect_err("超预算响应必须被拒绝，不得交给 IPC");
        let text = err.to_string();
        assert!(
            text.contains(&format!("{}", BUDGET_BYTES + 1)),
            "文案必须含实际字节数（否则用户无法判断超了多少）: {text}"
        );
        assert!(text.contains(method), "文案必须含触发超限的 method: {text}");
        assert!(
            text.contains(&BUDGET_BYTES.to_string()),
            "文案必须含预算值: {text}"
        );
        assert!(
            text.to_lowercase().contains("narrow"),
            "文案必须给出收窄建议（references 限范围 / documentSymbol 单文件）: {text}"
        );
    }

    /// 预算边界：恰好等于预算必须放行（上限是「不超过」，不是「小于」）。
    #[test]
    fn response_budget_accepts_payload_at_and_below_budget() {
        assert!(enforce_response_bytes("textDocument/documentSymbol", 0).is_ok());
        assert!(enforce_response_bytes("textDocument/hover", 64).is_ok());
        assert!(
            enforce_response_bytes("textDocument/documentSymbol", BUDGET_BYTES).is_ok(),
            "恰好 2 MiB 必须放行"
        );
    }
}

/// A single diagnostic item, serializable for Tauri IPC.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspDiagnostic {
    /// Range of the diagnostic.
    pub range: LspRange,
    /// Severity level (1=error, 2=warning, 3=info, 4=hint).
    pub severity: Option<i64>,
    /// Diagnostic message.
    pub message: String,
    /// Source of the diagnostic (e.g. "rustc").
    pub source: Option<String>,
    /// LSP spec 3.17 `Diagnostic.code`（number|string，如 gopls 的
    /// "UndeclaredName" 或 tsserver 的 2339）。多数服务器缺失该字段 → default。
    #[serde(default)]
    pub code: Option<serde_json::Value>,
}

/// A range in a text document (0-based).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspRange {
    /// Start position (inclusive).
    pub start: LspPosition,
    /// End position (inclusive).
    pub end: LspPosition,
}

/// A position in a text document (0-based line and character).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspPosition {
    /// Line number (0-based).
    pub line: u32,
    /// Character offset (0-based).
    pub character: u32,
}

/// A location result (go-to-definition, references, etc.).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspLocation {
    /// Document URI.
    pub uri: String,
    /// Range in the document.
    pub range: LspRange,
}

/// Hover result content.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspHoverResult {
    /// Hover content items (plain text or markup).
    pub contents: Vec<LspMarkupContent>,
    /// Optional range for the hover.
    pub range: Option<LspRange>,
}

/// Markup content from an LSP hover response (plain text or structured markup).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum LspMarkupContent {
    /// Plain text content.
    Plain(String),
    /// Structured markup content with a kind (e.g. "markdown").
    Markup {
        /// Content format kind (e.g. "markdown").
        kind: String,
        /// The markup value string.
        value: String,
    },
}

/// Completion item from LSP.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LspCompletionItem {
    /// Completion label displayed to the user.
    pub label: String,
    /// Completion kind (method, function, variable, etc.).
    pub kind: Option<i64>,
    /// Additional detail text.
    pub detail: Option<String>,
    /// Text to insert when selected.
    pub insert_text: Option<String>,
}

// Re-export commonly used event constants
pub use self::session_events::*;
