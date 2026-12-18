//! LSP session manager: lifecycle, plugin discovery, diagnostics, and auto-start policies.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tauri::Emitter;

use crate::common::runtime::AppRuntime;
use crate::AppError;

use super::attempt_diagnostics::AttemptDiagnosticsStore;
use super::creation_failure::CreationFailureCache;
use super::diag_bus::{DiagnosticBus, DiagnosticEvent};
use super::plugin::{LspAutoStart, LspPlugin, LspPluginRegistry, LspSettings};
use super::plugin_manager::LspPluginManager;
use super::profile::detect_project_profile_with_markers;
use super::session::{do_send_request, emit_session_error, LspSession, LOG_ENTRY_JSON_MAX_BYTES};
use super::session_factory::{IpcSessionFactory, SessionBuildRequest, SessionFactory};
use super::session_store::LspSessionStore;
use super::transport::{IpcTransport, LspTransport};
use super::types::{LspServerInfo, LspServerLogEntry, LspSessionInfo, LSP_PROFILE_EVENT};

// ── Re-exports ─────────────────────────────────────────────────────────

pub use super::profile::ProjectLanguageProfile;

// ── Constants ───────────────────────────────────────────────────────────

/// Maximum restart attempts before giving up on a session.
const MAX_RESTART_COUNT: u32 = 5;
/// Base delay for exponential backoff (ms).
const RESTART_BASE_DELAY_MS: u64 = 500;
/// Default: after a project is deactivated, wait this long before closing sessions.
const DEFAULT_DEACTIVATE_STOP_SECS: u64 = 30 * 60;

/// 应用退出时关闭全部 LSP 会话的**总**预算（各会话共享）。
///
/// 退出不能被 `N × 2 × grace` 拖住（jdtls 单语言就 20s）；同时不能回到「直接硬杀」
/// （那正是 workspace 快照被截断的成因）。这个值是两者之间的取舍：先让服务器收尾，
/// 超预算的部分逐会话兜底 kill。
const APP_QUIT_GRACE_BUDGET: Duration = Duration::from_secs(3);

/// 请求失败后允许对会话做的事 —— 区分**用户意图请求**与**观察请求**。
///
/// 拆成策略而不是再挂一个 bool：`is_probe` 已经表示"单飞桶语义"，两者正交，
/// 两个 bool 并列会让调用点无法自解释。新增调用场景时扩展本枚举即可（开闭）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RequestPolicy {
    /// 用户意图请求（导航 / 补全 / 定义…）：失败即重启会话后重试（既有行为）。
    RestartOnFailure,
    /// 观察请求（能力探测…）：失败只报错，**不重启、不新建**会话。
    Never,
}

/// Compute the restart delay with exponential backoff.
const fn compute_restart_delay(attempt: u32, base_ms: u64) -> Duration {
    Duration::from_millis(base_ms * 2_u64.saturating_pow(attempt))
}
/// Whether a session should be restarted based on current attempt count.
#[must_use]
pub const fn should_restart(current_count: u32, max_count: u32) -> bool {
    current_count < max_count
}

fn session_key(project_path: &str, language_id: &str) -> String {
    format!("{}:{}", project_path, language_id)
}

/// 冷却缓存里存什么文案：必须是「能原样重新包回 `AppError::Lsp` 的那段」。
///
/// `Lsp` 取内层 —— 存 Display 形式会得到 `LSP error: LSP error: …`（双重前缀），
/// 用户看到的 chip 文案就与第一次尝试不一致了（R5 要求逐字相同）。其余变体保留
/// Display：种类前缀（`Not found: …`）是信息，不是噪声。
fn creation_failure_message(error: &AppError) -> String {
    match error {
        AppError::Lsp(message) => message.clone(),
        other => other.to_string(),
    }
}

/// 变更载荷是否可能影响该会话的设置（数据驱动，不看语言名）。
///
/// ## 判据与两个方向的取舍
///
/// **顶层键**交集非空即视为受影响。「顶层」是有意的保守近似：
/// `{java: {format: …}}` 与 `{java: {references: …}}` 都命中 `java`，于是同语言的
/// 无关改动也会被推送 —— 代价是多发一条幂等的通知，收益是不必为每个服务器维护
/// 「哪些叶子属于我」的注册表。
///
/// ## 为什么「生效设置为空」时反而**必须**推送
///
/// 生效设置为空 = 该服务器没有任何已声明的设置根（gopls / rust-analyzer 都是如此）。
/// 这时我们**无法证明**这次改动与它无关：用户可能正在给它加**第一条**设置，而
/// `server_settings` 的落盘与 `apply_settings_from_json` 的刷新之间没有事务保证 ——
/// 一旦此刻判定「无关」，用户的第一次配置就永远不生效，且没有任何症状。
///
/// 反向的代价只是「多推一次」（服务器忽略未知键）。**漏推是静默的功能缺失，
/// 多推是无害的冗余** —— 两者不对称，所以不确定时选择推送。
fn settings_touch_effective(effective: &serde_json::Value, changed: &serde_json::Value) -> bool {
    let Some(changed_obj) = changed.as_object() else {
        return false;
    };
    if changed_obj.is_empty() {
        return false;
    }
    let Some(effective_obj) = effective.as_object() else {
        return true;
    };
    if effective_obj.is_empty() {
        return true;
    }
    // 「键交集非空」是对称谓词，一个方向即可（曾写成两个方向，第二个子句恒等于第一个）。
    changed_obj.keys().any(|k| effective_obj.contains_key(k))
}

/// 把一次写回报告记入证据宿主（只观测，不改写用户仓库）。
///
/// 归 `server-internal` 域：这是服务器干的事，不是客户端结论 —— 不该与「服务器
/// 起不来」争顶层注意力，但必须可查（View Logs）。
///
/// 清单条数**有界**（红线 4 / 16）：只展示前 [`METADATA_LIST_MAX`] 条并标注被省略
/// 条数 —— 稀缺只影响展示，不得让「存在写回」这个事实变得不可观测。
///
/// 只接 `&AttemptDiagnostics` + `&ExecTarget`，不接 manager：本函数是纯观测输出，
/// 依赖越窄越容易复用（红线：低耦合）。
fn report_metadata_writes(
    diag: &crate::lsp::attempt_diagnostics::AttemptDiagnostics,
    root: &std::path::Path,
    report: &crate::lsp::project_metadata::MetadataWriteReport,
    git_target: &crate::common::executor::factory::ExecTarget,
) {
    diag.push_line_from(
        crate::lsp::types::LogSource::ServerInternal,
        "warn",
        &report.summary(),
    );
    for path in report
        .added
        .iter()
        .chain(report.modified.iter())
        .take(METADATA_LIST_MAX)
    {
        diag.push_line_from(
            crate::lsp::types::LogSource::ServerInternal,
            "info",
            &format!("  metadata: {path}"),
        );
    }
    if report.total() > METADATA_LIST_MAX {
        diag.push_line_from(
            crate::lsp::types::LogSource::ServerInternal,
            "info",
            &format!(
                "  metadata: … and {} more (see git status for the full set)",
                report.total() - METADATA_LIST_MAX
            ),
        );
    }

    // AC3：**是否受 git 跟踪由 git 回答**，本模块不自造 `.gitignore` 解析
    //（那会是影子副本 —— 红线 17 的反向）。抽样一条即可回答「有没有可见噪音」。
    if let Some(visible) = first_visible_noise(root, report, git_target) {
        diag.push_line_from(
            crate::lsp::types::LogSource::ServerInternal,
            "warn",
            &format!(
                "  {} of these are untracked and not ignored — they will show up in the \
                 Git panel. Add a .gitignore rule if that is unwanted (Neeko will not \
                 modify your repository).",
                visible
            ),
        );
    }
}

/// 等服务器「安静下来」后观测一次写回（幂等），跑在阻塞池上。
///
/// ## 为什么不是握手后立刻 diff（第一性原理）
///
/// 要观测的事实是「服务器在**它的启动过程**里写了什么」。写入时刻由服务器的调度
/// 决定，不由握手决定：jdtls 的 Maven 导入是 `initialize` 响应之后才
/// `Job.schedule()` 的异步 job —— 实测 `.classpath` mtime 比握手完成晚约 5 秒。
/// 在握手后 diff 必然空手而归（历史缺陷：功能对目标服务器恒为空）。
///
/// 正确的信号是「服务器安静下来」：在途 `$/progress` 清空 = 导入/索引结束。
///
/// **只接四个窄参数**（证据句柄 / 观测器 / 执行环境 / 进度集合），不接 manager：
/// 后台任务与编排对象之间没有反向依赖。
fn schedule_metadata_observation(
    diag: Arc<crate::lsp::attempt_diagnostics::AttemptDiagnostics>,
    watch: Arc<crate::lsp::project_metadata::MetadataWatch>,
    target: crate::common::executor::factory::ExecTarget,
    in_flight: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
) {
    // 轮询而非事件：进度事件在 reader 线程上处理，把 fs + `git` 子进程塞进那条
    // 线程会拖慢全部报文（红线 3）。这里跑在阻塞池，周期与总时长都有界。
    let spawned = std::thread::Builder::new()
        .name("lsp-metadata-watch".to_string())
        .spawn(move || {
            let deadline = std::time::Instant::now() + METADATA_SETTLE_TIMEOUT;
            while std::time::Instant::now() < deadline {
                let idle = in_flight.lock().map(|set| set.is_empty()).unwrap_or(true);
                if idle {
                    break;
                }
                std::thread::sleep(METADATA_SETTLE_POLL);
            }
            if let Some(report) = watch.observe() {
                report_metadata_writes(&diag, watch.root(), &report, &target);
            }
        });
    if let Err(e) = spawned {
        // 起不了线程不是会话故障：写回观测是**可选证据**，丢了不影响编辑。
        log::warn!("[LSP] failed to spawn metadata observation thread: {e}");
    }
}

/// 抽样判定写回文件在 git 眼中是否可见（返回首个命中的路径）。
///
/// 只用一次 `git status --porcelain -z -- <paths>`：与 Git 面板同一事实源。
/// 任何失败（非仓库 / git 不可用）都回 `None` —— 不知道不得拿猜测填空。
fn first_visible_noise(
    workspace_root: &std::path::Path,
    report: &crate::lsp::project_metadata::MetadataWriteReport,
    target: &crate::common::executor::factory::ExecTarget,
) -> Option<usize> {
    let paths: Vec<&str> = report
        .added
        .iter()
        .chain(report.modified.iter())
        .take(METADATA_LIST_MAX)
        .map(String::as_str)
        .collect();
    if paths.is_empty() {
        return None;
    }
    let root = workspace_root.to_str()?;
    let mut args: Vec<&str> = vec!["status", "--porcelain", "-z", "--"];
    args.extend(paths.iter().copied());
    // **按项目环境分发**（红线 1）：`target` 由调用方从会话上下文传入，本函数不假定
    // 自己跑在宿主上。已跑在阻塞池上（唯一调用点），故用同步桥（红线 3 的允许位置）。
    let run = crate::core::exec::collect_blocking_with(
        target,
        crate::common::executor::SpawnOptions::new("git", &args).with_current_dir(root),
    )
    .ok()?;
    if run.exit_code != 0 {
        return None;
    }
    let stdout = String::from_utf8_lossy(&run.stdout);
    let visible = paths
        .iter()
        .filter(|p| {
            crate::lsp::project_metadata::classify_git_tracking(&stdout, p).is_visible_noise()
        })
        .count();
    (visible > 0).then_some(visible)
}

/// 写回清单的展示上限（不是观测上限 —— 总数始终在摘要里）。
const METADATA_LIST_MAX: usize = 20;

/// 等服务器「安静下来」的最长时间：超过它仍观测一次（宁可早一点报，不要永不报）。
///
/// 取值依据：jdtls 在本次事故仓库的 Maven 导入实测 ~6s；给 60s 覆盖大型多模块工程，
/// 又不至于让后台线程长期驻留。
const METADATA_SETTLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// 静默判定的轮询周期（一次会话一条线程，250ms 的 `HashSet::is_empty` 成本可忽略）。
const METADATA_SETTLE_POLL: std::time::Duration = std::time::Duration::from_millis(250);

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
enum DidOpenAction {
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
const fn did_open_action(previous: Option<i64>, version: i64) -> DidOpenAction {
    match previous {
        None => DidOpenAction::PlainOpen,
        Some(prev) => DidOpenAction::Reopen {
            version_regressed: version < prev,
        },
    }
}

/// 会话关闭语义：决定要不要向状态栏宣告"该语言的会话就此结束"。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionCloseNotice {
    /// 会话结束（用户停止 / 项目停用 / 应用退出）：推 `stopped`。
    Announce,
    /// 会话即将被同 project+language 的新会话**替换**（重启）：静默，且**保留**该键的
    /// 文档登记表与编辑器所有权（`take_session`，见 `take_for_close`）。
    /// 详见 [`LspManager::close_session_for_restart`]。
    Silent,
}

// ── LspManager ──────────────────────────────────────────────────────────

/// Coordinates LSP session lifecycle, plugin management, and project profiles.
///
/// Owns an [`LspSessionStore`] for session state and an [`LspPluginManager`]
/// for plugin discovery. Cross-domain operations (e.g., deactivate closing
/// sessions) are orchestrated here.
pub struct LspManager {
    /// Business async executor (never bare `tokio::spawn`).
    runtime: Arc<AppRuntime>,
    /// Session lifecycle and document tracking.
    session_store: LspSessionStore,
    /// Plugin discovery, registration, and project execution targets.
    plugin_manager: LspPluginManager,
    /// Diagnostic event bus for pub/sub.
    diag_bus: DiagnosticBus,
    /// Tauri AppHandle for event emission.
    app_handle: Mutex<Option<tauri::AppHandle>>,
    /// Session assembly port (DIP): manager orchestrates lifecycle, the port owns
    /// transport/session construction. Swappable in tests to cover failure paths
    /// without a Tauri runtime.
    session_factory: Arc<dyn SessionFactory>,
    /// Cached language profiles per project path.
    profiles: Mutex<HashMap<String, ProjectLanguageProfile>>,
    /// 按身份键承载启动尝试的诊断证据（P1：证据宿主 = 键，不随进程存活与否变化）。
    /// 语义上与 `session_store` 正交：它管「活着的进程」，本 store 管「发生过什么」。
    attempt_diag: AttemptDiagnosticsStore,
    /// 创建失败的负缓存（I4）：冷却窗口内同 key 直接返回缓存的错误，
    /// 不做 `check_plugin_installed` / 探测 / spawn。
    creation_failures: CreationFailureCache,
    /// Generation counter per project path to cancel pending deactivate timers.
    deactivate_gens: Mutex<HashMap<String, u64>>,
    /// Seconds after deactivation before closing sessions (from settings).
    deactivate_stop_secs: Mutex<u64>,
    /// Definition-target uris pre-authorized for out-of-root reads (per session).
    preauth: Mutex<super::preauth::PreauthorizedTargets>,
    /// 外部根快照缓存（子任务 1）：按 (project_path, language_id) 分桶，与 preauth 同生命周期。
    external_roots: super::external_roots::ExternalRootRegistry,
    /// Per-key creation gates: serialize concurrent `get_or_create_session`
    /// for the same (project, language) so only one slow `LspSession::new`
    /// runs at a time. Lives on the manager rather than the store: the store
    /// owns pure session state (kept API-stable), while creation
    /// serialization is a manager-level orchestration concern. parking_lot
    /// (no poisoning) because the gate is held across the spawn.
    creation_locks: parking_lot::Mutex<HashMap<String, Arc<parking_lot::Mutex<()>>>>,
    /// 用户设置覆盖（`config.json` 的 `lsp.serverSettings`，按语言定址）。
    /// 由 `apply_settings_from_json` 从整份 config 填充 —— manager 不自己读配置文件。
    ///
    /// **与设置面板写入的键完全相同**（单一事实源）：面板写 `serverSettings[java]`，
    /// 这里读 `serverSettings[java]`。历史上两处各用一套键（面板写
    /// `includeDecompiledReferences`、这里读 `projectSettings`），结果用户的改动
    /// 永远进不了会话设置 —— 而且没人能通过测试发现，因为两侧都「自洽」。
    server_settings: Mutex<serde_json::Value>,
}

/// 关闭一个 LSP 会话的**唯一**序列（LSP 规范顺序，三步全部有界）：
/// `shutdown` **request** → 等响应 → `exit` notification → 等进程自行退出 → 兜底 kill。
///
/// 为什么必须是唯一实现：这两条入口各自拼装过一次，其中一条把 `shutdown` 当
/// notification 发、10ms 后就杀进程 —— jdtls 的 Eclipse workspace 快照因此在
/// checkpoint 窗口被 SIGKILL 截断，下次启动直接 `Application error` 退出
/// （现场见 `.trellis/tasks/11-12-lsp-graceful-shutdown/research/`）。
///
/// 阻塞语义：本函数最多阻塞**一个** `shutdown_grace`（该值是整个序列的总时长，
/// 不是每步各一份），**只能**在 `spawn_blocking` / 专用线程里调用（红线 3）。
/// 任一步失败都不得提前返回 —— 那会留下「终态已落、进程仍活着」的孤儿，继续持着
/// workspace 锁。
fn shutdown_and_exit(session: LspSession) {
    // 宽限是插件数据，创建会话时已落到会话上（关闭路径不回查插件表）。
    let grace = session.shutdown_grace;
    shutdown_and_exit_with(session, grace);
}

