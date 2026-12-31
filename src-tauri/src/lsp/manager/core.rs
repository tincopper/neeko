//! `LspManager`：类型定义、构造与全模块共享的常量 / 纯函数。
//!

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::common::runtime::AppRuntime;
use crate::lsp::attempt_diagnostics::AttemptDiagnosticsStore;
use crate::lsp::creation_failure::CreationFailureCache;
use crate::lsp::diag_bus::DiagnosticBus;
use crate::lsp::plugin_manager::LspPluginManager;
use crate::lsp::session::LOG_ENTRY_JSON_MAX_BYTES;
use crate::lsp::session_factory::{IpcSessionFactory, SessionFactory};
use crate::lsp::session_store::LspSessionStore;
use crate::AppError;

/// Maximum restart attempts before giving up on a session.
pub(crate) const MAX_RESTART_COUNT: u32 = 5;
/// Base delay for exponential backoff (ms).
pub(super) const RESTART_BASE_DELAY_MS: u64 = 500;
/// Default: after a project is deactivated, wait this long before closing sessions.
pub(super) const DEFAULT_DEACTIVATE_STOP_SECS: u64 = 30 * 60;

/// 应用退出时关闭全部 LSP 会话的**总**预算（各会话共享）。
///
/// 退出不能被 `N × 2 × grace` 拖住（jdtls 单语言就 20s）；同时不能回到「直接硬杀」
/// （那正是 workspace 快照被截断的成因）。这个值是两者之间的取舍：先让服务器收尾，
/// 超预算的部分逐会话兜底 kill。
pub(super) const APP_QUIT_GRACE_BUDGET: Duration = Duration::from_secs(3);

/// 请求失败后允许对会话做的事 —— 区分**用户意图请求**与**观察请求**。
///
/// 拆成策略而不是再挂一个 bool：`is_probe` 已经表示"单飞桶语义"，两者正交，
/// 两个 bool 并列会让调用点无法自解释。新增调用场景时扩展本枚举即可（开闭）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RequestPolicy {
    /// 用户意图请求（导航 / 补全 / 定义…）：失败即重启会话后重试（既有行为）。
    RestartOnFailure,
    /// 观察请求（能力探测…）：失败只报错，**不重启、不新建**会话。
    Never,
}

/// Compute the restart delay with exponential backoff.
pub(crate) const fn compute_restart_delay(attempt: u32, base_ms: u64) -> Duration {
    Duration::from_millis(base_ms * 2_u64.saturating_pow(attempt))
}

/// Whether a session should be restarted based on current attempt count.
#[must_use]
pub const fn should_restart(current_count: u32, max_count: u32) -> bool {
    current_count < max_count
}

pub(crate) fn session_key(project_path: &str, language_id: &str) -> String {
    format!("{}:{}", project_path, language_id)
}

/// 冷却缓存里存什么文案：必须是「能原样重新包回 `AppError::Lsp` 的那段」。
///
/// `Lsp` 取内层 —— 存 Display 形式会得到 `LSP error: LSP error: …`（双重前缀），
/// 用户看到的 chip 文案就与第一次尝试不一致了（R5 要求逐字相同）。其余变体保留
/// Display：种类前缀（`Not found: …`）是信息，不是噪声。
pub(super) fn creation_failure_message(error: &AppError) -> String {
    match error {
        AppError::Lsp(message) => message.clone(),
        other => other.to_string(),
    }
}

/// 单次 `lsp_get_server_logs` 的 **JSON 字节预算**（红线 4：序列化结果 ≤ 2MB）。
///
/// 条数上限（默认 500）**不能替代**字节上限：控制字符 JSON 转义最长 6×
/// （`\x01` → `\u0001`），一条 4KB 的行最坏可放大到 ~25KB —— 只有按真实序列化
/// 长度计账才守得住（口径与 [`crate::common::git::parsers::DIFF_PAYLOAD_MAX_BYTES`]
/// 一致：1.5MB 预算，给命令封装留 0.5MB 余量）。超预算时丢弃**更旧**的条目；
/// **最新一条无条件纳入**（证据下界），其单条上界见 [`LOG_ENTRY_JSON_MAX_BYTES`]。
pub(crate) const LSP_SERVER_LOGS_MAX_BYTES: usize = 1_500_000;