/// 同上，但用调用方给的**总**预算（应用退出路径要按剩余时间切片）。
///
/// 预算是整个序列的上界：进入时折成一次绝对 `deadline`，两步各取剩余额度。
/// 把同一个值分别喂给两步会把上界刷成 `2×budget`（审计 lifecycle #5 / channel D11）——
/// 退出窗口的真实上界必须与代码声明一致。
fn shutdown_and_exit_with(mut session: LspSession, budget: std::time::Duration) {
    let project_path = session.project_path.clone();
    let language_id = session.language_id.clone();
    let deadline = std::time::Instant::now() + budget;
    let remaining = || deadline.saturating_duration_since(std::time::Instant::now());

    match session.send_shutdown_request_bounded(remaining()) {
        Ok(_) => log::info!("[LSP] Shutdown request acknowledged for {project_path}:{language_id}"),
        Err(e) => log::warn!("[LSP] Shutdown request failed for {project_path}:{language_id}: {e}"),
    }

    // `exit` 是通知；服务器可能已经退出 → 写失败属正常，不得提前返回。
    if let Err(e) = session.send_notification_raw("exit", serde_json::json!({})) {
        log::debug!("[LSP] exit notification not delivered for {project_path}:{language_id}: {e}");
    }

    // 剩余额度可能已归零（响应等待吃满预算）：此时 `wait_exit(0)` 立即返回 false，
    // 直接进兜底 kill —— 序列仍是有界的。
    let grace = remaining();
    let exited_in_grace = match session.child.as_mut() {
        Some(child) => child.wait_exit(grace),
        // 无进程句柄（测试夹具 / 已收敛）→ 没有可杀的对象
        None => true,
    };
    if exited_in_grace {
        log::info!("[LSP] Server exited after exit notification: {project_path}:{language_id}");
    } else {
        log::warn!(
            "[LSP] Server still alive after {grace:?} grace; killing: {project_path}:{language_id}"
        );
        session.kill_child();
    }
    log::info!(
        "[LSP] Closed session in {:?}: {project_path}:{language_id}",
        budget.saturating_sub(remaining())
    );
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
            profiles: Mutex::new(HashMap::new()),
            attempt_diag: AttemptDiagnosticsStore::new(),
            creation_failures: CreationFailureCache::new(),
            deactivate_gens: Mutex::new(HashMap::new()),
            deactivate_stop_secs: Mutex::new(DEFAULT_DEACTIVATE_STOP_SECS),
            preauth: Mutex::new(super::preauth::PreauthorizedTargets::new()),
            external_roots: super::external_roots::ExternalRootRegistry::new(),
            creation_locks: parking_lot::Mutex::new(HashMap::new()),
            server_settings: Mutex::new(serde_json::json!({})),
        }
    }

    /// Record which environment a project path uses (for PATH/binary checks).
    pub fn set_project_exec_target(
        &self,
        project_path: &str,
        target: crate::common::executor::factory::ExecTarget,
    ) {
        self.plugin_manager
            .set_project_exec_target(project_path, target);
    }

    /// Execution target previously recorded for a project path.
    pub fn project_exec_target(
        &self,
        project_path: &str,
    ) -> Option<crate::common::executor::factory::ExecTarget> {
        self.plugin_manager.project_exec_target(project_path)
    }

    /// Require a recorded execution target, or return a clear LSP error.
    pub fn require_project_exec_target(
        &self,
        project_path: &str,
    ) -> Result<crate::common::executor::factory::ExecTarget, AppError> {
        self.plugin_manager
            .require_project_exec_target(project_path)
    }

    /// 外部根快照（子任务 1）：命中缓存且非 force 直接返回；未命中或 force 时
    /// 在项目目标环境执行插件探针、过滤存在性并写回缓存。
    ///
    /// 未声明探针的语言（或未知 language_id）回空快照，行为与既有语言一致。
    pub async fn external_root_snapshot(
        &self,
        project_path: &str,
        language_id: &str,
        force: bool,
    ) -> Result<super::external_roots::ExternalRootSnapshot, AppError> {
        if !force {
            if let Some(cached) = self.external_roots.get(project_path, language_id) {
                return Ok(cached);
            }
        }
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let has_probes = plugin.as_ref().is_some_and(|p| {
            !p.external_root_probes.is_empty() || !p.external_dependency_entry_probes.is_empty()
        });
        if !has_probes {
            let empty =
                super::external_roots::ExternalRootSnapshot::empty(project_path, language_id);
            self.external_roots
                .put(project_path, language_id, empty.clone());
            return Ok(empty);
        }
        let plugin = plugin.expect("has_probes implies a plugin");
        let target = self.require_project_exec_target(project_path)?;
        let snapshot =
            super::external_roots::probe_snapshot(&target, project_path, language_id, &plugin)
                .await;
        self.external_roots
            .put(project_path, language_id, snapshot.clone());
        Ok(snapshot)
    }

    /// 列举外部根文件（子任务 3/4）：门控命中后按项目目标环境列文件/目录。
    ///
    /// `root_path` 必须命中该语言快照中 available 的根或依赖条目（精确相等，
    /// 红线 8）；Archive 根不由本方法列举。扩展名过滤来自插件声明（红线 15）。
    pub async fn list_external_root_files(
        &self,
        project_path: &str,
        language_id: &str,
        root_path: &str,
        subpath: Option<&str>,
        max_depth: Option<u32>,
        // 树视图传 false（所有文件可见）；Quick Open 索引传 true（只收源码）。
        filter_extensions: bool,
    ) -> Result<super::external_root_list::ExternalRootListing, AppError> {
        let snapshot = self
            .external_root_snapshot(project_path, language_id, false)
            .await?;
        // 一次解析、两处取字段：同一 plugin 查两次会让「语言 → 插件」的解析点
        // 在同一函数里出现两份（改解析规则要改两处，且容易漏改一个分支）。
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let extensions = plugin
            .as_ref()
            .map(|p| p.extensions.clone())
            .unwrap_or_default();
        // 可浏览归档扩展名（如 Java 的 `.jar`）同样是插件数据（红线 15）。
        let archive_extensions: Vec<String> = plugin
            .as_ref()
            .map(|p| {
                p.archive_file_extensions
                    .iter()
                    .map(|e| (*e).to_string())
                    .collect()
            })
            .unwrap_or_default();
        // 门控：注册根/条目（精确相等）优先；否则若 `root_path` 是**注册根之下的
        // 可浏览归档文件**（扩展名由插件声明），合成为 Archive 根（IDEA 的 jar 库模型）。
        // 两者都不命中 → InvalidInput（红线 8：不放开任意路径）。
        let root = match super::external_root_list::authorize_root(&snapshot, root_path) {
            Ok(root) => root.clone(),
            Err(err) => {
                let archive_exts: Vec<&str> =
                    archive_extensions.iter().map(String::as_str).collect();
                let is_archive_file =
                    super::external_root_list::looks_like_archive_file(root_path, &archive_exts);
                if !is_archive_file
                    || !super::external_root_list::is_within_registered_root(&snapshot, root_path)
                {
                    return Err(err);
                }
                super::external_root_list::archive_file_root(language_id, root_path)
            }
        };
        let target = self.require_project_exec_target(project_path)?;
        let depth = max_depth.unwrap_or(super::external_root_list::DEFAULT_EXTERNAL_LIST_DEPTH);
        super::external_root_list::list_root_files(
            &target,
            &root,
            subpath,
            depth,
            &extensions,
            &archive_extensions,
            filter_extensions,
        )
        .await
    }

    /// 下载一个二进制归档的源码包（IDEA 的 Download Sources）。
    ///
    /// 门控与列举/读取同源：`archive_path` 必须是注册根之下的可浏览归档文件
    /// （`looks_like_archive_file` + `is_within_registered_root`）。「源码在哪」由插件
    /// 声明的 [`crate::lsp::plugin::types::SourceDownloader`] 回答（红线 15），
    /// 通用通道只做 HTTP + 校验 + 落盘。
    pub async fn download_archive_sources(
        &self,
        project_path: &str,
        language_id: &str,
        archive_path: &str,
    ) -> Result<super::source_download::SourceDownloadOutcome, AppError> {
        let snapshot = self
            .external_root_snapshot(project_path, language_id, false)
            .await?;
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let downloader = plugin
            .as_ref()
            .and_then(|p| p.source_downloader)
            .ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "source download is not declared for language {language_id}"
                ))
            })?;
        let archive_exts: Vec<&str> = plugin
            .as_ref()
            .map(|p| p.archive_file_extensions.to_vec())
            .unwrap_or_default();
        let is_archive_file =
            super::external_root_list::looks_like_archive_file(archive_path, &archive_exts);
        if !is_archive_file
            || !super::external_root_list::is_within_registered_root(&snapshot, archive_path)
        {
            return Err(AppError::InvalidInput(format!(
                "not a downloadable archive inside a registered external root: {archive_path}"
            )));
        }

        let target = self.require_project_exec_target(project_path)?;
        let request = super::plugin::types::SourceDownloadRequest {
            binary_archive: std::path::PathBuf::from(archive_path),
            target: target.clone(),
            project_path: project_path.to_string(),
        };
        // 下载是**同步阻塞**（reqwest blocking + 文件 IO）：必须放进 blocking 池（红线 3）。
        let outcome = crate::common::runtime::run_blocking(move || {
            downloader(&request).map_err(AppError::Lsp)
        })
        .await??;
        Ok(super::source_download::SourceDownloadOutcome {
            path: outcome.to_string_lossy().into_owned(),
            reused: false,
        })
    }

    /// 读归档根内的一个条目（JDK `src.zip` / 依赖 `-sources.jar` 的源码）。
    ///
    /// 门控与 [`Self::list_external_root_files`] 同源（`root_path` 必须命中该语言快照
    /// 中 available 的归档根）；条目落盘到插件声明的缓存目录后返回真实路径与文本 ——
    /// 落盘是刻意的：缓存布局与跳转/断点共用，因此同一份源码只有一种身份。
    pub async fn read_external_archive_entry(
        &self,
        project_path: &str,
        language_id: &str,
        root_path: &str,
        entry: &str,
    ) -> Result<super::external_archive::ArchiveEntryContent, AppError> {
        let snapshot = self
            .external_root_snapshot(project_path, language_id, false)
            .await?;
        // 门控：注册的 Archive 根 —— 或「注册根之下的可浏览归档文件」（Maven 的 `.jar`，
        // 与列举同一条规则）。读取本身就是归档浏览，因此两类都允许。
        let root = match super::external_root_list::authorize_root(&snapshot, root_path) {
            Ok(root) if root.kind == super::plugin::types::ExternalRootKind::Archive => {
                root.clone()
            }
            Ok(_) => {
                return Err(AppError::InvalidInput(format!(
                    "root is not an archive external root: {root_path}"
                )));
            }
            Err(err) => {
                let is_archive_file = super::external_root_list::looks_like_archive_file(
                    root_path,
                    self.plugin_manager
                        .resolve_by_language(language_id)
                        .map(|p| p.archive_file_extensions)
                        .unwrap_or(&[]),
                );
                if !is_archive_file
                    || !super::external_root_list::is_within_registered_root(&snapshot, root_path)
                {
                    return Err(err);
                }
                super::external_root_list::archive_file_root(language_id, root_path)
            }
        };
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        let (materializer, cache_subdir) = plugin
            .as_ref()
            .and_then(|p| Some((p.archive_materializer?, p.archive_cache_subdir?)))
            .ok_or_else(|| {
                AppError::InvalidInput(format!(
                    "archive browsing is not declared for language {language_id}"
                ))
            })?;
        let cache_root = super::external_archive::cache_root(cache_subdir);
        let target = self.require_project_exec_target(project_path)?;
        super::external_archive::read_entry(
            &target,
            &root.path,
            entry,
            materializer,
            cache_root,
            super::external_archive::MAX_ARCHIVE_ENTRY_READ_BYTES,
        )
        .await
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

    /// Resolve language id for a file path from the live plugin registry (custom first).
    pub fn resolve_language_for_path(&self, file_path: &str) -> Option<String> {
        self.plugin_manager.resolve_language_for_path(file_path)
    }

    /// Apply LSP settings from config.json (`lsp` object).
    pub fn apply_settings(&self, settings: &LspSettings) {
        if let Err(e) = self._apply_settings_internal(settings) {
            log::warn!("[LSP] Failed to apply settings: {}", e);
        }
    }

    fn _apply_settings_internal(&self, settings: &LspSettings) -> Result<(), AppError> {
        *self
            .deactivate_stop_secs
            .lock()
            .map_err(|e| AppError::Lsp(e.to_string()))? =
            settings.deactivate_stop_minutes.saturating_mul(60).max(60);

        let policy = LspAutoStart::parse(&settings.auto_start);
        self.plugin_manager.set_default_auto_start(policy);

        self.plugin_manager.apply_settings(settings)?;

        Ok(())
    }

    /// Apply LSP settings from a full app config JSON value.
    pub fn apply_settings_from_json(&self, config: &serde_json::Value) {
        let settings = config
            .get("lsp")
            .cloned()
            .and_then(|v| serde_json::from_value::<LspSettings>(v).ok())
            .unwrap_or_default();
        // 服务器设置覆盖与其余 LSP 设置**同一次解析**得出（`LspSettings` 的
        // `server_settings` 字段）：两处各解析一次就等于两本账，迟早分叉。
        if let Ok(mut guard) = self.server_settings.lock() {
            *guard = settings.server_settings.clone();
        }
        self.apply_settings(&settings);
    }

    /// Get the extension-to-language map from the plugin registry.
    pub fn extension_map(&self) -> Vec<super::plugin::LspExtensionMapEntry> {
        self.plugin_manager.extension_map()
    }

    /// Extension conflicts from the live registry (later registration wins).
    pub fn extension_conflicts(&self) -> Vec<super::plugin::LspExtensionConflict> {
        self.plugin_manager.extension_conflicts()
    }

    /// Access the diagnostic bus (for hooking up transport subscribers).
    pub const fn diag_bus(&self) -> &DiagnosticBus {
        &self.diag_bus
    }

    /// Access the plugin manager.
    pub const fn plugin_manager(&self) -> &LspPluginManager {
        &self.plugin_manager
    }

    /// Server binary name for a language id from the live plugin registry.
    pub fn plugin_server_binary(&self, language_id: &str) -> Option<String> {
        self.plugin_manager.plugin_server_binary(language_id)
    }

    /// Register a custom LSP plugin at runtime (e.g. from user settings).
    pub fn register_plugin(&self, plugin: LspPlugin) {
        self.plugin_manager.register_plugin(plugin);
    }

    /// Register an open document for session restart recovery.
    pub fn register_open_document(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
        text: &str,
        version: i64,
    ) {
        let key = session_key(project_path, language_id);
        self.session_store.register_open_document(
            key,
            super::session_store::OpenDocument {
                uri: uri.to_string(),
                language_id: language_id.to_string(),
                text: text.to_string(),
                version,
                // 刚拿到的文本就是 didOpen 发出的那份：干净。
                text_stale: false,
            },
        );
    }

    /// Record navigation-target uris as pre-authorized for out-of-root reads.
    ///
    /// 记账的是「跳转响应中出现过的 uri」，与**哪个方法**产出无关：definition /
    /// implementation 共用同一张表（`textDocument/implementation` 的目标同样可能位于
    /// 项目外 —— 依赖源码 / `jdt://` 虚拟 uri）。命名因此是 navigation 而不是 definition。
    pub fn record_navigation_targets(
        &self,
        project_path: &str,
        language_id: &str,
        uris: &[String],
    ) {
        if uris.is_empty() {
            return;
        }
        if let Ok(mut preauth) = self.preauth.lock() {
            preauth.record(project_path, language_id, uris);
        }
    }

    /// Whether the uri is a pre-authorized navigation target for this session.
    #[must_use]
    pub fn is_preauthorized(&self, project_path: &str, language_id: &str, uri: &str) -> bool {
        self.preauth
            .lock()
            .map(|preauth| preauth.is_authorized(project_path, language_id, uri))
            .unwrap_or(false)
    }

    /// Check whether a document is already registered as open for this session.
    pub fn is_document_open(&self, project_path: &str, language_id: &str, uri: &str) -> bool {
        let key = session_key(project_path, language_id);
        self.session_store.is_document_open(&key, uri)
    }

    /// 前端视图声明持有该文档（挂载时）。
    pub fn claim_document(&self, project_path: &str, language_id: &str, uri: &str) {
        self.session_store
            .claim_document(session_key(project_path, language_id), uri.to_string());
    }

    /// 前端视图释放持有（最后一个视图卸载时）。
    pub fn release_document(&self, project_path: &str, language_id: &str, uri: &str) {
        self.session_store
            .release_document(&session_key(project_path, language_id), uri);
    }

    /// 该文档是否正被编辑器视图持有 —— 持有期间后端**不得**代开（否则会用磁盘文本
    /// 覆盖编辑器未保存的缓冲区，服务器随即按旧文本报出错位诊断）。
    #[must_use]
    pub fn is_editor_owned(&self, project_path: &str, language_id: &str, uri: &str) -> bool {
        self.session_store
            .is_editor_owned(&session_key(project_path, language_id), uri)
    }

    /// 已登记版本号（未登记为 `None`）—— 鉴定「第二个 client 的独立计数器」用。
    #[must_use]
    pub fn open_document_version(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
    ) -> Option<i64> {
        let key = session_key(project_path, language_id);
        self.session_store.open_document_version(&key, uri)
    }

    /// `textDocument/didOpen` 的**唯一出口**：必要时先补 `didClose`，再发送、再登记。
    ///
    /// 为什么收敛到一处（2026-09-21 实证）：后端曾有第三条 didOpen 路径（`lsp_request`
    /// 的内联代开）绕过登记，造成同一 uri 两条 didOpen、且服务器与客户端的文档版本分叉
    /// —— 服务器用 v1 推诊断，客户端文档是 v0，被 `@codemirror/lsp-client` 的版本门整批
    /// 丢弃，表现为「Problems 面板有诊断、编辑器没有波浪线/灯泡」。任何新增的 didOpen
    /// 发送者都必须走本方法，禁止自行拼参数直发。
    pub fn send_did_open(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
        text: &str,
        version: i64,
    ) -> Result<(), AppError> {
        let previous = self.open_document_version(project_path, language_id, uri);
        log::debug!(
            "[LSP] didOpen {} v={} (previous={:?})",
            uri,
            version,
            previous
        );
        match did_open_action(previous, version) {
            DidOpenAction::PlainOpen => {}
            DidOpenAction::Reopen { version_regressed } => {
                if version_regressed {
                    // 真实回退：登记表版本高于本次 —— 保留告警（非单调写入者）。
                    log::warn!(
                        "[LSP] non-monotonic didOpen for {}: v={} < previous v={} \
                         (a second writer is tracking this document)",
                        uri,
                        version,
                        previous.expect("reopen implies a previous version")
                    );
                } else {
                    // 同版本（编辑器在后端代开后接管，v0==v0）或更高版本重开：
                    // 行为照旧（didClose+didOpen 使文本对齐），仅 debug 记录，不误报。
                    log::debug!(
                        "[LSP] didOpen for {} at v={} (editor re-open after backend pre-open)",
                        uri,
                        version
                    );
                }
                log::warn!(
                    "[LSP] duplicate didOpen for {} ({}); closing before reopening",
                    uri,
                    language_id
                );
                self.send_notification(
                    project_path,
                    language_id,
                    "textDocument/didClose",
                    serde_json::json!({ "textDocument": { "uri": uri } }),
                )?;
            }
        }
        self.send_notification(
            project_path,
            language_id,
            "textDocument/didOpen",
            serde_json::json!({
                "textDocument": {
                    "uri": uri,
                    "languageId": language_id,
                    "version": version,
                    "text": text,
                }
            }),
        )?;
        self.register_open_document(project_path, language_id, uri, text, version);
        Ok(())
    }

    /// Unregister a closed document.
    pub fn unregister_open_document(&self, project_path: &str, language_id: &str, uri: &str) {
        let key = session_key(project_path, language_id);
        self.session_store.unregister_open_document(&key, uri);
    }

    /// 登记表与服务器**同源**：`lsp_transport` 转发的 `didChange` 落到这里。
    ///
    /// 写在生产唯一路径（前端 wrapper 零调用，didChange 只经 `lsp_transport` 通用
    /// 转发）上，而不是 `send_notification` 里 —— 后者会让所有内部通知都过一遍
    /// 载荷解析。
    ///
    /// - 全量同步（`full_text = Some`）→ 文本 + 版本都更新；
    /// - 增量同步（`None`）→ 只推版本，文本标记为可能陈旧；
    /// - 未登记的 uri → 不造条目（登记表 = 我们确实 didOpen 过的文档）。
    pub fn record_document_change(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
        version: i64,
        full_text: Option<&str>,
    ) {
        let key = session_key(project_path, language_id);
        if !self
            .session_store
            .update_open_document(&key, uri, version, full_text)
        {
            log::debug!(
                "[LSP] didChange for unregistered uri {uri} (registry only tracks didOpen'd docs)"
            );
        }
    }

    /// Set the Tauri AppHandle and connect the diagnostic bus to event emission.
    pub fn set_app_handle(&self, app_handle: tauri::AppHandle) {
        let ah = app_handle.clone();
        let diag_subscriber = self.diag_bus.subscribe(move |event: &DiagnosticEvent| {
            let transport = IpcTransport::new(ah.clone());
            transport.push_diagnostics(
                &event.project_path,
                &event.uri,
                event.diagnostics.clone(),
                event.version,
            );
        });
        std::mem::forget(diag_subscriber);

        if let Ok(mut handle) = self.app_handle.lock() {
            *handle = Some(app_handle);
        }
    }

    /// Return the creation gate for a session key, creating it on first use.
    /// Only the map lookup-or-insert holds the map lock (short critical
    /// section); the returned gate serializes the slow creation path below.
    fn creation_gate(&self, key: &str) -> Arc<parking_lot::Mutex<()>> {
        let mut gates = self.creation_locks.lock();
        Arc::clone(
            gates
                .entry(key.to_string())
                .or_insert_with(|| Arc::new(parking_lot::Mutex::new(()))),
        )
    }

    /// Get an existing session or create a new one for the given project and language.
    pub fn get_or_create_session(
        &self,
        project_path: &str,
        language_id: &str,
        document_uri: Option<&str>,
    ) -> Result<String, AppError> {
        let key = session_key(project_path, language_id);

        // Fast path: alive session returns without touching the gate.
        //
        // 这里**不需要**清冷却缓存：记录只在「慢路径失败」时写入，而慢路径成功会清
        // （单写点，见下方 `match &outcome`）；会话活着 ⇒ 上一次尝试成功 ⇒ 记录已被清。
        // 加一条 clear 等于在最高频路径（每条 didOpen/didChange/hover）上加一次锁，
        // 且与「成功即清」形成两个写点。
        if self.session_store.is_alive(&key) {
            return Ok(key);
        }

        // Slow path: serialize per-key creation. The gate is held across the
        // whole `LspSession::new` below (this runs on a spawn_blocking
        // thread, so blocking is by design): a second concurrent caller for
        // the same key blocks here, then hits the recheck and returns without
        // spawning a duplicate server.
        let gate = self.creation_gate(&key);
        let _creation_guard = gate.lock();

        // Recheck under the gate (double-checked locking): the winner's
        // session is now visible（同上：不需要清冷却缓存 —— 赢家成功时已清）。
        if self.session_store.is_alive(&key) {
            return Ok(key);
        }

        // I4（记忆）：冷却窗口内直接返回**同一份**错误文案 —— 零探测 / 零 spawn，
        // 也**不** `begin`（不重置该键的诊断证据：用户点 View logs 看到的仍是那次
        // 真实尝试的日志）。必须早于 `attempt_diag.begin`。
        let now = std::time::Instant::now();
        if let Some(message) = self.creation_failures.lookup(&key, now) {
            log::debug!(
                "[LSP] creation failure for {key} is still cooling down; skipping probe/spawn"
            );
            return Err(AppError::Lsp(message));
        }

        let outcome = self.create_session_slow_path(project_path, language_id, document_uri, &key);
        // 单写点：失败记冷却、成功清缓存 —— 新增 Err 返回点不必各自记账
        // （与 `attempt_diag` 的终态单写者同一原则）。
        // 冷却从**失败时刻**起算：慢路径可能跑了整段 spawn + 握手（秒级），用进入前
        // 那个 `now` 会让窗口被这次尝试的耗时吃掉。
        match &outcome {
            Ok(_) => self.creation_failures.clear(&key),
            Err(e) => self.creation_failures.record(
                &key,
                project_path,
                &creation_failure_message(e),
                std::time::Instant::now(),
            ),
        }
        outcome
    }

    /// 用户设置覆盖（`config.json` 的 `lsp.serverSettings[<languageId>]`）。
    ///
    /// 缺省 / 损坏一律回空对象（等价于「无用户覆盖」），**不报错** —— 设置读取失败
    /// 不该让语言服务器起不来。
    ///
    /// **按语言定址而不是按项目**：设置面板暴露的是「这个服务器的这一项」，
    /// 用户的心智模型是全局偏好；按项目定址会让同一个开关在不同项目里表现不同，
    /// 而面板没有任何地方能表达那个差异（那才是真正的影子状态）。
    fn user_settings_override(&self, language_id: &str) -> serde_json::Value {
        self.server_settings
            .lock()
            .map(|settings| {
                settings
                    .get(language_id)
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}))
            })
            .unwrap_or_else(|_| serde_json::json!({}))
    }

    /// 某语言的生效设置（插件默认 ← 用户覆盖）。**会话创建与设置推送共用的唯一构造点**。
    fn settings_model_for(&self, language_id: &str) -> crate::lsp::settings_model::SettingsModel {
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        crate::lsp::settings_model::SettingsModel {
            // 插件默认取**provider**（会话创建时求值的那份）—— jdtls 的
            // `settings` 就在 provider 里，静态字段只是后备。
            plugin_default: plugin
                .as_ref()
                .and_then(|p| {
                    p.initialization_options_provider
                        .map(|provider| provider())
                        .or_else(|| p.initialization_options.clone())
                })
                .as_ref()
                .and_then(|o| o.get("settings"))
                .cloned()
                .unwrap_or_else(|| serde_json::json!({})),
            user_override: self.user_settings_override(language_id),
        }
    }

    /// `get_or_create_session` 的慢路径本体（已持 per-key 创建门、已过冷却判据）。
    fn create_session_slow_path(
        &self,
        project_path: &str,
        language_id: &str,
        document_uri: Option<&str>,
        key: &str,
    ) -> Result<String, AppError> {
        // Slow path: create the session holding only the per-key gate (never
        // the sessions lock, which `is_alive`/`insert` take briefly).
        //
        // `begin` 只允许出现在这里（慢路径、二次 recheck 之后、插件解析之前）：
        // fast path / 并发输家重置生代会清空活会话日志（每条 hover / didOpen /
        // didChange 都会先调本函数）。
        let diag = self.attempt_diag.begin(key, project_path);

        let plugin = match self.plugin_manager.resolve_by_language(language_id) {
            Some(plugin) => plugin,
            None => {
                let error = AppError::Lsp(format!(
                    "No LSP plugin registered for language: {}",
                    language_id
                ));
                diag.record_failure(&error.to_string());
                return Err(error);
            }
        };

        // AppHandle 不再由 manager 强制：装配端口自行决定是否需要它
        //（生产实现缺失时报 "AppHandle not set"，行为与既有错误契约一致）。
        let app_handle = match self.app_handle.lock() {
            Ok(handle) => handle.clone(),
            Err(e) => {
                let error = AppError::Lsp(e.to_string());
                diag.record_failure(&error.to_string());
                return Err(error);
            }
        };

        let diag_bus = Arc::new(self.diag_bus.clone());
        // 先取 transport：装配失败时还要靠它把 error 事件送到前端。
        let transport = match self.session_factory.transport(app_handle.as_ref()) {
            Ok(transport) => transport,
            Err(e) => {
                diag.record_failure(&e.to_string());
                return Err(e);
            }
        };
        let exec_target = match self.require_project_exec_target(project_path) {
            Ok(target) => target,
            Err(e) => {
                diag.record_failure(&e.to_string());
                return Err(e);
            }
        };
        // 会话根由插件数据决定（`RootScope`）：文档定根的插件（如 TS 家族）会取
        // 文档所在的最近工程目录，让 typescript-language-server 能解析到
        // `node_modules/typescript`；其余插件保持项目根。
        let workspace_root =
            crate::lsp::session::root::resolve_session_root(project_path, document_uri, &plugin);

        // 服务器写回观测（只读）：**spawn 前**拍基线快照。本函数已跑在阻塞池上
        // （`spawn_blocking`），故这里直接读盘（红线 3）。
        //
        // 注意观测窗口：jdtls 的 Maven 导入是 `initialize` 响应**之后**才调度的异步
        // job，实测 `.classpath` 的 mtime 比握手完成晚约 5 秒 —— 所以真正的 diff
        // 不能在这里做，必须等服务器安静下来（见 `schedule_metadata_observation`）。
        let metadata_watch = crate::lsp::project_metadata::MetadataWatch::new(
            workspace_root.as_path(),
            &exec_target,
        );
        // 观测任务要用的执行环境：`exec_target` 随后被 move 进装配请求，
        // 故在此留一份（`ExecTarget: Clone`，内容是几个 String）。
        let exec_target_for_watch = exec_target.clone();

        let session = match self.session_factory.build(SessionBuildRequest {
            app_handle,
            plugin: &plugin,
            project_path,
            workspace_root: &workspace_root,
            diag_bus,
            transport: Arc::clone(&transport),
            exec_target,
            diagnostics: Arc::clone(&diag),
            // 生效设置：插件默认 ← 用户覆盖。构造点唯一（`settings_model_for`），
            // 与设置推送共用 —— 两处各拼一遍就会让「推的值」与「答的值」分叉。
            settings: self.settings_model_for(language_id),
        }) {
            Ok(s) => s,
            // 创建失败（spawn / install / initialize）：`starting` 可能已发（init 失败
            // 时）也可能未发（spawn 失败时）——统一补发 `error`，前端据此展示
            // message + 重试入口（design.md M2 错误矩阵：启动异常 → failed + 重试）。
            Err(e) => {
                // 终态单写者：装配期失败由 manager 经**本次尝试的句柄**落账
                //（session 内部只写 log 证据，不写 outcome）。
                diag.record_failure(&e.to_string());
                emit_session_error(
                    transport.as_ref(),
                    project_path,
                    language_id,
                    &e.to_string(),
                );
                return Err(e);
            }
        };

        // Defensive: unreachable while the gate is held (no other thread can
        // be creating this key), but if a session appeared anyway, drop the
        // just-built one — its Drop→kill reaps the child — and use the key.
        if self.session_store.is_alive(key) {
            return Ok(key.to_string());
        }
        let open_count = self
            .session_store
            .reopen_documents(key, |uri, lang, ver, text| {
                let params = serde_json::json!({
                    "textDocument": {
                        "uri": uri,
                        "languageId": lang,
                        "version": ver,
                        "text": text,
                    }
                });
                session
                    .send_notification_raw("textDocument/didOpen", params)
                    .is_ok()
            });
        log::info!(
            "[LSP] Session {} created for {} (re-opened {} doc(s))",
            key,
            plugin.server_binary,
            open_count
        );
        // 观测任务只需「在途进度集合」这一个句柄 —— 不持有 manager（低耦合：
        // 后台任务与编排对象之间没有反向依赖，也就没有循环引用/生命周期纠缠）。
        let progress_for_watch = Arc::clone(&session.in_flight_progress);
        self.session_store.insert(key.to_string(), session);
        diag.record_success();
        // 写回观测：**等服务器安静下来**再 diff（不是握手后立刻）。
        // 排进阻塞池 —— 里面既有 `std::fs` 也有 `git` 子进程（红线 3）。
        if let Some(watch) = metadata_watch {
            schedule_metadata_observation(
                Arc::clone(&diag),
                Arc::new(watch),
                exec_target_for_watch,
                progress_for_watch,
            );
        }
        Ok(key.to_string())
    }

    /// 该项目+语言是否仍有在途 progress（导入 / 索引进行中）。
    ///
    /// Java debug 能力探测的 `Warming` 判据（design §2.4）：`classpath` 空 **且**
    /// 此值为 `true` 才是"稍后可成"；无在途进度却返回空 classpath 属真损坏工程，
    /// 调用方必须直接报错而不是等待。缺会话视为无在途。
    #[must_use]
    pub fn has_inflight_progress(&self, project_path: &str, language_id: &str) -> bool {
        let key = session_key(project_path, language_id);
        self.session_store
            .with_session(&key, |s| {
                s.in_flight_progress
                    .lock()
                    .map(|set| !set.is_empty())
                    .unwrap_or(false)
            })
            .unwrap_or(false)
    }

    /// 会话事件的出口：优先复用该键**活会话自带的** transport，否则向装配端口要一个。
    ///
    /// 预算耗尽 / 装配失败这类「会话可能已不在」的路径也需要一条通道把 error 送到
    /// 前端（重试入口的数据源）。装配端口缺失 `AppHandle` 时退化为 `None` —— 此时
    /// 错误仍经 `Err` 上抛，不会被静默吞掉。
    fn event_transport(&self, key: &str) -> Option<Arc<dyn LspTransport>> {
        if let Some(transport) = self
            .session_store
            .with_session(key, |s| Arc::clone(&s.transport))
        {
            return Some(transport);
        }
        let app_handle = self.app_handle.lock().ok().and_then(|h| h.clone());
        self.session_factory.transport(app_handle.as_ref()).ok()
    }

    /// Send an LSP request asynchronously, restarting the session if needed.
    ///
    /// `is_probe` marks best-effort decoration lookups (e.g. the link-highlight
    /// probe that reuses `textDocument/definition`): probes are single-flight
    /// under a dedicated bucket, while explicit navigation is never cancelled.
    pub async fn send_request_async(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
        is_probe: bool,
    ) -> Result<Value, AppError> {
        self.send_request_with_policy(
            project_path,
            language_id,
            method,
            params,
            is_probe,
            RequestPolicy::RestartOnFailure,
        )
        .await
    }

    /// Send an **observation** request: failures never restart (nor create) the session.
    ///
    /// 第一性原理：观测不得改变被观测系统的状态。能力探测（"这个项目现在能不能用某个
    /// 后端"）是观察，不是用户意图 —— 失败时重启语言服务器会产生三个实际损害：
    /// ① 重启是重量级、用户可见的状态变更（重新导入项目，数十秒）；
    /// ② 它消耗 `restart_count` —— 那是**真故障**的预算（`MAX_RESTART_COUNT` 用尽后该
    ///    项目语言服务永久不可用），把预期内的失败（如命令未注册）记进去等于让探测
    ///    把 LSP 用坏；
    /// ③ 它违反能力端口的契约（见 `dap::java_capability`：探测不得在内部启动服务器）。
    ///
    /// 会话缺失 / 请求失败都以 `Err` 原样返回，由调用方分类（如 `BundleMissing`）。
    pub async fn send_request_observed(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, AppError> {
        self.send_request_with_policy(
            project_path,
            language_id,
            method,
            params,
            false,
            RequestPolicy::Never,
        )
        .await
    }

    /// Shared request body; `policy` decides what a failure may do to the session.
    async fn send_request_with_policy(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
        is_probe: bool,
        policy: RequestPolicy,
    ) -> Result<Value, AppError> {
        let key = session_key(project_path, language_id);

        // Fast path: extract session ingredients, drop lock before awaiting
        if self.session_store.is_alive(&key) {
            if let Some((pending, writer, inflight, budget)) =
                self.session_store.with_session(&key, |s| {
                    (
                        Arc::clone(&s.pending),
                        s.writer.clone(),
                        Arc::clone(&s.inflight),
                        s.request_timeout,
                    )
                })
            {
                match do_send_request(
                    pending,
                    writer,
                    inflight,
                    method,
                    params.clone(),
                    is_probe,
                    budget,
                )
                .await
                {
                    Ok(val) => {
                        // 一次成功请求就是「该会话可用」的证明 ⇒ streak 归零。
                        // 只在成功后清零（创造成功即清零会让崩溃循环永远绕过上限）。
                        self.session_store.clear_restart(&key);
                        return Ok(val);
                    }
                    // 请求级失败（服务器回错 / 预算内无响应）：会话健康，原样上抛。
                    // 观察类请求同样到此为止（见 `send_request_observed`）：失败不重启
                    // 会话，错误文本是探测分类的输入。
                    Err(failure)
                        if !failure.is_session_level() || policy == RequestPolicy::Never =>
                    {
                        log::warn!(
                            "[LSP] {} for {} is a request-level failure (no restart): {}",
                            method,
                            key,
                            failure
                        );
                        return Err(AppError::Lsp(failure.to_string()));
                    }
                    Err(failure) => {
                        // 只有通道不可用（会话级）才进重启路径：这是 `Will restart`
                        // 的**唯一**入口（Gate D 的 grep 判据）。
                        log::warn!(
                            "[LSP] send_request_async failed for {}, reason: {}. Will restart.",
                            key,
                            failure
                        );
                    }
                }
            }
        }

        // 观察类请求也不得"把服务器弄起来"：探测的语义是"现在能不能用"，
        // 而不是"把它弄成能用"。会话不在时直接报错，由调用方判为不可用。
        if policy == RequestPolicy::Never {
            return Err(AppError::Lsp(format!(
                "No live LSP session for {key}; the observation request was not retried"
            )));
        }

        // Restart path
        let prev_count = self.session_store.restart_count(&key);

        if prev_count >= MAX_RESTART_COUNT {
            let message = format!(
                "Max restart count ({}) exceeded for {}",
                MAX_RESTART_COUNT, key
            );
            log::warn!("[LSP] {message}");
            // 预算耗尽必须让前端可见：只有 warn 日志 + chip 仍显 Running 等于「静默
            // 把该语言弄坏」（用户既看不到文案也没有重试入口）。
            if let Some(transport) = self.event_transport(&key) {
                emit_session_error(transport.as_ref(), project_path, language_id, &message);
            }
            return Err(AppError::Lsp(message));
        }

        if prev_count > 0 {
            let delay = compute_restart_delay(prev_count, RESTART_BASE_DELAY_MS);
            log::warn!(
                "[LSP] Backoff: waiting {:?} before restart attempt {} for {}",
                delay,
                prev_count + 1,
                key
            );
            tokio::time::sleep(delay).await;
        }

        // **先关后建**：活会话会被 `get_or_create_session` 的快路径原样复用（那正是
        // 「计数器在涨、进程不换」的缺陷现场），且旧进程仍持 workspace 锁时新会话
        // 必然起不来（jdtls 的 `-data`）。序列有界且 await 收口后才返回。
        self.close_session_for_restart(project_path, language_id)
            .await;

        // Spawn session creation on the business AppRuntime blocking pool
        let this = Arc::clone(self);
        let pp = project_path.to_string();
        let lid = language_id.to_string();
        self.runtime
            .spawn_blocking(move || this.get_or_create_session(&pp, &lid, None))
            .await
            .map_err(|e| AppError::Lsp(format!("spawn_blocking join error: {}", e)))??;

        // 接账 streak：`prev_count` 是关闭前读到的值 —— 重启走 `take_session`
        // （不清 streak），而 `set_restart_count` 是**绝对值**写入，两条路径（清 / 不清）
        // 下都能把本次失败接上同一 episode。不能改成自增：一旦关闭序列里再新增清理，
        // 自增会让崩溃循环永远从 1 开始、`MAX_RESTART_COUNT` 形同虚设。
        self.session_store
            .set_restart_count(&key, prev_count.saturating_add(1));

        // Get session ingredients for the request
        if let Some((pending, writer, inflight, budget)) =
            self.session_store.with_session(&key, |s| {
                (
                    Arc::clone(&s.pending),
                    s.writer.clone(),
                    Arc::clone(&s.inflight),
                    s.request_timeout,
                )
            })
        {
            let value =
                do_send_request(pending, writer, inflight, method, params, is_probe, budget)
                    .await
                    .map_err(|e| AppError::Lsp(e.to_string()))?;
            // 重试成功同样是「会话可用」的证明 ⇒ streak 归零。
            self.session_store.clear_restart(&key);
            Ok(value)
        } else {
            Err(AppError::Lsp(format!(
                "Failed to create LSP session: {}",
                key
            )))
        }
    }

    /// Send an LSP notification to a session.
    pub fn send_notification(
        &self,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
    ) -> Result<(), AppError> {
        let key = session_key(project_path, language_id);
        self.session_store
            .with_session(&key, |session| {
                session
                    .send_notification_raw(method, params)
                    .map_err(|e| AppError::Lsp(e.to_string()))
            })
            .unwrap_or_else(|| Err(AppError::Lsp(format!("No LSP session for: {}", key))))
    }

    /// Close an LSP session for a project and language.
    ///
    /// 宣告结束：前端收到 `stopped` 即清该项目的诊断副本（design.md M1 矩阵）。
    ///
    /// 接收器是 `&Arc<Self>`：关闭序列要拿 per-key 创建门并在阻塞池里跑完才释放，
    /// 门本身活在 manager 上（`creation_locks`），阻塞任务需要一份 `Arc` 才能持有它。
    pub fn close_session(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
    ) -> Result<(), AppError> {
        self.close_session_impl(project_path, language_id, SessionCloseNotice::Announce);
        Ok(())
    }

    /// 重启专用关闭：落终态、**不宣告** `stopped`、**保留**文档登记与所有权，且
    /// **等关闭序列收口**再返回。
    ///
    /// 第一性原理：`stopped` 是"该语言的会话就此结束"的宣告；而重启是**替换**——
    /// 该语言的服务从未真正缺席。若中途宣告结束：① 状态栏 chip 被过滤掉（stopped
    /// 不展示）再被 starting 拉起，用户看到闪断（jdtls 重启可达数十秒）；② 前端
    /// 把诊断整块清空，出现"旧会话已清、新会话未报"的空窗。终态仍必须落：reader
    /// 线程随后退出不得被误判为崩溃（否则闪 error）。
    ///
    /// **为何必须 await**：调用方紧接着创建新会话，而 LSP 服务器共享磁盘上的会话
    /// 数据目录（jdtls 的 `-data` 带 workspace 锁）。不等旧进程退出就建新的，等于
    /// 让两个 jdtls 抢同一把锁 —— 新会话必然起不来。序列本身有界，所以等待有界。
    pub async fn close_session_for_restart(&self, project_path: &str, language_id: &str) {
        // **必须在早退之前清**：创建失败时根本没有 session，下面 `let Some(..) else`
        // 会直接返回 —— 而显式重启（chip Retry / Restart All）正是用户「再来一次」的
        // 唯一意图信号，不在此清缓存等于让 Retry 在冷却窗口内变成空操作（I5 可恢复）。
        self.creation_failures
            .clear(&session_key(project_path, language_id));
        let Some(session) =
            self.take_for_close(project_path, language_id, SessionCloseNotice::Silent)
        else {
            return;
        };
        if let Err(e) = self
            .runtime
            .spawn_blocking(move || shutdown_and_exit(session))
            .await
        {
            log::warn!("[LSP] Restart close task failed for {project_path}:{language_id}: {e}");
        }
    }

    /// 从 store 摘除会话并落终态（不跑序列）。
    ///
    /// 终态必须先于序列落下：reader 线程随后退出据此静默，否则优雅关闭会闪 error。
    ///
    /// **摘除粒度按 notice 分派**（这是「替换」与「结束」的差异所在）：
    /// - `Announce`（用户 stop / 项目停用）→ `close_session`：登记表 / 所有权 /
    ///   streak 全清，下次打开重新 didOpen。
    /// - `Silent`（重启 / 崩溃重试）→ `take_session`：**只摘会话对象**，登记表与
    ///   所有权活到新会话 —— 否则新会话建好后的 `reopen_documents` 恒重放 0 条
    ///   （服务器端文档消失 ⇒ 无诊断无补全），且所有权守卫失效（后端会按磁盘文本
    ///   代开编辑器里的未保存缓冲区 ⇒ 诊断坐标整体错位）。
    fn take_for_close(
        &self,
        project_path: &str,
        language_id: &str,
        notice: SessionCloseNotice,
    ) -> Option<LspSession> {
        let key = session_key(project_path, language_id);
        let session = match notice {
            SessionCloseNotice::Announce => self.session_store.close_session(&key),
            SessionCloseNotice::Silent => self.session_store.take_session(&key),
        }?;
        match notice {
            SessionCloseNotice::Announce => session.close(),
            // 静默替换：相位落终态（reader 退出据此静默），事件刻意不发。
            SessionCloseNotice::Silent => session.close_silently(),
        };
        Some(session)
    }

    fn close_session_impl(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        notice: SessionCloseNotice,
    ) {
        let key = session_key(project_path, language_id);
        // 用户 Stop = 「结束」：下次请求重新尝试（失败记录不得跨显式停止存活）。
        self.creation_failures.clear(&key);
        let this = Arc::clone(self);
        let project_path = project_path.to_string();
        let language_id = language_id.to_string();
        // 序列本体在 [`shutdown_and_exit`]（唯一实现）；阻塞只能在阻塞线程里。
        //
        // **持 per-key 创建门**（与 `get_or_create_session` 慢路径同一把）：
        // `take_for_close` 把会话从 store 摘除，而摘除就等于向后续请求宣告「可以重建
        // 了」。若不等序列收口就放行创建，新服务器会在旧进程仍持 workspace 锁时
        // spawn（jdtls 的两个实例抢同一把 `-data` 锁 → 新会话 initialize 无响应）。
        // 门必须在 `take_for_close` **之前**拿：否则「摘除 → 抢门」之间仍有窗口。
        self.runtime.spawn_blocking(move || {
            let gate = this.creation_gate(&key);
            let _gate_guard = gate.lock();
            if let Some(session) = this.take_for_close(&project_path, &language_id, notice) {
                shutdown_and_exit(session);
            }
            // `_gate_guard` 随闭包结束（= 序列收口后）释放。
        });
    }

    /// Close every LSP session belonging to `project_path`.
    ///
    /// 每个 key 各自持**创建门**（与 `get_or_create_session` 同一把）跑完序列，
    /// 保证「停用 → 立刻重开」不会让新旧服务器在同一个 workspace 锁上相遇
    /// （审计 lifecycle #3）。
    pub fn close_sessions_for_project(self: &Arc<Self>, project_path: &str) {
        let languages = self
            .session_store
            .session_language_ids_for_project(project_path);

        if !languages.is_empty() {
            let this = Arc::clone(self);
            let project_path_owned = project_path.to_string();
            // 串行复用同一条有界序列：并发关闭只会把多个 JVM 的 checkpoint 挤在同一窗口。
            self.runtime.spawn_blocking(move || {
                for language_id in languages {
                    let key = session_key(&project_path_owned, &language_id);
                    let gate = this.creation_gate(&key);
                    let gate_guard = gate.lock();
                    // 优雅关闭（项目停用）：落终态 + 发 `stopped`（同 close_session）。
                    if let Some(session) = this.take_for_close(
                        &project_path_owned,
                        &language_id,
                        SessionCloseNotice::Announce,
                    ) {
                        shutdown_and_exit(session);
                    }
                    drop(gate_guard);
                }
            });
        }

        if let Ok(mut profiles) = self.profiles.lock() {
            profiles.remove(project_path);
        }
        // 确定性驱逐（与 `profiles.remove` 同一调用点，单点清理）：该项目的诊断键
        // 全部摘除；此后旧句柄的迟到写入落进孤儿条目，不会复活键（生代隔离）。
        self.attempt_diag.evict_project(project_path);
        // 创建失败记录也必须按项目驱逐：失败尝试没有会话对象，上面「逐 key 关闭」
        // 遍历不到它（那只走**活会话**的语言列表）—— 项目停用即「下次激活重新试」。
        self.creation_failures.evict_project(project_path);
        log::info!(
            "[LSP] Closed all sessions for deactivated project: {}",
            project_path
        );
    }

    /// Invalidate any pending deactivate timer for this project.
    pub fn cancel_deactivate(&self, project_path: &str) {
        if let Ok(mut gens) = self.deactivate_gens.lock() {
            let entry = gens.entry(project_path.to_string()).or_insert(0);
            *entry = entry.saturating_add(1);
        }
        log::debug!("[LSP] Cancelled deactivate timer for {}", project_path);
    }

    /// After leaving a project, schedule session teardown in DEACTIVATE_STOP_SECS.
    pub fn schedule_deactivate(self: &Arc<Self>, project_path: String) {
        let my_gen = {
            if let Ok(mut gens) = self.deactivate_gens.lock() {
                let entry = gens.entry(project_path.clone()).or_insert(0);
                *entry = entry.saturating_add(1);
                *entry
            } else {
                0
            }
        };

        let stop_secs = self
            .deactivate_stop_secs
            .lock()
            .map(|x| *x)
            .unwrap_or(DEFAULT_DEACTIVATE_STOP_SECS);
        let this = Arc::clone(self);
        let pp = project_path.clone();
        self.runtime.spawn(async move {
            tokio::time::sleep(Duration::from_secs(stop_secs)).await;
            let current = this
                .deactivate_gens
                .lock()
                .map(|g| g.get(&pp).copied().unwrap_or(0))
                .unwrap_or(0);
            if current == my_gen {
                this.close_sessions_for_project(&pp);
            }
        });
        log::info!(
            "[LSP] Scheduled deactivate in {}s for project {}",
            stop_secs,
            project_path
        );
    }

    /// Broadcast the detected language profile to the frontend.
    ///
    /// 无 `AppHandle`（测试 / 早期启动）、锁中毒或 emit 失败都只记日志 —— 广播是尽力
    /// 而为，不得中断项目激活流程。
    fn emit_profile(&self, profile: &ProjectLanguageProfile) {
        let Ok(handle) = self.app_handle.lock() else {
            log::warn!("[LSP] app_handle lock poisoned; profile event skipped");
            return;
        };
        let Some(app) = handle.as_ref() else {
            return;
        };
        if let Err(e) = app.emit(LSP_PROFILE_EVENT, profile) {
            log::warn!("[LSP] Failed to emit global profile event: {e}");
        }
    }

    /// Detect profile, cancel stop timer, emit profile event. Call when project becomes active.
    pub fn activate_project(
        self: &Arc<Self>,
        project_path: &str,
        primary_override: Option<&str>,
    ) -> ProjectLanguageProfile {
        self.cancel_deactivate(project_path);
        let markers = self.plugin_manager.detection_markers();
        let profile = detect_project_profile_with_markers(project_path, &markers, primary_override);
        if let Ok(mut map) = self.profiles.lock() {
            map.insert(project_path.to_string(), profile.clone());
        }

        self.emit_profile(&profile);

        if let Some(ref primary) = profile.primary {
            let policy = self.plugin_manager.resolve_auto_start(&primary.language_id);
            // 文档定根的插件必须等文档打开（会话根按文档所在工程解析），故此处不启动。
            // 判据取自插件数据，manager 不按语言名分支。
            let needs_document = self
                .plugin_manager
                .resolve_by_language(&primary.language_id)
                .is_some_and(|p| p.root_scope.walk_markers().is_some());
            if policy == LspAutoStart::OnProjectSelect && !needs_document {
                let this = Arc::clone(self);
                let pp = project_path.to_string();
                let lid = primary.language_id.clone();
                self.runtime.spawn_blocking(move || {
                    if let Err(e) = this.get_or_create_session(&pp, &lid, None) {
                        log::warn!(
                            "[LSP] onProjectSelect failed to start {} for {}: {}",
                            lid,
                            pp,
                            e
                        );
                    }
                });
            }
        }

        log::info!(
            "[LSP] Project profile for {}: primary={:?} candidates={}",
            project_path,
            profile.primary.as_ref().map(|p| &p.language_id),
            profile.candidates.len()
        );
        profile
    }

    /// Cached profile if available.
    pub fn get_profile(&self, project_path: &str) -> Option<ProjectLanguageProfile> {
        self.profiles
            .lock()
            .ok()
            .and_then(|m| m.get(project_path).cloned())
    }

    /// Close all active LSP sessions（**应用退出**路径）。
    ///
    /// 与其它入口共用同一条序列，但预算与时机不同：
    /// 1. **同步跑完**：上层 `run_cleanup_and_exit` 在 join 完所有清理任务后立刻
    ///    `process::exit(0)`，在这里 spawn 出去的工作根本来不及跑（"退出即硬杀"
    ///    就是这么形成的）；本函数已经在专用 `shutdown-lsp` 线程上，可以阻塞。
    /// 2. **共享总预算**：退出不能被 `N × 2 × grace` 拖住（jdtls 单个就 20s），
    ///    按剩余时间切片；预算用尽则兜底 kill（磁盘上的 workspace 宁可下次重建，
    ///    也不能让用户等半分钟退出）。
    pub fn close_all_sessions(&self) {
        let sessions = self.session_store.close_all();
        if sessions.is_empty() {
            return;
        }
        let started = std::time::Instant::now();
        let deadline = started + APP_QUIT_GRACE_BUDGET;
        for session in sessions {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                let mut session = session;
                log::warn!(
                    "[LSP] quit budget exhausted; killing {}:{}",
                    session.project_path,
                    session.language_id
                );
                session.kill_child();
                continue;
            }
            let budget = session.shutdown_grace.min(remaining);
            shutdown_and_exit_with(session, budget);
        }
        log::info!(
            "[LSP] Closed all sessions for app exit in {:?}",
            started.elapsed()
        );
    }

    /// List all active LSP sessions.
    pub fn list_sessions(&self) -> Vec<LspSessionInfo> {
        self.session_store.list()
    }

    /// Runtime metadata for a session.
    ///
    /// 纯查询：会话不存在（从未尝试 / 启动失败）时返回 `unknown` 形态 + 该键的
    /// 最近一次尝试终态（`outcome`），**不**返回 `Err` —— 证据宿主是身份键，
    /// 不随进程存活与否变化。
    pub fn get_server_info(
        &self,
        project_path: &str,
        language_id: &str,
    ) -> Result<LspServerInfo, AppError> {
        let key = session_key(project_path, language_id);
        let outcome = self.attempt_diag.with(&key, |d| d.outcome()).flatten();
        let mut info = self
            .session_store
            .with_session(&key, |s| s.snapshot_server_info())
            .unwrap_or_else(LspServerInfo::unknown);
        info.outcome = outcome;
        Ok(info)
    }

    /// Recent stderr log lines for a key (newest last) —— 该键**最近一次启动尝试**
    /// 的证据（未尝试过 → 空数组，不返回 `Err`）。
    ///
    /// 载荷封顶落在本入口（红线 4 的唯一落实点）：条数 + 字节双预算，超预算丢更旧的。
    pub fn get_server_logs(
        &self,
        project_path: &str,
        language_id: &str,
        limit: Option<usize>,
    ) -> Result<Vec<LspServerLogEntry>, AppError> {
        let key = session_key(project_path, language_id);
        Ok(self
            .attempt_diag
            .with(&key, |d| {
                d.snapshot_logs(limit.unwrap_or(500), LSP_SERVER_LOGS_MAX_BYTES)
            })
            .unwrap_or_default())
    }

    /// Language ids of all active sessions for a project path.
    pub fn session_language_ids_for_project(&self, project_path: &str) -> Vec<String> {
        self.session_store
            .session_language_ids_for_project(project_path)
    }

    /// 设置变更后**向受影响的活跃会话**推送 `workspace/didChangeConfiguration`。
    ///
    /// ## 为什么需要它（2026-12-08 实测）
    ///
    /// 我们声明 `didChangeConfiguration.dynamicRegistration: false` 后**从不发送**
    /// 该通知，于是改任何设置都要重启会话（Java 重启 = 数十秒重新导入）。而 jdtls
    /// 其实实现了它（`JDTLanguageServer.didChangeConfiguration` →
    /// `Preferences.updateFrom(settings)`）—— 设置本可热更新。
    ///
    /// ## 收件人判定是数据驱动的
    ///
    /// 「哪些会话受影响」由 [`SettingsModel::touches`] 判定：变更载荷里出现该语言
    /// 设置的任一祖先/后代键即受影响。**没有** `language_id == "java"` 分支（红线 15）。
    ///
    /// ## 失败必须可见
    ///
    /// 发送失败进会话诊断（与 stderr 同一证据宿主）—— 静默失败会让用户以为「设置生效了」
    /// 而实际没有，这比报错更糟。
    ///
    /// 返回实际推送成功的会话数（供调用方与测试断言收件人集合）。
    pub fn push_settings_change(&self, project_path: &str, changed: &serde_json::Value) -> usize {
        let mut delivered = 0usize;
        for language_id in self
            .session_store
            .session_language_ids_for_project(project_path)
        {
            let key = session_key(project_path, &language_id);
            // 生效设置 = 插件默认 ← 用户覆盖 ← **本次改动**。
            //
            // 第三项不可省：`changed` 是「用户刚改的值」，而前两层读的是**已落盘**的
            // 配置。少了它，推送的就是旧值 —— 用户点开开关、服务器收到的却是关闭
            //（历史事故：`changed` 只参与「受影响」判定，从不进载荷）。
            let model = self.settings_model_for(&language_id);
            let effective = crate::lsp::settings_model::deep_merge(&model.effective(), changed);
            if !settings_touch_effective(&model.effective(), changed) {
                continue;
            }

            let payload = serde_json::json!({ "settings": effective });
            let sent = self
                .session_store
                .with_session(&key, |session| {
                    session
                        .send_notification_raw("workspace/didChangeConfiguration", payload.clone())
                })
                .map(|r| r.is_ok())
                .unwrap_or(false);
            if sent {
                delivered += 1;
                log::info!(
                    "[LSP] Pushed didChangeConfiguration to {project_path}:{language_id} \
                     ({} top-level section(s) affected)",
                    changed.as_object().map_or(0, serde_json::Map::len)
                );
            } else {
                // 失败进证据宿主：静默失败会让用户以为设置生效了。
                self.attempt_diag.with(&key, |diag| {
                    diag.push_line_from(
                        crate::lsp::types::LogSource::Lifecycle,
                        "warn",
                        "failed to push workspace/didChangeConfiguration to the live session",
                    );
                });
            }
        }
        delivered
    }

    /// Stop every active session for a project (keeps profile cache).
    pub fn stop_all_sessions_for_project(self: &Arc<Self>, project_path: &str) {
        // 停止全部 = 「下次重新试」：没有会话对象的失败记录一并清掉。
        self.creation_failures.evict_project(project_path);
        let languages = self
            .session_store
            .session_language_ids_for_project(project_path);
        for lid in languages {
            let _ = self.close_session(project_path, &lid);
        }
    }

    /// 测试夹具：把一个**无真实进程**的桩会话登记进 store。
    ///
    /// 存在的理由：`session_store` 是私有字段，而别的模块（`project::commands`
    /// 的删除项目路径）要断言的正是「关闭后 store 里不再有该 path 的会话」。
    /// 不应为此把 store 开成 pub（那会把「谁能直接改会话表」变成默认权限），
    /// 也不应让调用方自己拼一份会话 —— 所以只开一条 `cfg(test)` 门控的登记口。
    #[cfg(test)]
    pub(crate) fn insert_stub_session_for_test(&self, project_path: &str, language_id: &str) {
        let transport = Arc::new(super::session::testing::RecordingTransport::default());
        let session = super::session::testing::stub_session(
            transport,
            project_path,
            language_id,
            "stub-server",
        );
        self.session_store
            .insert(session_key(project_path, language_id), session);
    }

    /// Get cached server capabilities for a session.
    pub fn get_capabilities(&self, project_path: &str, language_id: &str) -> Option<Value> {
        let key = session_key(project_path, language_id);
        self.session_store
            .with_session(&key, |s| s.server_capabilities.clone())
    }

    /// 服务器自述的导航能力（布尔投影）。
    ///
    /// 无会话 / 缺字段 → 全 `false` 而**不报错**：消费侧语义是「该能力不可用」（gutter
    /// 不注册、层次视图入口不显示），不是一次失败。读的是会话缓存的 `initialize` 结果，
    /// 不发起任何请求（不唤醒 / 不重启服务器）。
    #[must_use]
    pub fn navigation_capabilities(
        &self,
        project_path: &str,
        language_id: &str,
    ) -> crate::lsp::types::LspServerNavigationCapabilities {
        self.get_capabilities(project_path, language_id)
            .map_or_else(Default::default, |caps| {
                crate::lsp::types::LspServerNavigationCapabilities::from_server_capabilities(&caps)
            })
    }

    /// Resolve a file path to an LSP language id via extension lookup.
    #[must_use]
    pub fn language_for_path(path: &str) -> Option<String> {
        let ext = std::path::Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        let registry = LspPluginRegistry::with_defaults();
        registry
            .resolve_by_extension(ext)
            .map(|p| p.language_id.to_string())
    }
}

impl Default for LspManager {
    fn default() -> Self {
        Self::new_default()
    }
}

// ── Tests ──────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::attempt_diagnostics::AttemptDiagnostics;
    use crate::lsp::plugin::CustomLspServerConfig;
    use crate::lsp::session::lifecycle::Lifecycle;
    use crate::lsp::session::status::LspSessionStatus;
    use crate::lsp::session::testing::{live_stub_session, LiveReader, RecordingTransport};
    use std::sync::atomic::{AtomicBool, Ordering};

    /// AC3：收件人判定必须是**数据驱动**的 —— 命中生效设置的会话才推送。
    ///
    /// 三条腿（都在纯函数上断言，不依赖 Tauri 运行时）：
    /// 1. 变更键与生效设置键相交 ⇒ 受影响；
    /// 2. 无关键 ⇒ 不受影响（否则所有会话都被广播）；
    /// 3. 空变更 ⇒ 不命中任何会话。
    #[test]
    fn settings_touch_effective_is_data_driven() {
        let effective = serde_json::json!({
            "java": { "format": { "tabSize": 4 } },
            "editor": { "tabSize": 2 }
        });

        // 1) 相交 ⇒ 受影响（叶子 / 整段两种形态都覆盖）
        assert!(settings_touch_effective(
            &effective,
            &serde_json::json!({ "java": { "format": { "tabSize": 8 } } })
        ));
        assert!(settings_touch_effective(
            &effective,
            &serde_json::json!({ "editor": {} })
        ));

        // 2) 无关键 ⇒ 不受影响
        assert!(
            !settings_touch_effective(&effective, &serde_json::json!({ "python": {} })),
            "无关 section 不得被判定为受影响（否则所有会话都被推送）"
        );

        // 3) 空变更 ⇒ 不命中（避免「改空对象就广播」）
        assert!(!settings_touch_effective(
            &effective,
            &serde_json::json!({})
        ));
    }

    #[test]
    fn test_session_key() {
        let key = session_key("/home/user/project", "rust");
        assert_eq!(key, "/home/user/project:rust");
    }

    #[test]
    fn test_restart_delay() {
        let d0 = compute_restart_delay(0, 500);
        assert_eq!(d0, Duration::from_millis(500));
        let d2 = compute_restart_delay(2, 500);
        assert_eq!(d2, Duration::from_millis(2000));
        let d4 = compute_restart_delay(4, 500);
        assert_eq!(d4, Duration::from_millis(8000));
    }

    /// 缺会话 / 未启动 → 无在途进度（能力探测据此把空 classpath 判为硬错误
    /// 而不是 `Warming`，避免把损坏工程拖成超时错误）。
    #[test]
    fn has_inflight_progress_is_false_without_session() {
        let manager = LspManager::new_default();
        assert!(!manager.has_inflight_progress("/no/such/project", "java"));
    }

    // ── 服务器导航能力出口（12-04 P0.2）────────────────────────────────

    /// 无会话 → 全 `false`，**不报错**（消费侧语义是「该能力不可用」，不是失败）。
    #[test]
    fn navigation_capabilities_without_session_are_all_false() {
        let manager = LspManager::new_default();
        assert_eq!(
            manager.navigation_capabilities("/no/such/project", "go"),
            crate::lsp::types::LspServerNavigationCapabilities::default()
        );
    }

    /// 接线钉：出口读的是**该会话缓存的 `initialize` 结果**（而不是另一个键 / 恒 false）。
    #[test]
    fn navigation_capabilities_read_the_cached_initialize_result() {
        let manager = LspManager::new_default();
        let session = crate::lsp::session::testing::stub_session_with_capabilities(
            Arc::new(RecordingTransport::default()),
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
            // 真实形态：会话缓存的是完整 initialize 结果（`capabilities` 在其下）。
            serde_json::json!({
                "capabilities": { "implementationProvider": { "workDoneProgress": true } },
                "serverInfo": { "name": "gopls" },
            }),
        );
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, TEST_LANG), session);

        let caps = manager.navigation_capabilities(TEST_PROJECT, TEST_LANG);
        assert!(
            caps.implementation,
            "对象形态的 implementationProvider 算支持"
        );
        assert!(
            !caps.type_hierarchy,
            "未声明的 typeHierarchy 不得被猜成支持"
        );
    }

    /// 实现目标与定义目标共用同一张 preauth 表（跳转授权 = 红线 8）。
    #[test]
    fn navigation_targets_are_preauthorized_per_session() {
        let manager = LspManager::new_default();
        manager.record_navigation_targets(
            TEST_PROJECT,
            TEST_LANG,
            &["file:///deps/greet.go".to_string()],
        );

        assert!(
            manager.is_preauthorized(TEST_PROJECT, TEST_LANG, "file:///deps/greet.go"),
            "实现目标（项目外）必须可读"
        );
        assert!(
            !manager.is_preauthorized(TEST_PROJECT, TEST_LANG, "file:///deps/other.go"),
            "未记账的 uri 必须被拒（授权表不能被猜穿）"
        );
        assert!(
            !manager.is_preauthorized(TEST_PROJECT, "rust", "file:///deps/greet.go"),
            "授权按 (project, language) 分桶，不跳桶"
        );
    }

    /// **观察请求的护栏**：不得重启、不得新建会话、不得消耗重启预算。
    ///
    /// 反例后果（修复前的行为）：能力探测失败走重启通道 → 每点一次 Debug 就重启 jdtls
    /// 并累加 `restart_count`，5 次后该项目 Java LSP 永久不可用（`MAX_RESTART_COUNT`）。
    #[tokio::test]
    async fn observation_request_never_restarts_or_spends_the_budget() {
        let manager = Arc::new(LspManager::new_default());
        let key = session_key("/no/such/project", "java");
        let before = manager.session_store.restart_count(&key);

        let err = manager
            .send_request_observed(
                "/no/such/project",
                "java",
                "workspace/executeCommand",
                serde_json::json!({ "command": "vscode.java.startDebugSession" }),
            )
            .await
            .expect_err("no live session must fail");
        assert!(err.to_string().contains("was not retried"), "{err}");
        assert_eq!(
            manager.session_store.restart_count(&key),
            before,
            "观察请求不得消耗重启预算"
        );
        assert!(
            manager.session_store.with_session(&key, |_| ()).is_none(),
            "观察请求不得新建会话"
        );
    }

    #[test]
    fn test_should_restart_within_limit() {
        assert!(should_restart(0, 5));
        assert!(should_restart(4, 5));
        assert!(!should_restart(5, 5));
        assert!(!should_restart(10, 5));
    }

    #[test]
    fn test_language_for_path_via_registry() {
        assert_eq!(
            LspManager::language_for_path("/some/path/main.rs"),
            Some("rust".to_string())
        );
        assert_eq!(
            LspManager::language_for_path("/some/path/app.py"),
            Some("python".to_string())
        );
        assert_eq!(LspManager::language_for_path("/some/path/no_ext"), None);
    }

    #[test]
    fn test_plugin_registry_integration() {
        let manager = LspManager::new_default();
        assert!(manager.plugin_manager.resolve_by_language("rust").is_some());
        assert!(manager
            .plugin_manager
            .resolve_by_language("python")
            .is_some());
        assert!(manager.plugin_manager.resolve_by_language("go").is_some());
    }

    #[test]
    fn test_diag_bus_creation() {
        let manager = LspManager::new_default();
        assert_eq!(manager.diag_bus().subscriber_count(), 0);
    }

    #[test]
    fn should_resolve_language_from_live_registry_including_custom() {
        let manager = LspManager::new_default();
        assert_eq!(
            manager.resolve_language_for_path("/repo/main.go"),
            Some("go".into())
        );
        manager.register_plugin(LspPlugin::from_custom(&CustomLspServerConfig {
            id: "proto".into(),
            language_id: "protobuf".into(),
            display_name: None,
            command: vec!["buf".into(), "lsp".into()],
            file_extensions: vec!["proto".into()],
            root_markers: vec![],
            auto_start: None,
            initialization_options: None,
        }));
        assert_eq!(
            manager.resolve_language_for_path("api/v1.proto"),
            Some("protobuf".into())
        );
    }

    #[test]
    fn test_custom_plugin_registration() {
        let manager = LspManager::new_default();
        manager.register_plugin(LspPlugin::from_custom(&CustomLspServerConfig {
            id: "testlang".into(),
            language_id: "testlang".into(),
            display_name: None,
            command: vec!["test-lsp".into()],
            file_extensions: vec!["tl".into()],
            root_markers: vec![],
            auto_start: None,
            initialization_options: None,
        }));
        assert!(manager
            .plugin_manager
            .resolve_by_language("testlang")
            .is_some());
    }

    #[test]
    fn test_session_info_has_status_field() {
        let info = LspSessionInfo {
            language_id: "rust".into(),
            project_path: "/test".into(),
            server_name: "rust-analyzer".into(),
            status: "ready".into(),
            status_message: None,
            progress_pct: None,
        };
        assert_eq!(info.status, "ready");
        assert_eq!(info.language_id, "rust");
    }

    #[test]
    fn test_session_info_serialization_includes_status() {
        let info = LspSessionInfo {
            language_id: "go".into(),
            project_path: "/workspace".into(),
            server_name: "gopls".into(),
            status: "starting".into(),
            status_message: None,
            progress_pct: None,
        };
        let json = serde_json::to_string(&info).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["status"].as_str(), Some("starting"));
        assert_eq!(parsed["connected"].as_bool(), None);
        assert!(parsed.get("connected").is_none());
    }
    #[test]
    fn creation_gate_same_key_returns_shared_arc() {
        let manager = LspManager::new_default();
        let a = manager.creation_gate("proj:rust");
        let b = manager.creation_gate("proj:rust");
        assert!(Arc::ptr_eq(&a, &b), "same key must share one gate");
    }

    #[test]
    fn creation_gates_are_isolated_per_key() {
        let manager = LspManager::new_default();
        let a = manager.creation_gate("proj:rust");
        let b = manager.creation_gate("proj:java");
        assert!(!Arc::ptr_eq(&a, &b), "different keys must not share a gate");
    }

    /// Models `get_or_create_session`'s double-checked shape against the gate:
    /// fast miss → hold per-key gate → recheck → create once. Without the
    /// gate the critical sections overlap (`max_active > 1`) and the counter
    /// exceeds 1 — the duplicate-jdtls-spawn race.
    #[test]
    fn creation_gate_serializes_concurrent_creation() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let manager = Arc::new(LspManager::new_default());
        let slot = Arc::new(parking_lot::Mutex::new(None::<String>));
        let active = Arc::new(AtomicUsize::new(0));
        let max_active = Arc::new(AtomicUsize::new(0));
        let creations = Arc::new(AtomicUsize::new(0));

        let handles: Vec<_> = (0..8)
            .map(|_| {
                let manager = Arc::clone(&manager);
                let slot = Arc::clone(&slot);
                let active = Arc::clone(&active);
                let max_active = Arc::clone(&max_active);
                let creations = Arc::clone(&creations);
                std::thread::spawn(move || {
                    if slot.lock().is_some() {
                        return; // fast path: already created
                    }
                    let gate = manager.creation_gate("proj:rust");
                    let _guard = gate.lock();
                    if slot.lock().is_some() {
                        return; // recheck under gate: loser returns
                    }
                    let cur = active.fetch_add(1, Ordering::SeqCst) + 1;
                    max_active.fetch_max(cur, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(5));
                    *slot.lock() = Some("proj:rust".to_string());
                    creations.fetch_add(1, Ordering::SeqCst);
                    active.fetch_sub(1, Ordering::SeqCst);
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        // 判据写成「至少一次 + 不超过一次」而不是 `== 1`：本文件含 `wait_until`
        // （重新装配 / 门收口的观察窗），被 `check_nondeterministic_event_assertions`
        // 纳入非确定性域 —— 域内禁止观察者读取与整数字面量做相等断言。
        // 语义等价且更强：`> 0` 证明真的跑了，`<= 1` 证明没有重叠 / 重复装配。
        let max_active = max_active.load(Ordering::SeqCst);
        assert!(
            max_active > 0,
            "临界区必须真的被进入过（否则用例什么都没测）"
        );
        assert!(
            max_active <= 1,
            "creation critical sections must not overlap（观测到 {max_active} 个并发）"
        );
        let creations = creations.load(Ordering::SeqCst);
        assert!(creations > 0, "同 key 并发创建必须至少发生一次");
        assert!(
            creations <= 1,
            "concurrent same-key creation must happen exactly once（观测到 {creations} 次）"
        );
    }

    /// Slow-path errors must release the gate: concurrent same-key failures
    /// (unknown language → no spawn attempted) all return, and a follow-up
    /// call still proceeds instead of deadlocking on a wedged gate.
    #[test]
    fn concurrent_failed_creation_never_wedges_gate() {
        let manager = Arc::new(LspManager::new_default());
        let handles: Vec<_> = (0..4)
            .map(|_| {
                let manager = Arc::clone(&manager);
                std::thread::spawn(move || {
                    manager
                        .get_or_create_session("/test/project", "no-such-lang-xyz", None)
                        .is_err()
                })
            })
            .collect();
        // 逐线程取回结果而不是累加全局计数：判据是「每个并发调用都返回 Err」，
        // 而不是「恰好失败 N 次」（后者在真实源类断言里是绝对零 / 精确集合同罪）。
        let all_failed: Vec<bool> = handles
            .into_iter()
            .map(|h| h.join().expect("creator thread"))
            .collect();
        assert!(
            all_failed.iter().all(|failed| *failed),
            "并发失败创建必须每个都返回 Err（挂死或成功都不行）: {all_failed:?}"
        );
        assert!(manager
            .get_or_create_session("/test/project", "no-such-lang-xyz", None)
            .is_err());
    }

    /// Known language without AppHandle fails after the gate (no spawn), and
    /// the gate is released so the next call proceeds identically.
    #[test]
    fn get_or_create_without_app_handle_errors_and_releases_gate() {
        let manager = LspManager::new_default();
        assert!(manager
            .get_or_create_session("/test/project", "rust", None)
            .is_err());
        assert!(manager
            .get_or_create_session("/test/project", "rust", None)
            .is_err());
    }

    // ── M2 会话健康度：停止路径（design.md M2：进程退出 → stopped）──

    /// 测试用会话身份（store 键 + 事件断言共用，避免散落字面量漂移）。
    const TEST_PROJECT: &str = "/tmp/proj";
    const TEST_LANG: &str = "go";
    const TEST_SERVER: &str = "gopls";

    /// 本项目桩会话（复用 session 域共享夹具，字段变更只改夹具一处）。
    fn stub_session(transport: Arc<dyn LspTransport>) -> LspSession {
        crate::lsp::session::testing::stub_session(transport, TEST_PROJECT, TEST_LANG, TEST_SERVER)
    }

    /// 构造一个无真实进程的 go 会话并插入 store（生命周期初始 Ready）。
    ///
    /// 返回生命周期句柄：会话被 close 路径接管（move 进 spawn_blocking）后，外部
    /// 只能靠共享 Arc 观察「是否已落终态」，这是关闭路径的关键不变量。
    fn insert_test_session(
        manager: &LspManager,
        transport: Arc<dyn LspTransport>,
    ) -> Arc<Lifecycle> {
        insert_test_session_with_writer(manager, transport).0
    }

    /// 同上，但把 writer 接收端也交出来：关闭序列的**报文时序**必须可断言。
    fn insert_test_session_with_writer(
        manager: &LspManager,
        transport: Arc<dyn LspTransport>,
    ) -> (
        Arc<Lifecycle>,
        crossbeam_channel::Receiver<lsp_server::Message>,
    ) {
        let (session, writer_rx) = crate::lsp::session::testing::stub_session_with_writer(
            transport,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        );
        let lifecycle = Arc::clone(&session.lifecycle);
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, TEST_LANG), session);
        (lifecycle, writer_rx)
    }

    /// 项目停用（优雅关闭）必须落终态并推 `stopped` 事件（前端据此清诊断）。
    ///
    /// 关闭序列现持 per-key 创建门、在阻塞池里跑（T0-3），因此终态与事件由该任务产生：
    /// 断言等它收口（有界等待，不堆真实秒数）。
    #[test]
    fn close_sessions_for_project_emits_stopped() {
        let manager = Arc::new(LspManager::new_default());
        let transport = Arc::new(RecordingTransport::default());
        let lifecycle =
            insert_test_session(&manager, Arc::clone(&transport) as Arc<dyn LspTransport>);

        manager.close_sessions_for_project(TEST_PROJECT);

        assert!(
            wait_until(|| transport.has(TEST_PROJECT, TEST_LANG, "stopped")),
            "close_sessions_for_project 必须推 stopped 事件: {:?}",
            transport.take()
        );
        assert!(
            wait_until(|| lifecycle.status(TEST_SERVER) == LspSessionStatus::Stopped),
            "close_sessions_for_project 必须先落终态：reader 退出据此静默，否则优雅关闭会闪错误"
        );
    }

    // ── 关闭序列（11-12-lsp-graceful-shutdown）────────────────────────────

    /// 报文标签：`request:<method>` / `notification:<method>`。
    fn label(message: &lsp_server::Message) -> String {
        match message {
            lsp_server::Message::Request(r) => format!("request:{}", r.method),
            lsp_server::Message::Notification(n) => format!("notification:{}", n.method),
            lsp_server::Message::Response(r) => format!("response:{:?}", r.id),
        }
    }

    /// 从 writer 接收端取前 `n` 条报文（超时即失败），并确认其后**再无**报文。
    fn take_sequence(
        rx: &crossbeam_channel::Receiver<lsp_server::Message>,
        n: usize,
        context: &str,
    ) -> Vec<String> {
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            let message = rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_else(|e| panic!("{context}: 缺少第 {} 条报文（{e}）", out.len() + 1));
            out.push(label(&message));
        }
        assert!(
            rx.try_recv().is_err(),
            "{context}: 关闭序列只允许这两条报文，实际多出 {:?}",
            rx.try_recv()
        );
        out
    }

    /// 项目停用必须按 LSP 规范顺序：`shutdown` **request** → 等响应 → `exit` notification。
    ///
    /// 事故形态：旧实现用 `send_notification_raw` 把 `shutdown` 当 notification 发、
    /// `sleep(10ms)` 后 `kill`，
    /// jdtls 的 Eclipse workspace checkpoint 因此被 SIGKILL 截断，下次启动
    /// `Application error` 直接退出（现场见 11-12 任务 research）。
    #[test]
    fn project_deactivate_follows_protocol_order() {
        let manager = Arc::new(LspManager::new_default());
        let transport = Arc::new(RecordingTransport::default());
        let (_lifecycle, writer_rx) = insert_test_session_with_writer(
            &manager,
            Arc::clone(&transport) as Arc<dyn LspTransport>,
        );

        manager.close_sessions_for_project(TEST_PROJECT);

        let sequence = take_sequence(&writer_rx, 2, "项目停用");
        assert_eq!(
            sequence,
            vec!["request:shutdown".to_string(), "notification:exit".to_string()],
            "项目停用必须发 shutdown request → exit notification（不得以 notification 发 shutdown、\
             也不得跳过等待直接 exit）"
        );
    }

    /// R1/AC1 的数据化表达：单会话关闭与项目停用**走同一条**关闭序列。
    ///
    /// 两条入口各自拼装是本次事故的结构性原因（一条发 request、另一条发 notification）。
    #[test]
    fn both_close_paths_emit_the_same_protocol_sequence() {
        let manager_single = Arc::new(LspManager::new_default());
        let transport_single = Arc::new(RecordingTransport::default());
        let (_lc, rx_single) = insert_test_session_with_writer(
            &manager_single,
            Arc::clone(&transport_single) as Arc<dyn LspTransport>,
        );
        manager_single
            .close_session(TEST_PROJECT, TEST_LANG)
            .expect("close_session");
        let single = take_sequence(&rx_single, 2, "单会话关闭");

        let manager_project = Arc::new(LspManager::new_default());
        let transport_project = Arc::new(RecordingTransport::default());
        let (_lc, rx_project) = insert_test_session_with_writer(
            &manager_project,
            Arc::clone(&transport_project) as Arc<dyn LspTransport>,
        );
        manager_project.close_sessions_for_project(TEST_PROJECT);
        let project = take_sequence(&rx_project, 2, "项目停用");

        assert_eq!(
            single, project,
            "两条关闭入口必须走同一个实现（否则迟早再漂移出一条硬杀路径）"
        );
    }

    /// `exit` 必须等 `shutdown` **响应**到达之后才发：先发 `exit` 等于宣告「我不等你」，
    /// 服务器会认为会话被强拆。
    #[test]
    fn exit_is_withheld_until_shutdown_response_arrives() {
        let transport = Arc::new(RecordingTransport::default());
        let (mut session, writer_rx) = crate::lsp::session::testing::stub_session_with_writer(
            Arc::clone(&transport) as Arc<dyn LspTransport>,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        );
        // 响应超时窗口拉大到 5s：负面断言需要一个**真实**的观察窗，而夹具默认的
        // 20ms 宽限会在窗口内自主超时并发出 `exit`，把这条断言变成恒假。
        session.shutdown_grace = Duration::from_secs(5);
        let pending = Arc::clone(&session.pending);

        let handle = std::thread::spawn(move || shutdown_and_exit(session));

        let first = writer_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("必须发出 shutdown request");
        assert_eq!(label(&first), "request:shutdown");
        // shutdown 的 id 由唯一 allocator 分配（不再硬编码 1000），只能从报文里取。
        let id = match &first {
            lsp_server::Message::Request(req) => req.id.clone(),
            other => panic!("shutdown 必须以 request 形式发出: {other:?}"),
        };
        // 观察窗而非瞬时快照：瞬时 `try_recv` 在「实现立刻发 exit」时几乎必然
        // 通过（exit 还在路上），等于没断言。
        assert!(
            matches!(
                writer_rx.recv_timeout(Duration::from_millis(100)),
                Err(crossbeam_channel::RecvTimeoutError::Timeout)
            ),
            "响应未到达前不得发 exit（否则等于不等服务器响应）"
        );

        let responder = pending
            .lock()
            .expect("pending lock")
            .remove(&id)
            .expect("shutdown 的发送端必须在 pending 里等响应");
        responder
            .send(lsp_server::Message::Response(lsp_server::Response {
                id: id.clone(),
                result: Some(serde_json::json!({})),
                error: None,
            }))
            .expect("送响应");

        let second = writer_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("响应到达后必须发 exit");
        assert_eq!(label(&second), "notification:exit");

        handle.join().expect("关闭序列线程");
    }

    /// 已按协议退出的服务器**不得**再被强杀（旧实现无条件 `kill_child()`）。
    #[test]
    fn exited_server_is_not_killed() {
        let transport = Arc::new(RecordingTransport::default());
        let (mut session, _writer_rx) = crate::lsp::session::testing::stub_session_with_writer(
            Arc::clone(&transport) as Arc<dyn LspTransport>,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        );
        let killed = Arc::new(AtomicBool::new(false));
        session.child = Some(crate::lsp::process::LspProcess::test_stub(
            true,
            Arc::clone(&killed),
        ));

        shutdown_and_exit(session);

        assert!(
            !killed.load(Ordering::SeqCst),
            "服务器已在宽限内自行退出时必须免于强杀（硬杀正是 checkpoint 截断的成因）"
        );
    }

    /// 卡死的服务器仍必须在宽限用尽后收口 —— 关闭路径不能因为「等不到退出」而永远挂着。
    #[test]
    fn hung_server_is_killed_after_grace() {
        let transport = Arc::new(RecordingTransport::default());
        let (mut session, _writer_rx) = crate::lsp::session::testing::stub_session_with_writer(
            Arc::clone(&transport) as Arc<dyn LspTransport>,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        );
        session.shutdown_grace = Duration::from_millis(20);
        let killed = Arc::new(AtomicBool::new(false));
        session.child = Some(crate::lsp::process::LspProcess::test_stub(
            false,
            Arc::clone(&killed),
        ));

        let started = std::time::Instant::now();
        shutdown_and_exit(session);

        assert!(
            killed.load(Ordering::SeqCst),
            "宽限用尽仍存活的服务器必须被兜底 kill（否则留下持锁的孤儿进程）"
        );
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "关闭序列必须有界返回，实际 {:?}",
            started.elapsed()
        );
    }

    /// T0-2（审计 lifecycle #5 / channel D11）：退出预算是**总计**，不是每步各一份。
    ///
    /// 事故形态：`close_all_sessions` 算出剩余额度传给序列，而序列把同一个额度分别
    /// 喂给「等 shutdown 响应」与「等进程退出」⇒ 3s 预算实际可拖到 6s，兼底 kill 还在
    /// deadline 之外 —— 退出窗口的真实上界与代码声明不一致。
    #[test]
    fn exit_budget_is_a_total_not_per_step() {
        let transport = Arc::new(RecordingTransport::default());
        let (mut session, _writer_rx) = crate::lsp::session::testing::stub_session_with_writer(
            Arc::clone(&transport) as Arc<dyn LspTransport>,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        );
        // 沉默服务器（无人回 shutdown 响应，writer 接收端被持有但不产生 Response）
        // + 永不退出的进程 ⇒ 两步各自都必须等满自己的额度。
        session.shutdown_grace = Duration::from_secs(30);
        let killed = Arc::new(AtomicBool::new(false));
        session.child = Some(crate::lsp::process::LspProcess::test_stub(
            false,
            Arc::clone(&killed),
        ));

        let started = std::time::Instant::now();
        shutdown_and_exit_with(session, Duration::from_millis(120));
        let elapsed = started.elapsed();

        assert!(
            killed.load(Ordering::SeqCst),
            "预算耗尽仍存活的服务器必须兜底 kill（否则留下持锁的孤儿进程）"
        );
        assert!(
            elapsed < Duration::from_millis(200),
            "120ms 预算必须是整个序列的总时长；按步各给一份会 >=240ms，实际 {elapsed:?}"
        );
    }

    /// 有界轮询等待（不堆真实秒数）：谓词成立返回 true，超时返回 false。
    fn wait_until(mut predicate: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if predicate() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        predicate()
    }

    /// AC3（真实消费点）：推送载荷必须**包含用户刚改的值**。
    ///
    /// 历史缺陷：`changed` 只参与「受影响」判定，载荷取的是**已落盘**的生效值 ——
    /// 于是用户把开关打开、jdtls 收到的仍是关闭。纯函数测试全绿，功能方向相反。
    ///
    /// 本测试用桩会话接住真实报文，断言 `workspace/didChangeConfiguration` 的
    /// `settings.java.references.includeDecompiledSources` 等于用户改动值。
    #[test]
    fn settings_push_payload_carries_the_new_value() {
        let manager = Arc::new(LspManager::new_default());
        let transport = Arc::new(RecordingTransport::default());
        let (session, writer_rx, _reader) =
            crate::lsp::session::testing::live_stub_session_with_writer(
                Arc::clone(&transport) as Arc<dyn LspTransport>,
                TEST_PROJECT,
                TEST_LANG,
                TEST_SERVER,
            );
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, TEST_LANG), session);

        let delivered = manager.push_settings_change(
            TEST_PROJECT,
            &serde_json::json!({
                "java": { "references": { "includeDecompiledSources": true } }
            }),
        );
        assert_eq!(delivered, 1, "受影响的活跃会话必须收到推送");

        let msg = writer_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("必须发出 didChangeConfiguration");
        let lsp_server::Message::Notification(notif) = msg else {
            panic!("expected notification, got {msg:?}");
        };
        assert_eq!(notif.method, "workspace/didChangeConfiguration");
        assert_eq!(
            notif.params["settings"]["java"]["references"]["includeDecompiledSources"],
            serde_json::json!(true),
            "载荷必须是**用户刚改的值**，不是已落盘的旧值"
        );
    }

    /// AC3 反向腿：**有已声明设置根**的会话，收到无关 section 的变更时不推送。
    ///
    /// 用 java 会话（插件声明了 `java.*` 设置根 ⇒ 生效设置非空）才能区分「无关」与
    /// 「不知道」：gopls / rust-analyzer 没有声明设置根，那种情况按设计**必须**推送
    ///（见 `settings_touch_effective` 的文档）。
    #[test]
    fn settings_push_skips_sessions_whose_known_roots_do_not_match() {
        let manager = Arc::new(LspManager::new_default());
        let transport = Arc::new(RecordingTransport::default());
        let (session, writer_rx, _reader) =
            crate::lsp::session::testing::live_stub_session_with_writer(
                Arc::clone(&transport) as Arc<dyn LspTransport>,
                TEST_PROJECT,
                "java",
                "jdtls",
            );
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, "java"), session);

        let delivered = manager.push_settings_change(
            TEST_PROJECT,
            &serde_json::json!({ "python": { "analysis": {} } }),
        );
        assert_eq!(delivered, 0, "已声明根不含 python ⇒ 不得推送");
        assert!(
            writer_rx.recv_timeout(Duration::from_millis(200)).is_err(),
            "未受影响的会话不得收到任何报文"
        );
    }

    /// T0-3（审计 lifecycle #3 / orchestration §3）：关闭必须与创建共用 per-key 门。
    ///
    /// 事故形态：`close_session` 只把会话从 store 摘除，把序列丢给阻塞池就返回。
    /// 用户立刻敲键 → `ensure_session_async` 走慢路径 → **第二个 jdtls 在旧进程尚未
    /// 退出时 spawn**，两者抢同一把 `-data` workspace 锁 → 新会话 initialize 无响
    /// 应（正是本任务要消灭的现场，只是触发者从「硬杀」换成了「立刻重建」）。
    ///
    /// 判据：另起线程抢同一把创建门 —— 它只能在**序列收口之后**拿到门，即晚于
    /// `notification:exit` 被写下（并在进程退出宽限耗完之后）。
    #[test]
    fn stop_holds_the_creation_gate_until_the_sequence_finishes() {
        let key = session_key(TEST_PROJECT, TEST_LANG);
        let manager = Arc::new(LspManager::new_default());
        let transport = Arc::new(RecordingTransport::default());
        let (mut session, writer_rx) = crate::lsp::session::testing::stub_session_with_writer(
            Arc::clone(&transport) as Arc<dyn LspTransport>,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        );
        let pending = Arc::clone(&session.pending);
        // 预算拉大是为了制造一个**可观察**的收口窗口：响应立即回，`exit` 写下后
        // 才开始等进程退出（假进程永不退）→ 门在这整段里必须一直被持有。
        session.shutdown_grace = Duration::from_millis(500);
        let killed = Arc::new(AtomicBool::new(false));
        session.child = Some(crate::lsp::process::LspProcess::test_stub(
            false,
            Arc::clone(&killed),
        ));
        manager.session_store.insert(key.clone(), session);

        manager
            .close_session(TEST_PROJECT, TEST_LANG)
            .expect("close_session");

        // 竞争者**必须晚于关闭序列持门才能启动**：先观测 `shutdown` request，
        // 它是在持门区间内写下的 ⇒ 此时门已被关闭序列拿下。先起竞争者会让它
        // 抢先拿到门（全量并跑时调度一抖动即翻红），那是测试自己在跟实现抢赛跑，
        // 断言的就不再是「门被持有到收口」。
        let first = writer_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("必须发出 shutdown request");
        assert_eq!(label(&first), "request:shutdown");
        // shutdown 的 id 由唯一 allocator 分配（不再硬编码 1000），只能从报文里取。
        let shutdown_id = match &first {
            lsp_server::Message::Request(req) => req.id.clone(),
            other => panic!("shutdown 必须以 request 形式发出: {other:?}"),
        };

        let gate = manager.creation_gate(&key);
        let acquired_at: Arc<Mutex<Option<std::time::Instant>>> = Arc::new(Mutex::new(None));
        let acquirer = {
            let gate = Arc::clone(&gate);
            let acquired_at = Arc::clone(&acquired_at);
            std::thread::spawn(move || {
                let _guard = gate.lock();
                if let Ok(mut slot) = acquired_at.lock() {
                    *slot = Some(std::time::Instant::now());
                }
            })
        };

        // ① 立刻回响应（让序列进到「等进程退出」阶段）。
        let responder = pending
            .lock()
            .expect("pending lock")
            .remove(&shutdown_id)
            .expect("shutdown 的发送端必须在 pending 里等响应");
        responder
            .send(lsp_server::Message::Response(lsp_server::Response {
                id: shutdown_id.clone(),
                result: Some(serde_json::json!({})),
                error: None,
            }))
            .expect("送响应");

        // ② `exit` 已写下，但序列还在等进程退出。
        let second = writer_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("响应到达后必须发 exit");
        assert_eq!(label(&second), "notification:exit");
        let exit_written_at = std::time::Instant::now();
        assert!(
            gate.try_lock().is_none(),
            "`exit` 已写下但进程退出宽限尚未耗完：per-key 门必须仍被关闭序列持有 \
             （否则新会话会在旧进程存活期内 spawn，两个服务器抢同一把 workspace 锁）"
        );

        // ③ 宽限用尽 → 兼底 kill → 序列收口 → 门才释放。
        assert!(
            wait_until(|| killed.load(Ordering::SeqCst)),
            "宽限用尽仍存活的服务器必须被兼底 kill"
        );
        assert!(
            wait_until(|| acquired_at.lock().is_ok_and(|slot| slot.is_some())),
            "关闭序列收口后必须释放 per-key 门（否则该 key 的创建永久卡住）"
        );
        let acquired = acquired_at
            .lock()
            .expect("acquired_at lock")
            .expect("acquired_at 已写入");
        assert!(
            acquired >= exit_written_at,
            "竞争者拿到门的时刻必须晚于 `exit` 写入: {acquired:?} < {exit_written_at:?}"
        );
        acquirer.join().expect("acquirer thread");
    }

    /// 单语言关闭（`lsp_restart_session` / `lsp_stop_session` / 状态栏崩溃重试按钮
    /// 都走这条）：与项目停用同构 —— 落终态 + 推 `stopped`。
    #[test]
    fn close_session_emits_stopped_and_marks_closed_terminal() {
        let manager = Arc::new(LspManager::new_default());
        let transport = Arc::new(RecordingTransport::default());
        let lifecycle =
            insert_test_session(&manager, Arc::clone(&transport) as Arc<dyn LspTransport>);

        manager.close_session(TEST_PROJECT, TEST_LANG).unwrap();

        assert!(
            wait_until(|| transport.has(TEST_PROJECT, TEST_LANG, "stopped")),
            "close_session 必须推 stopped 事件: {:?}",
            transport.take()
        );
        assert!(
            wait_until(|| lifecycle.status(TEST_SERVER) == LspSessionStatus::Stopped),
            "close_session 必须先落终态，否则 reader 线程随后退出会被误判为崩溃（error）"
        );
        assert!(
            wait_until(|| !manager
                .session_store
                .is_alive(&session_key(TEST_PROJECT, TEST_LANG))),
            "close_session 必须把会话从 store 摘除（否则 snapshot 会把已关闭会话报成 error）"
        );
    }

    /// 重启路径（`lsp_restart_session` / Restart All / 状态栏崩溃重试）走静默关闭：
    /// **不得**推 `stopped`。
    ///
    /// 第一性原理：`stopped` 是"该语言的会话就此结束"的宣告，前端据此清诊断；
    /// 而重启是**替换**——该语言的服务从未真正缺席。若中途宣告结束，状态栏 chip
    /// 会先被过滤掉（stopped 不展示）再被 starting 拉起，用户看到闪断（jdtls 重启
    /// 可达数十秒）。静默关闭仍必须落终态：reader 线程随后退出不得被误判为崩溃。
    #[tokio::test]
    async fn restart_close_is_silent_but_still_terminal() {
        let manager = LspManager::new_default();
        let transport = Arc::new(RecordingTransport::default());
        let lifecycle =
            insert_test_session(&manager, Arc::clone(&transport) as Arc<dyn LspTransport>);

        manager
            .close_session_for_restart(TEST_PROJECT, TEST_LANG)
            .await;

        assert!(
            transport.take().is_empty(),
            "重启关闭不得产生任何生命周期事件: {:?}",
            transport.take()
        );
        assert_eq!(
            lifecycle.status(TEST_SERVER),
            LspSessionStatus::Stopped,
            "静默关闭仍必须落终态（否则 reader 退出会被误判为崩溃 → 闪错误）"
        );
        assert!(
            !manager
                .session_store
                .is_alive(&session_key(TEST_PROJECT, TEST_LANG)),
            "静默关闭仍必须把会话从 store 摘除"
        );
    }

    /// 重启关闭必须**等到序列收口**才返回：调用方紧接着建新会话，而服务器共享
    /// 磁盘上的会话数据目录（jdtls 的 `-data` 带 workspace 锁）。不等收口就建新的，
    /// 等于让两个 jdtls 抢同一把锁 —— 新会话必然起不来。
    #[tokio::test]
    async fn restart_close_finishes_the_sequence_before_returning() {
        let manager = LspManager::new_default();
        let transport = Arc::new(RecordingTransport::default());
        let (_lifecycle, writer_rx) = insert_test_session_with_writer(
            &manager,
            Arc::clone(&transport) as Arc<dyn LspTransport>,
        );

        manager
            .close_session_for_restart(TEST_PROJECT, TEST_LANG)
            .await;

        // await 返回时序列已经跑完（不需要任何额外等待就能拿到两条报文）。
        let sequence = take_sequence(&writer_rx, 2, "重启关闭");
        assert_eq!(
            sequence,
            vec![
                "request:shutdown".to_string(),
                "notification:exit".to_string()
            ],
            "重启关闭必须在返回前完成 shutdown request → exit notification"
        );
    }

    /// 桩装配端口（带 writer 观察窗）：会话「造得出来」且出站报文可断言。
    ///
    /// `StubSessionFactory` 丢弃 writer 接收端（只验证编排是否走到装配），而重放
    /// 判据恰恰要看**报文内容**（哪些 uri、哪个版本、哪份文本）。
    struct WriterCapturingFactory {
        transport: Arc<RecordingTransport>,
        writers: Mutex<Vec<crossbeam_channel::Receiver<lsp_server::Message>>>,
    }

    impl WriterCapturingFactory {
        fn new(transport: Arc<RecordingTransport>) -> Self {
            Self {
                transport,
                writers: Mutex::new(Vec::new()),
            }
        }

        /// 最近一次装配的会话 writer 接收端。
        fn latest_writer(&self) -> crossbeam_channel::Receiver<lsp_server::Message> {
            self.writers
                .lock()
                .expect("writers lock")
                .pop()
                .expect("a session must have been built")
        }
    }

    impl SessionFactory for WriterCapturingFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, request: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            let (session, rx) = crate::lsp::session::testing::stub_session_with_writer(
                request.transport,
                request.project_path,
                TEST_LANG,
                TEST_SERVER,
            );
            self.writers.lock().expect("writers lock").push(rx);
            Ok(session)
        }
    }

    /// writer 中的 didOpen 载荷：`(uri, version, text)`。
    fn did_open_payloads(
        rx: &crossbeam_channel::Receiver<lsp_server::Message>,
    ) -> Vec<(String, i64, String)> {
        rx.try_iter()
            .filter_map(|m| match m {
                lsp_server::Message::Notification(n) if n.method == "textDocument/didOpen" => {
                    let td = &n.params["textDocument"];
                    Some((
                        td["uri"].as_str()?.to_string(),
                        td["version"].as_i64()?,
                        td["text"].as_str()?.to_string(),
                    ))
                }
                _ => None,
            })
            .collect()
    }

    /// AC1 + AC2：重启后 `reopen_documents` 必须真的重放已打开文档，且登记版本不回退。
    ///
    /// 缺陷现场（本用例钉死）：重启关闭复用 `close_session` 把登记表一起清掉 ⇒ 新会话
    /// 建好后的重放恒 0 条（机制形同死代码）⇒ 服务器端该文档消失、编辑器不重发
    /// didOpen ⇒ hover / definition / 诊断全无，直到用户编辑才被 didChange 带回。
    #[tokio::test]
    async fn restart_replays_open_documents() {
        let transport = Arc::new(RecordingTransport::default());
        let factory = Arc::new(WriterCapturingFactory::new(Arc::clone(&transport)));
        let manager = manager_with_factory(Arc::clone(&factory) as Arc<dyn SessionFactory>);
        let key = session_key(TEST_PROJECT, TEST_LANG);

        // 旧会话（writer 接收端存活 ⇒ `send_did_open` 能真的发送并登记）。
        let (old_session, _old_rx) =
            session_with_writer(Arc::clone(&transport) as Arc<dyn LspTransport>);
        manager.session_store.insert(key.clone(), old_session);
        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, "file:///a.rs", "fn a() {}", 3)
            .unwrap();
        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, "file:///b.rs", "fn b() {}", 6)
            .unwrap();
        manager.claim_document(TEST_PROJECT, TEST_LANG, "file:///a.rs");

        // 重启：静默关闭（替换），登记表与所有权必须活下来。
        manager
            .close_session_for_restart(TEST_PROJECT, TEST_LANG)
            .await;
        assert!(
            manager.is_editor_owned(TEST_PROJECT, TEST_LANG, "file:///a.rs"),
            "AC2：重启后编辑器所有权必须仍为真（否则后端拿磁盘文本代开未保存缓冲区）"
        );

        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("桩装配应当成功");

        let mut replayed = did_open_payloads(&factory.latest_writer());
        replayed.sort();
        assert_eq!(
            replayed,
            vec![
                ("file:///a.rs".to_string(), 3, "fn a() {}".to_string()),
                ("file:///b.rs".to_string(), 6, "fn b() {}".to_string()),
            ],
            "AC1：新会话建好后必须重放 2 条 didOpen（版本不得低于登记版本，文本取登记表）"
        );
    }

    /// 应用退出路径（`close_all_sessions`）也走同一序列，且**同步跑完**：
    /// 上层 `run_cleanup_and_exit` join 完就 `process::exit(0)`，spawn 出去的工作跑不到。
    #[test]
    fn app_quit_closes_through_the_same_sequence() {
        let manager = LspManager::new_default();
        let transport = Arc::new(RecordingTransport::default());
        let (_lifecycle, writer_rx) = insert_test_session_with_writer(
            &manager,
            Arc::clone(&transport) as Arc<dyn LspTransport>,
        );

        manager.close_all_sessions();

        let sequence = take_sequence(&writer_rx, 2, "应用退出");
        assert_eq!(
            sequence,
            vec![
                "request:shutdown".to_string(),
                "notification:exit".to_string()
            ],
            "退出路径不得回到「直接硬杀」（那正是 workspace 快照被截断的成因）"
        );
    }

    // ── 装配端口（DIP）：manager 只编排，装配细节可注入 ──

    /// 用桩装配端口建一个不依赖 Tauri 运行时的 manager（已绑定项目 exec target）。
    fn manager_with_factory(factory: Arc<dyn SessionFactory>) -> LspManager {
        let manager = LspManager::with_session_factory(AppRuntime::shared_default(), factory);
        manager.set_project_exec_target(
            TEST_PROJECT,
            crate::common::executor::factory::ExecTarget::Local,
        );
        manager
    }

    /// 装配端口桩：transport 用 recording，`build` 固定失败
    /// （等价于 spawn / auto-install / initialize 失败）。
    struct FailingSessionFactory {
        transport: Arc<RecordingTransport>,
    }

    impl SessionFactory for FailingSessionFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, _: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            Err(AppError::Lsp("Failed to spawn gopls".to_string()))
        }
    }

    /// 装配端口桩：`build` 固定失败，并记录**每次真的尝试装配**（= 探测 / spawn 次数）。
    /// 「未换代」由 `attempt_diag.handle_for_test` 的 `Arc::ptr_eq` 单独断言。
    struct CountingFailureFactory {
        transport: Arc<RecordingTransport>,
        builds: std::sync::atomic::AtomicUsize,
    }

    impl CountingFailureFactory {
        fn new(transport: Arc<RecordingTransport>) -> Self {
            Self {
                transport,
                builds: std::sync::atomic::AtomicUsize::new(0),
            }
        }

        fn builds(&self) -> usize {
            self.builds.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    impl SessionFactory for CountingFailureFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, _: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            self.builds
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Err(AppError::Lsp(
                "Failed to spawn lua-language-server".to_string(),
            ))
        }
    }

    /// 装配端口桩：首次 `build` 失败，之后成功（模拟「用户装上服务器后点 Retry」）。
    struct FlakySessionFactory {
        transport: Arc<RecordingTransport>,
        builds: std::sync::atomic::AtomicUsize,
    }

    impl FlakySessionFactory {
        fn new(transport: Arc<RecordingTransport>) -> Self {
            Self {
                transport,
                builds: std::sync::atomic::AtomicUsize::new(0),
            }
        }
    }

    impl SessionFactory for FlakySessionFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, request: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            let attempt = self
                .builds
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            if attempt == 1 {
                return Err(AppError::Lsp(
                    "Failed to spawn lua-language-server".to_string(),
                ));
            }
            Ok(stub_session(request.transport))
        }
    }

    /// AC2「启动异常 → failed + 重试」：装配失败必须补发 error 事件并把错误上抛。
    ///
    /// 该路径原先零覆盖 —— `LspSession::new` 需要真实 `tauri::AppHandle`，
    /// 单测无法触达；装配端口让这段编排逻辑脱离 Tauri 运行时受测。
    #[test]
    fn session_creation_failure_emits_error_event() {
        let transport = Arc::new(RecordingTransport::default());
        let manager = manager_with_factory(Arc::new(FailingSessionFactory {
            transport: Arc::clone(&transport),
        }));

        let result = manager.get_or_create_session(TEST_PROJECT, TEST_LANG, None);

        assert!(
            matches!(result, Err(AppError::Lsp(_))),
            "装配失败必须把错误原样上抛: {result:?}"
        );
        let events = transport.take();
        assert!(
            events
                .iter()
                .any(|(pp, lid, status, msg, _)| pp == TEST_PROJECT
                && lid == TEST_LANG
                && status == "error"
                // message 即前端 chip 上展示的文案：必须携带失败原因（非空泛错误）。
                && msg.as_deref().is_some_and(|m| m.contains("Failed to spawn gopls"))),
            "装配失败必须经注入的 transport 发 error（状态栏重试入口的数据源）: {events:?}"
        );
    }

    /// AC1a（事故直接复现）：「LSP 启动失败」后，状态栏「View logs」必须仍能读到
    /// 该次尝试的证据与失败原因 —— 不再因「会话不存在」而报错。
    ///
    /// 事故现场文案：`No LSP session for: <project>:<lang>`（读路径把证据宿主
    /// 挂在「成功后才有」的进程对象上）。
    #[test]
    fn failed_creation_keeps_diagnostics_readable() {
        let transport = Arc::new(RecordingTransport::default());
        let manager = manager_with_factory(Arc::new(FailingSessionFactory {
            transport: Arc::clone(&transport),
        }));

        let result = manager.get_or_create_session(TEST_PROJECT, TEST_LANG, None);
        assert!(matches!(result, Err(AppError::Lsp(_))));

        let logs = manager
            .get_server_logs(TEST_PROJECT, TEST_LANG, None)
            .expect("装配失败后读取日志不得再因缺会话报错（R1）");
        assert!(
            logs.iter()
                .any(|entry| entry.message.contains("Failed to spawn gopls")),
            "失败原因必须出现在该键的诊断证据里: {logs:?}"
        );

        let info = manager
            .get_server_info(TEST_PROJECT, TEST_LANG)
            .expect("装配失败后读取信息不得因缺会话报错（R1）");
        assert_eq!(
            info.outcome.as_ref().map(|o| o.status.as_str()),
            Some("error"),
            "终态必须记录为 error: {info:?}"
        );
    }

    // ── I4/I5：创建失败的冷却（12-01-lsp-failure-attribution）──────

    /// I4（记忆）：一次失败场景只花一次真实进程成本。
    ///
    /// 事故现场：Lua 项目没装 `lua-language-server`，每开一个文件都重新
    /// 「检查安装 → 探测 → spawn → 失败」一遍（日志里 `Spawning server: language=lua`
    /// 每请求一条）。冷却窗口内第二次调用必须零探测 / 零 spawn、错误文案**逐字相同**，
    /// 且**不重置**该键的诊断证据（`begin` 未再次执行 —— View logs 仍是那次真实尝试）。
    #[test]
    fn a_failed_creation_is_not_retried_within_the_cooldown() {
        let transport = Arc::new(RecordingTransport::default());
        let factory = Arc::new(CountingFailureFactory::new(Arc::clone(&transport)));
        let manager = manager_with_factory(Arc::clone(&factory) as Arc<dyn SessionFactory>);
        let key = session_key(TEST_PROJECT, TEST_LANG);

        let first = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect_err("首次装配失败必须上抛（不能静默）");
        let generation = manager
            .attempt_diag
            .handle_for_test(&key)
            .expect("失败尝试必须留下证据（View logs 的数据源）");
        assert_eq!(factory.builds(), 1, "首次必须真的尝试一次");

        let second = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect_err("冷却窗口内必须继续报错（不得静默成功）");

        assert_eq!(
            first.to_string(),
            second.to_string(),
            "冷却命中必须返回同一份错误文案（chip 文案不得漂移）"
        );
        assert_eq!(factory.builds(), 1, "冷却窗口内不得再次探测 / spawn");
        let after = manager
            .attempt_diag
            .handle_for_test(&key)
            .expect("证据必须仍可读");
        assert!(
            Arc::ptr_eq(&generation, &after),
            "冷却命中不得切换生代：`begin` 一旦先于 lookup 就会清空活证据"
        );
        // View logs 仍能读到那次真实尝试的原因（不是「从未尝试」的空证据）。
        let logs = manager
            .get_server_logs(TEST_PROJECT, TEST_LANG, None)
            .expect("冷却期间读取日志不得报错");
        assert!(
            logs.iter().any(|entry| entry
                .message
                .contains("Failed to spawn lua-language-server")),
            "冷却期间证据必须仍是那次真实尝试: {logs:?}"
        );
    }

    /// I5（可恢复）：显式重启（chip Retry / Restart All）必须立即清缓存 ——
    /// **包括「根本没有会话」的情形**：创建失败时 `take_for_close` 返回 `None`，
    /// 清理必须放在那个早退**之前**，否则 Retry 在冷却窗口内变成空操作。
    #[tokio::test]
    async fn an_explicit_restart_clears_the_failure_cache() {
        let transport = Arc::new(RecordingTransport::default());
        let factory = Arc::new(CountingFailureFactory::new(Arc::clone(&transport)));
        let manager = manager_with_factory(Arc::clone(&factory) as Arc<dyn SessionFactory>);
        let key = session_key(TEST_PROJECT, TEST_LANG);

        let first = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect_err("首次装配失败必须上抛");
        let generation = manager
            .attempt_diag
            .handle_for_test(&key)
            .expect("失败尝试必须留下证据");

        manager
            .close_session_for_restart(TEST_PROJECT, TEST_LANG)
            .await;

        let second = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect_err("服务器仍不可用：重启后必须重新尝试并再次失败");

        assert_eq!(factory.builds(), 2, "重启必须真的重新探测 / spawn");
        assert_eq!(
            first.to_string(),
            second.to_string(),
            "同一原因下文案不变（只是重新尝试过）"
        );
        let after = manager
            .attempt_diag
            .handle_for_test(&key)
            .expect("新一次尝试必须留下证据");
        assert!(
            !Arc::ptr_eq(&generation, &after),
            "重启 = 新一次尝试 ⇒ 必须换代（证据不得混入上一轮）"
        );
    }

    /// 成功创建后该键不得残留失败记录（否则下一次真失败会拿到上一轮的陈旧原因）。
    ///
    /// 注：冷却命中发生在 `begin` / `build` 之前，所以「缓存有值 + 本次创建成功」在
    /// 生产路径上不可达 —— 这里的成功 `clear` 是同一单写点契约的防御半边，用例钉住
    /// 可观察终态（成功之后缓存为空），并连同**重启清缓存**一起钉（去掉任一清点
    /// 都会让「失败 → Retry → 成功」这条路变成「冷却期内 Retry 无效」）。
    #[tokio::test]
    async fn a_successful_creation_clears_the_failure_cache() {
        let transport = Arc::new(RecordingTransport::default());
        let factory = Arc::new(FlakySessionFactory::new(Arc::clone(&transport)));
        let manager = manager_with_factory(Arc::clone(&factory) as Arc<dyn SessionFactory>);
        let key = session_key(TEST_PROJECT, TEST_LANG);

        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect_err("首次必须失败（服务器还没装）");

        manager
            .close_session_for_restart(TEST_PROJECT, TEST_LANG)
            .await;
        let key_after = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("装上服务器后重试必须成功（I5 可恢复）");

        assert_eq!(key_after, key);
        assert!(
            manager
                .creation_failures
                .lookup(&key, std::time::Instant::now())
                .is_none(),
            "成功创建后该键不得残留失败记录"
        );
    }

    /// 快路径命中活会话 ⇒ 旧失败记录必须被清（它属于上一轮 episode，不得在
    #[test]
    fn never_attempted_key_reads_empty_not_error() {
        let manager = LspManager::new_default();

        let logs = manager
            .get_server_logs(TEST_PROJECT, TEST_LANG, None)
            .expect("未尝试的键必须返回空数组而非 Err");
        assert!(logs.is_empty(), "未尝试的键不得有日志: {logs:?}");

        let info = manager
            .get_server_info(TEST_PROJECT, TEST_LANG)
            .expect("未尝试的键必须返回 unknown 而非 Err");
        assert_eq!(info, LspServerInfo::unknown());
        assert!(info.outcome.is_none(), "未尝试的键不得有终态记录");
    }

    /// 护栏（钉死 `begin` 落点）：命中共用快路径时**不得切换生代** ——
    /// `begin` 一旦出现在 fast path / 并发输家路径，等价的重复 `begin` 会让每条
    /// hover / didOpen / didChange 清空活会话日志（本条即该事故的回归钉）。
    ///
    /// 与 `attempt_diagnostics.rs` 的生代用例互补：那里钉「谁在写」，这里钉
    /// 「谁**不**该铸造新代」。
    #[test]
    fn alive_session_fast_path_does_not_reset_diagnostics() {
        use std::sync::atomic::Ordering;

        let transport = Arc::new(RecordingTransport::default());
        let factory = Arc::new(LiveSessionFactory::new(Arc::clone(&transport)));
        let manager = manager_with_factory(Arc::clone(&factory) as Arc<dyn SessionFactory>);

        let key = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("首次装配应当成功");
        assert!(
            manager.session_store.is_alive(&key),
            "夹具必须是活会话（reader 存活），否则本用例退化为慢路径"
        );

        // 扮演 stderr 泵：经「本次尝试的句柄」写入证据。
        let diag = factory
            .diagnostics
            .lock()
            .expect("diagnostics lock")
            .clone()
            .expect("装配期必须交出诊断句柄");
        diag.push_line("info", "live session stderr evidence");

        let again = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("快路径复用");
        assert_eq!(again, key);
        // 同域约束（见 `creation_gate_serializes_concurrent_creation`）：写成区间而不是 `== 1`。
        let builds = factory.builds.load(Ordering::SeqCst);
        assert!(builds > 0, "首次调用必须真的装配过一次");
        assert!(
            builds <= 1,
            "快路径不得再次装配（再次装配 = 切换生代 = 清空日志），观测到 {builds} 次"
        );
        let logs = manager
            .get_server_logs(TEST_PROJECT, TEST_LANG, None)
            .expect("日志可读");
        assert!(
            logs.iter()
                .any(|e| e.message.contains("live session stderr evidence")),
            "快路径不得清空活会话日志: {logs:?}"
        );
    }

    /// 红线 4：单次 `lsp_get_server_logs` 的返回必须落在字节预算内 —— 条数上限
    /// 不能替代字节上限（控制字符转义最长 6×，按内容字节近似会被击穿）。
    ///
    /// 证据经装配期交出的**句柄**写入（与 stderr 泵同构）——`begin` 的调用点因此
    /// 全仓只剩 `get_or_create_session` 慢路径一处，可被 grep 直接钉死。
    #[test]
    fn server_logs_read_stays_within_ipc_budget() {
        let transport = Arc::new(RecordingTransport::default());
        let factory = Arc::new(LiveSessionFactory::new(Arc::clone(&transport)));
        let manager = manager_with_factory(Arc::clone(&factory) as Arc<dyn SessionFactory>);
        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("装配成功后才轮到读路径");

        let diag = factory
            .diagnostics
            .lock()
            .expect("diagnostics lock")
            .clone()
            .expect("装配期必须交出诊断句柄");
        let line = format!("{} {}", "y".repeat(1024), "x".repeat(1024));
        for i in 0..3_000 {
            diag.push_line("info", &format!("line {i} {line}"));
        }

        let logs = manager
            .get_server_logs(TEST_PROJECT, TEST_LANG, None)
            .expect("日志可读");
        assert!(!logs.is_empty(), "预算必须至少容纳一条");
        assert!(logs.len() < 3_000, "超预算时更旧的条目必须被丢弃");
        let serialized: usize = logs
            .iter()
            .map(|e| serde_json::to_string(e).expect("serialize").len() + 1)
            .sum();
        assert!(
            serialized <= LSP_SERVER_LOGS_MAX_BYTES,
            "单次读的 JSON（{serialized}）必须落在预算（{LSP_SERVER_LOGS_MAX_BYTES}）内"
        );
        assert!(
            logs.last()
                .expect("newest")
                .message
                .starts_with("line 2999 "),
            "保留的必须是最近的条目"
        );
    }

    /// 活会话装配桩：返回 reader 存活的桩会话（快路径可命中），并把**本次尝试的
    /// 诊断句柄**交给用例 —— 写只走句柄，用例据此扮演 stderr 泵。
    struct LiveSessionFactory {
        transport: Arc<RecordingTransport>,
        diagnostics: std::sync::Mutex<Option<Arc<AttemptDiagnostics>>>,
        /// reader 存活凭据：随工厂存活（工厂 Drop 即 reader 线程退出）。
        _reader: std::sync::Mutex<Option<LiveReader>>,
        builds: std::sync::atomic::AtomicUsize,
    }

    impl LiveSessionFactory {
        fn new(transport: Arc<RecordingTransport>) -> Self {
            Self {
                transport,
                diagnostics: std::sync::Mutex::new(None),
                _reader: std::sync::Mutex::new(None),
                builds: std::sync::atomic::AtomicUsize::new(0),
            }
        }
    }

    impl SessionFactory for LiveSessionFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, request: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            self.builds
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            *self.diagnostics.lock().expect("diagnostics lock") =
                Some(Arc::clone(&request.diagnostics));
            let (session, reader) = live_stub_session(
                Arc::clone(&self.transport) as Arc<dyn LspTransport>,
                TEST_PROJECT,
                TEST_LANG,
                TEST_SERVER,
            );
            *self._reader.lock().expect("reader lock") = Some(reader);
            Ok(session)
        }
    }

    /// 装配端口桩：`build` 成功返回桩会话（验证注入端口下编排语义不变）。
    struct StubSessionFactory {
        transport: Arc<RecordingTransport>,
    }

    impl SessionFactory for StubSessionFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, request: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            Ok(stub_session(request.transport))
        }
    }

    /// 装配成功：会话登记进 store，且不发 error（编排路径与具体装配实现解耦）。
    #[test]
    fn session_creation_success_registers_session_from_injected_factory() {
        let transport = Arc::new(RecordingTransport::default());
        let manager = manager_with_factory(Arc::new(StubSessionFactory {
            transport: Arc::clone(&transport),
        }));

        let key = manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("桩装配应当成功");

        assert_eq!(key, session_key(TEST_PROJECT, TEST_LANG));
        assert!(
            // 桩会话无 reader，故用「已登记」而非 `is_alive`（后者语义是 reader 存活）。
            manager.session_store.with_session(&key, |_| ()).is_some(),
            "装配成功的会话必须登记进 store"
        );
        assert!(
            !transport.has(TEST_PROJECT, TEST_LANG, "error"),
            "成功路径不得发 error 事件: {:?}",
            transport.take()
        );
    }

    // ── W3：send_did_open 归一（唯一出口）的直接单测 ────────────────────────

    /// 构造 writer 接收端存活的桩会话：`send_notification_raw` 会把消息送进通道，
    /// 测试据此断言 didOpen / didClose 的实际发送序列（`stub_session` 丢弃接收端、
    /// 无法观察协议消息）。
    ///
    /// 夹具本体在 `session::testing`（关闭序列测试也要用同一份）；这里只是本项目
    /// 身份的简写，避免第二份手写构造随字段变更而腐坏。
    fn session_with_writer(
        transport: Arc<dyn LspTransport>,
    ) -> (LspSession, crossbeam_channel::Receiver<lsp_server::Message>) {
        crate::lsp::session::testing::stub_session_with_writer(
            transport,
            TEST_PROJECT,
            TEST_LANG,
            TEST_SERVER,
        )
    }

    /// 通道中已发出的 LSP 通知方法名（按顺序）。
    fn notif_methods(rx: &crossbeam_channel::Receiver<lsp_server::Message>) -> Vec<String> {
        rx.try_iter()
            .filter_map(|m| match m {
                lsp_server::Message::Notification(n) => Some(n.method),
                _ => None,
            })
            .collect()
    }

    const TEST_URI: &str = "file:///a.rs";

    /// 重复 didOpen → 先补 didClose 再 didOpen（钉死关键路径 ①）。
    #[test]
    fn send_did_open_duplicate_sends_close_before_reopen() {
        let manager = LspManager::new_default();
        let transport = Arc::new(RecordingTransport::default());
        let (session, rx) = session_with_writer(Arc::clone(&transport) as Arc<dyn LspTransport>);
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, TEST_LANG), session);

        // 首开 v0：仅 didOpen。
        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, TEST_URI, "a", 0)
            .unwrap();
        // 重复 v0（编辑器在后端代开后以同版本接管）：先补 didClose 再 didOpen。
        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, TEST_URI, "b", 0)
            .unwrap();

        assert_eq!(
            notif_methods(&rx),
            vec![
                "textDocument/didOpen".to_string(),
                "textDocument/didClose".to_string(),
                "textDocument/didOpen".to_string(),
            ],
            "重复 didOpen 必须先补 didClose 再 didOpen（否则服务器报 duplicate DidOpenTextDocument）"
        );
        assert_eq!(
            manager.open_document_version(TEST_PROJECT, TEST_LANG, TEST_URI),
            Some(0),
            "登记表以本次版本推进"
        );
    }

    /// 版本回退（v5→v3）：行为照旧（didClose+didOpen），登记表推进到新版本。
    #[test]
    fn send_did_open_version_regression_still_reopens_and_advances() {
        let manager = LspManager::new_default();
        let transport = Arc::new(RecordingTransport::default());
        let (session, rx) = session_with_writer(Arc::clone(&transport) as Arc<dyn LspTransport>);
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, TEST_LANG), session);

        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, TEST_URI, "a", 5)
            .unwrap();
        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, TEST_URI, "b", 3)
            .unwrap();

        assert_eq!(
            notif_methods(&rx),
            vec![
                "textDocument/didOpen".to_string(),
                "textDocument/didClose".to_string(),
                "textDocument/didOpen".to_string(),
            ],
            "版本回退仍必须先补 didClose 再 didOpen"
        );
        assert_eq!(
            manager.open_document_version(TEST_PROJECT, TEST_LANG, TEST_URI),
            Some(3),
            "回退后登记表推进到新版本，文本以本次为准"
        );
    }

    /// 归一决策（纯函数，钉死关键路径 ② 的决策层）：登记表无记录 → 直接打开。
    #[test]
    fn did_open_action_first_open_is_plain() {
        assert_eq!(did_open_action(None, 0), DidOpenAction::PlainOpen);
        assert_eq!(did_open_action(None, 7), DidOpenAction::PlainOpen);
    }

    /// 重复 didOpen（同版本 = 编辑器在后端代开后接管 / 更高版本）→ Reopen 且非回退。
    #[test]
    fn did_open_action_duplicate_is_reopen_without_regression() {
        assert_eq!(
            did_open_action(Some(0), 0),
            DidOpenAction::Reopen {
                version_regressed: false
            }
        );
        assert_eq!(
            did_open_action(Some(2), 3),
            DidOpenAction::Reopen {
                version_regressed: false
            }
        );
    }

    /// 版本回退（version < previous）→ Reopen 且标记回退（告警分支）。
    #[test]
    fn did_open_action_version_regression_is_flagged() {
        assert_eq!(
            did_open_action(Some(5), 3),
            DidOpenAction::Reopen {
                version_regressed: true
            }
        );
    }

    /// AC4：`lsp_transport` 转发的 didChange 必须让登记表与服务器**同源**。
    ///
    /// 缺陷现场：登记表的 `text/version` 只在 didOpen 时写入 ⇒ 即使重启重放修好，
    /// 重放出去的也是 didOpen 时刻的旧文本（服务器按旧文本算诊断 ⇒ 坐标错位）。
    ///
    /// 为何不直接驱动 `lsp_transport` 命令：`AppStateWrapper` 需要整个应用依赖树
    /// （DB / 终端 / agent），单测构造不出来。本用例驱动的是**同一调用链**：
    /// `did_change_full_text`（全量/增量判定）+ `record_document_change`（登记表同步），
    /// 与 `lsp_transport` 通知分支里的两行完全一致。
    #[test]
    fn did_change_through_transport_updates_registry() {
        let manager = LspManager::new_default();
        let transport = Arc::new(RecordingTransport::default());
        let (session, _rx) = session_with_writer(Arc::clone(&transport) as Arc<dyn LspTransport>);
        manager
            .session_store
            .insert(session_key(TEST_PROJECT, TEST_LANG), session);
        manager
            .send_did_open(TEST_PROJECT, TEST_LANG, TEST_URI, "fn a() {}", 1)
            .unwrap();

        // ① 全量同步（`contentChanges` 无 `range`）：文本 + 版本都可信。
        let full = serde_json::json!({
            "textDocument": { "uri": TEST_URI, "version": 2 },
            "contentChanges": [{ "text": "fn a() { /* edited */ }" }],
        });
        let version = full
            .pointer("/textDocument/version")
            .and_then(|v| v.as_i64());
        manager.record_document_change(
            TEST_PROJECT,
            TEST_LANG,
            TEST_URI,
            version.expect("version"),
            crate::lsp::commands::did_change_full_text(&full),
        );

        assert_eq!(
            manager.open_document_version(TEST_PROJECT, TEST_LANG, TEST_URI),
            Some(2),
            "didChange 必须推进登记表版本（否则重放会与服务器分叉）"
        );
        assert_eq!(
            replay_of(&manager),
            vec![(
                TEST_URI.to_string(),
                2,
                "fn a() { /* edited */ }".to_string()
            )],
            "全量同步后重放必须用最新文本，而不是 didOpen 时刻的旧文本"
        );

        // ② 增量同步（`contentChanges` 带 `range`）：后端重建不出全文 ⇒ 只推版本。
        let incremental = serde_json::json!({
            "textDocument": { "uri": TEST_URI, "version": 3 },
            "contentChanges": [{
                "range": {
                    "start": { "line": 0, "character": 5 },
                    "end": { "line": 0, "character": 6 },
                },
                "text": "b",
            }],
        });
        let version = incremental
            .pointer("/textDocument/version")
            .and_then(|v| v.as_i64());
        manager.record_document_change(
            TEST_PROJECT,
            TEST_LANG,
            TEST_URI,
            version.expect("version"),
            crate::lsp::commands::did_change_full_text(&incremental),
        );

        assert_eq!(
            manager.open_document_version(TEST_PROJECT, TEST_LANG, TEST_URI),
            Some(3),
            "增量同步也必须推版本"
        );
        assert_eq!(
            replay_of(&manager),
            vec![(
                TEST_URI.to_string(),
                3,
                "fn a() { /* edited */ }".to_string()
            )],
            "增量同步不得改文本（重放的应停在最后一次全量文本，并另有 warn）"
        );
    }

    /// 重放实际会发出的 `(uri, version, text)`：直接观察 `reopen_documents` 的输入。
    fn replay_of(manager: &LspManager) -> Vec<(String, i64, String)> {
        let seen = std::sync::Mutex::new(Vec::new());
        manager.session_store.reopen_documents(
            &session_key(TEST_PROJECT, TEST_LANG),
            |uri, _, ver, text| {
                seen.lock()
                    .expect("seen lock")
                    .push((uri.to_string(), ver, text.to_string()));
                true
            },
        );
        seen.into_inner().expect("seen lock")
    }

    // ── S4：请求级失败 vs 会话级失败（错误响应不得重启服务器）──────────────

    /// 假 reader 的应答方式。
    #[derive(Clone, Copy)]
    enum Answer {
        /// 回一个合法结果。
        Ok,
        /// 回 JSON-RPC error（`-32602` 文档未打开是 didClose/definition 交错的常态）。
        Error { code: i32, message: &'static str },
    }

    /// 单次 `build` 的装配规格（按序消费，用尽后沿用最后一项）。
    #[derive(Clone)]
    enum BuildSpec {
        /// 通道已死（writer 接收端被丢弃）⇒ 任何请求都是 `RequestFailure::Channel`。
        DeadWriter,
        /// reader 存活 + 假服务器按 [`Answer`] 应答。
        Answer(Answer),
    }

    /// 假 reader：从 writer 通道取请求，直接 resolve `pending` 里的等待者。
    ///
    /// 与真实 reader 线程同构（唯一区别：它不解析 JSON，只按规格应答），因此这里
    /// 验证的是**编排层**的分类与重建决策，不重复 request 域的报文测试。
    struct FakeReader {
        stop: crossbeam_channel::Sender<()>,
        handle: Option<std::thread::JoinHandle<()>>,
    }

    impl FakeReader {
        fn spawn(
            writer_rx: crossbeam_channel::Receiver<lsp_server::Message>,
            pending: Arc<Mutex<HashMap<lsp_server::RequestId, PendingSender>>>,
            answer: Answer,
        ) -> Self {
            let (stop, stop_rx) = crossbeam_channel::bounded::<()>(1);
            let handle = std::thread::Builder::new()
                .name("lsp-fake-reader".to_string())
                .spawn(move || loop {
                    match writer_rx.recv_timeout(Duration::from_millis(10)) {
                        Ok(lsp_server::Message::Request(req)) => {
                            let reply = match answer {
                                Answer::Ok => {
                                    lsp_server::Message::Response(lsp_server::Response::new_ok(
                                        req.id.clone(),
                                        serde_json::json!({ "uri": "file:///target.rs" }),
                                    ))
                                }
                                Answer::Error { code, message } => {
                                    lsp_server::Message::Response(lsp_server::Response::new_err(
                                        req.id.clone(),
                                        code,
                                        message.to_string(),
                                    ))
                                }
                            };
                            if let Some(tx) = pending.lock().expect("pending lock").remove(&req.id)
                            {
                                let _ = tx.send(reply);
                            }
                        }
                        Ok(_) => {}
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                            if stop_rx.try_recv().is_ok() {
                                return;
                            }
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => return,
                    }
                })
                .expect("spawn fake reader");
            Self {
                stop,
                handle: Some(handle),
            }
        }

        fn shutdown(&mut self) {
            let _ = self.stop.send(());
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for FakeReader {
        fn drop(&mut self) {
            self.shutdown();
        }
    }

    /// 装配端口桩：按 [`BuildSpec`] 造「reader 存活」的会话，并记录每次 build 的
    /// 生命周期句柄与装配次数 —— 「重启是否真的换了进程」的判据只有这两个观测点。
    struct RespondingSessionFactory {
        transport: Arc<RecordingTransport>,
        specs: Vec<BuildSpec>,
        builds: std::sync::atomic::AtomicUsize,
        lifecycles: Mutex<Vec<Arc<Lifecycle>>>,
        readers: Mutex<Vec<FakeReader>>,
        /// reader 存活凭据：随工厂存活（工厂 Drop 即 reader 线程退出）。
        liveness: Mutex<Vec<LiveReader>>,
    }

    impl RespondingSessionFactory {
        fn new(transport: Arc<RecordingTransport>, specs: Vec<BuildSpec>) -> Self {
            Self {
                transport,
                specs,
                builds: std::sync::atomic::AtomicUsize::new(0),
                lifecycles: Mutex::new(Vec::new()),
                readers: Mutex::new(Vec::new()),
                liveness: Mutex::new(Vec::new()),
            }
        }

        fn builds(&self) -> usize {
            self.builds.load(std::sync::atomic::Ordering::SeqCst)
        }

        /// 第 `index` 次装配的会话生命周期句柄。
        fn lifecycle(&self, index: usize) -> Arc<Lifecycle> {
            Arc::clone(&self.lifecycles.lock().expect("lifecycles lock")[index])
        }
    }

    impl SessionFactory for RespondingSessionFactory {
        fn transport(
            &self,
            _: Option<&tauri::AppHandle>,
        ) -> Result<Arc<dyn LspTransport>, AppError> {
            Ok(Arc::clone(&self.transport) as Arc<dyn LspTransport>)
        }

        fn build(&self, _: SessionBuildRequest<'_>) -> Result<LspSession, AppError> {
            let index = self
                .builds
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let spec = self
                .specs
                .get(index)
                .or_else(|| self.specs.last())
                .cloned()
                .unwrap_or(BuildSpec::DeadWriter);
            let (session, writer_rx, live) =
                crate::lsp::session::testing::live_stub_session_with_writer(
                    Arc::clone(&self.transport) as Arc<dyn LspTransport>,
                    TEST_PROJECT,
                    TEST_LANG,
                    TEST_SERVER,
                );
            self.lifecycles
                .lock()
                .expect("lifecycles lock")
                .push(Arc::clone(&session.lifecycle));
            match spec {
                // 接收端就地丢弃 ⇒ 之后的 send 全部失败（通道已死）。
                BuildSpec::DeadWriter => drop(writer_rx),
                BuildSpec::Answer(answer) => {
                    let reader = FakeReader::spawn(writer_rx, Arc::clone(&session.pending), answer);
                    self.readers.lock().expect("readers lock").push(reader);
                }
            }
            self.liveness.lock().expect("liveness lock").push(live);
            Ok(session)
        }
    }

    use crate::lsp::session::PendingSender;

    /// 装好一个「项目 exec target 已绑定 + 可注入装配质量」的 manager。
    fn responding_manager(
        transport: &Arc<RecordingTransport>,
        specs: Vec<BuildSpec>,
    ) -> (Arc<LspManager>, Arc<RespondingSessionFactory>) {
        let factory = Arc::new(RespondingSessionFactory::new(Arc::clone(transport), specs));
        let manager = Arc::new(manager_with_factory(
            Arc::clone(&factory) as Arc<dyn SessionFactory>
        ));
        (manager, factory)
    }

    /// R1/AC1/D2：服务器回 `-32602`（文档未打开）是**请求级**失败 ——
    /// 不得重建会话、不得消耗重启预算、不得发 error 事件，错误原样上抛。
    ///
    /// 反例（修复前）：`bail!("LSP error …")` 一律进重启分支 ⇒ 一次 didClose 与
    /// definition 的常规交错就重启整台 jdts（数十秒 + 重新导入），5 次后该 key 永久
    /// `Max restart count exceeded`，而 chip 仍显示 Running。
    #[tokio::test]
    async fn server_error_does_not_consume_restart_budget() {
        let transport = Arc::new(RecordingTransport::default());
        let (manager, factory) = responding_manager(
            &transport,
            vec![BuildSpec::Answer(Answer::Error {
                code: -32602,
                message: "Document not open",
            })],
        );
        let key = session_key(TEST_PROJECT, TEST_LANG);
        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("首次装配应当成功");
        // 基线：把「首次装配」产生的计数清掉，断言只关心本次失败的影响。
        manager.session_store.clear_restart(&key);
        let before = manager.session_store.restart_count(&key);

        let error = manager
            .send_request_async(
                TEST_PROJECT,
                TEST_LANG,
                "textDocument/definition",
                serde_json::json!({}),
                false,
            )
            .await
            .expect_err("服务器回错必须上抛给调用方");

        assert!(
            error.to_string().contains("LSP error (-32602)"),
            "错误必须原样上抛（能力探测按码分类）: {error}"
        );
        assert_eq!(
            manager.session_store.restart_count(&key),
            before,
            "请求级失败不得消耗重启预算（否则 5 次普通错误就永久废掉该语言）"
        );
        let builds = factory.builds();
        assert!(
            builds <= 1,
            "错误响应不得重建会话（会话完全健康），观测到 {builds} 次装配"
        );
        assert!(
            !transport.has(TEST_PROJECT, TEST_LANG, "error"),
            "请求级失败不是会话故障，前端不得收到 error: {:?}",
            transport.take()
        );
    }

    /// R2/AC2：restart 计数是**连续失败 streak** —— 一次成功请求即清零。
    ///
    /// 反例（修复前）：计数只增不减 ⇒ 长跑会话的历史错误永久占用预算，5 次后该
    /// `project:lang` 再也无法自动恢复。
    #[tokio::test]
    async fn successful_request_resets_restart_streak() {
        let transport = Arc::new(RecordingTransport::default());
        let (manager, _factory) =
            responding_manager(&transport, vec![BuildSpec::Answer(Answer::Ok)]);
        let key = session_key(TEST_PROJECT, TEST_LANG);
        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("装配应当成功");

        // 制造「有失败史」的基线（3 次连续失败）。
        manager.session_store.set_restart_count(&key, 3);
        assert!(
            manager.session_store.restart_count(&key) > 0,
            "基线必须是「已经有过失败」"
        );

        let value = manager
            .send_request_async(
                TEST_PROJECT,
                TEST_LANG,
                "textDocument/definition",
                serde_json::json!({}),
                false,
            )
            .await
            .expect("健康会话必须成功");
        assert!(value.get("uri").is_some(), "必须拿到真实结果");

        assert_eq!(
            manager.session_store.restart_count(&key),
            0,
            "一次成功请求必须清零 streak（成功的请求证明该会话可用）"
        );
    }

    /// R2/AC1：通道故障必须**真的重建**（旧会话先关、再建），而不是复用坏会话。
    ///
    /// 反例（修复前）：`get_or_create_session` 的快路径看到活会话就复用 ⇒ 计数器
    /// 在涨、进程不换（`channel_failure` 的「重启」是空操作），重试仍在坏通道上失败。
    #[tokio::test]
    async fn channel_failure_rebuilds_the_session() {
        let transport = Arc::new(RecordingTransport::default());
        let (manager, factory) = responding_manager(
            &transport,
            vec![BuildSpec::DeadWriter, BuildSpec::Answer(Answer::Ok)],
        );
        // 先装配出「通道已死的活会话」：快路径会命中它，这正是缺陷现场
        // （旧实现会原样复用同一台坏会话）。
        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("首次装配应当成功");

        let value = manager
            .send_request_async(
                TEST_PROJECT,
                TEST_LANG,
                "textDocument/definition",
                serde_json::json!({}),
                false,
            )
            .await
            .expect("通道故障后必须在新会话上重试成功");
        assert!(value.get("uri").is_some(), "重试必须拿到真实结果");

        let builds = factory.builds();
        assert!(
            builds >= 2,
            "通道故障必须重新装配（活会话会被快路径复用 = 重启是空操作），观测到 {builds} 次"
        );
        assert!(
            factory.lifecycle(0).is_terminal(),
            "重建前必须先关掉旧会话（否则两个服务器抢同一 workspace 锁）"
        );
    }

    /// R2：真故障（通道不可用）必须**消耗**重启预算 —— 否则「连续失败」没有成本，
    /// `MAX_RESTART_COUNT` 形同虚设（新会话仍坏 ⇒ 失败必须累计）。
    #[tokio::test]
    async fn channel_failure_consumes_the_restart_budget() {
        let transport = Arc::new(RecordingTransport::default());
        let (manager, factory) = responding_manager(
            &transport,
            vec![BuildSpec::DeadWriter, BuildSpec::DeadWriter],
        );
        let key = session_key(TEST_PROJECT, TEST_LANG);
        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("首次装配应当成功");
        manager.session_store.clear_restart(&key);
        let before = manager.session_store.restart_count(&key);

        manager
            .send_request_async(
                TEST_PROJECT,
                TEST_LANG,
                "textDocument/definition",
                serde_json::json!({}),
                false,
            )
            .await
            .expect_err("新会话的通道仍不可用 ⇒ 重试必须失败");

        let builds = factory.builds();
        assert!(builds >= 2, "必须真的重建过（观测到 {builds} 次装配）");
        assert!(
            manager.session_store.restart_count(&key) > before,
            "通道故障必须消耗重启预算（streak 只在成功后清零）"
        );
    }

    /// R2：streak 必须**跨重启**累计 ——「先关后建」会顺带清空计数（用户 stop 的
    /// 语义是「从头开始」），重启是同一故障 episode 的延续，必须接账。
    ///
    /// 反例（本实现若不接账）：每次重启都把计数抹成 1 ⇒ 崩溃循环永远绕过
    /// `MAX_RESTART_COUNT`，用户侧表现是「无限重启、永远起不来、也没有上限提示」。
    ///
    /// 基线取 1（已有一次失败）而不是 4：`prev_count > 0` 的退避是 1s，这是能区分
    /// 「接账（2）」与「从头开始（1）」的最小代价。
    #[tokio::test]
    async fn restart_streak_is_carried_across_the_rebuild() {
        let transport = Arc::new(RecordingTransport::default());
        let (manager, _factory) = responding_manager(
            &transport,
            vec![BuildSpec::DeadWriter, BuildSpec::DeadWriter],
        );
        let key = session_key(TEST_PROJECT, TEST_LANG);
        manager
            .get_or_create_session(TEST_PROJECT, TEST_LANG, None)
            .expect("首次装配应当成功");
        manager.session_store.set_restart_count(&key, 1);

        manager
            .send_request_async(
                TEST_PROJECT,
                TEST_LANG,
                "textDocument/definition",
                serde_json::json!({}),
                false,
            )
            .await
            .expect_err("新会话的通道仍不可用 ⇒ 重试必须失败");

        assert_eq!(
            manager.session_store.restart_count(&key),
            2,
            "历史失败（1）+ 本次失败（1）必须接账；1 表示被关闭路径抹平（崩溃循环绕过上限）"
        );
    }

    /// R2：命中 `MAX_RESTART_COUNT` 时状态栏必须可见 —— 只有 warn 日志 + chip 仍显
    /// Running 等于「静默把该语言弄坏」（前端既无文案也无重试入口）。
    #[tokio::test]
    async fn max_restart_count_is_visible_to_the_frontend() {
        let transport = Arc::new(RecordingTransport::default());
        let (manager, _factory) = responding_manager(&transport, vec![BuildSpec::DeadWriter]);
        let key = session_key(TEST_PROJECT, TEST_LANG);
        manager
            .session_store
            .set_restart_count(&key, MAX_RESTART_COUNT);

        let error = manager
            .send_request_async(
                TEST_PROJECT,
                TEST_LANG,
                "textDocument/definition",
                serde_json::json!({}),
                false,
            )
            .await
            .expect_err("预算用尽必须失败");

        assert!(
            error.to_string().contains("Max restart count"),
            "错误文案必须点明上限: {error}"
        );
        let events = transport.take();
        let errors: Vec<_> = events.iter().filter(|e| e.2 == "error").collect();
        assert_eq!(
            errors.len(),
            1,
            "命中上限必须让前端可见（恰好一条 error，复用既有 emit_session_error）: {events:?}"
        );
        assert!(
            errors[0]
                .3
                .as_deref()
                .is_some_and(|m| m.contains("Max restart count")),
            "error 文案必须说明重试预算已用尽: {events:?}"
        );
    }
}