/// 编译期契约：IPC 预算必须 ≥ 单条最坏形态 —— 否则「最新一条无条件纳入」会让
/// 返回载荷的绝对上界偏离预算（红线 4 的兜底由本断言钉住）。
const _: () = assert!(LSP_SERVER_LOGS_MAX_BYTES >= LOG_ENTRY_JSON_MAX_BYTES);

/// didOpen 归一决策（抽纯函数以便直接单测两条关键路径：重复 didOpen / 版本回退）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DidOpenAction {
    /// 登记表无记录：直接 didOpen。
    PlainOpen,
    /// 登记表已有记录：先补 didClose 再 didOpen。
    ///
    /// `version_regressed`：本次版本**低于**登记版本 —— 真实回退（告警级）；
    /// 相等（编辑器在后端代开后以同版本接管，常见 v0==v0）或更高则非回退
    /// （debug 级记录，不误报）。
    Reopen { version_regressed: bool },
}

/// 由「登记表 previous 版本 + 本次版本」得出 didOpen 归一决策。
#[must_use]
pub(crate) const fn did_open_action(previous: Option<i64>, version: i64) -> DidOpenAction {
    match previous {
        None => DidOpenAction::PlainOpen,
        Some(prev) => DidOpenAction::Reopen {
            version_regressed: version < prev,
        },
    }
}

/// 会话关闭语义：决定要不要向状态栏宣告"该语言的会话就此结束"。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SessionCloseNotice {
    /// 会话结束（用户停止 / 项目停用 / 应用退出）：推 `stopped`。
    Announce,
    /// 会话即将被同 project+language 的新会话**替换**（重启）：静默，且**保留**该键的
    /// 文档登记表与编辑器所有权（`take_session`，见 `take_for_close`）。
    /// 详见 [`LspManager::close_session_for_restart`]。
    Silent,
}

// ── LspManager ──────────────────────────────────────────────────────────

/// Coordinates LSP session lifecycle, plugin management, and project activation.
///
/// Owns an [`LspSessionStore`] for session state and an [`LspPluginManager`]
/// for plugin discovery. Cross-domain operations (e.g., deactivate closing
/// sessions) are orchestrated here.
pub struct LspManager {
    /// Business async executor (never bare `tokio::spawn`).
    pub(super) runtime: Arc<AppRuntime>,
    /// Session lifecycle and document tracking.
    pub(super) session_store: LspSessionStore,
    /// Plugin discovery, registration, and project execution targets.
    pub(super) plugin_manager: LspPluginManager,
    /// Diagnostic event bus for pub/sub.
    pub(super) diag_bus: DiagnosticBus,
    /// Tauri AppHandle for event emission.
    pub(super) app_handle: Mutex<Option<tauri::AppHandle>>,
    /// Session assembly port (DIP): manager orchestrates lifecycle, the port owns
    /// transport/session construction. Swappable in tests to cover failure paths
    /// without a Tauri runtime.
    pub(super) session_factory: Arc<dyn SessionFactory>,
    /// 按身份键承载启动尝试的诊断证据（P1：证据宿主 = 键，不随进程存活与否变化）。
    /// 语义上与 `session_store` 正交：它管「活着的进程」，本 store 管「发生过什么」。
    pub(super) attempt_diag: AttemptDiagnosticsStore,
    /// 创建失败的负缓存（I4）：冷却窗口内同 key 直接返回缓存的错误，
    /// 不做 `check_plugin_installed` / 探测 / spawn。
    pub(super) creation_failures: CreationFailureCache,
    /// Generation counter per project path to cancel pending deactivate timers.
    pub(super) deactivate_gens: Mutex<HashMap<String, u64>>,
    /// Seconds after deactivation before closing sessions (from settings).
    pub(super) deactivate_stop_secs: Mutex<u64>,
    /// Definition-target uris pre-authorized for out-of-root reads (per session).
    pub(super) preauth: Mutex<crate::lsp::preauth::PreauthorizedTargets>,
    /// 外部根快照缓存（子任务 1）：按 (project_path, language_id) 分桶，与 preauth 同生命周期。
    pub(super) external_roots: crate::lsp::external_roots::ExternalRootRegistry,
    /// Per-key creation gates: serialize concurrent `get_or_create_session`
    /// for the same (project, language) so only one slow `LspSession::new`
    /// runs at a time. Lives on the manager rather than the store: the store
    /// owns pure session state (kept API-stable), while creation
    /// serialization is a manager-level orchestration concern. parking_lot
    /// (no poisoning) because the gate is held across the spawn.
    pub(super) creation_locks: parking_lot::Mutex<HashMap<String, Arc<parking_lot::Mutex<()>>>>,
    /// 用户设置覆盖（`config.json` 的 `lsp.serverSettings`，按语言定址）。
    /// 由 `apply_settings_from_json` 从整份 config 填充 —— manager 不自己读配置文件。
    ///
    /// **与设置面板写入的键完全相同**（单一事实源）：面板写 `serverSettings[java]`，
    /// 这里读 `serverSettings[java]`。历史上两处各用一套键（面板写
    /// `includeDecompiledReferences`、这里读 `projectSettings`），结果用户的改动
    /// 永远进不了会话设置 —— 而且没人能通过测试发现，因为两侧都「自洽」。
    pub(super) server_settings: Mutex<serde_json::Value>,
}

impl LspManager {
    /// Create a manager that schedules work on the given business runtime.
    #[must_use]
    pub fn new(runtime: Arc<AppRuntime>) -> Self {
        Self::with_session_factory(runtime, Arc::new(IpcSessionFactory))
    }

    /// Create a manager with an injected session-assembly port.
    ///
    /// 测试据此在不依赖 Tauri 运行时（`tauri::AppHandle` 无法常驻 `#[cfg(test)]`）
    /// 的前提下驱动 `get_or_create_session` 的成功 / 失败路径。
    #[must_use]
    pub(crate) fn with_session_factory(
        runtime: Arc<AppRuntime>,
        session_factory: Arc<dyn SessionFactory>,
    ) -> Self {
        let diag_bus = DiagnosticBus::new();

        Self {
            runtime,
            session_store: LspSessionStore::new(),
            plugin_manager: LspPluginManager::new(),
            diag_bus,
            app_handle: Mutex::new(None),
            session_factory,
            attempt_diag: AttemptDiagnosticsStore::new(),
            creation_failures: CreationFailureCache::new(),
            deactivate_gens: Mutex::new(HashMap::new()),
            deactivate_stop_secs: Mutex::new(DEFAULT_DEACTIVATE_STOP_SECS),
            preauth: Mutex::new(crate::lsp::preauth::PreauthorizedTargets::new()),
            external_roots: crate::lsp::external_roots::ExternalRootRegistry::new(),
            creation_locks: parking_lot::Mutex::new(HashMap::new()),
            server_settings: Mutex::new(serde_json::json!({})),
        }
    }

    /// Convenience constructor for tests / simple call sites.
    #[must_use]
    pub fn new_default() -> Self {
        Self::new(AppRuntime::shared_default())
    }

    /// Business executor used for session spawn / timers (Scheme C).
    pub fn runtime(&self) -> Arc<AppRuntime> {
        Arc::clone(&self.runtime)
    }
}

impl Default for LspManager {
    fn default() -> Self {
        Self::new_default()
    }
}

// ── Tests ──────────────────────────────────────────────────────────────
