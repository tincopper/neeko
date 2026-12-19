//! DAP debug session: lifecycle, status, and UI-facing control surface.
//!
//! Orchestrates adapter plugin + process + client. Does not touch host-local
//! PATH APIs or `common::executor` directly.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{oneshot, Mutex};

use super::adapter::{self, DebugAdapterPlugin};
use super::client::{DapClient, DapEventHandler};
use super::events::DapEventSink;
use super::process;
use super::transport::{self, DapIo};
use super::types::{
    AdapterKind, BreakpointSpec, ControlAction, DapEventPayload, DapSessionInfo, HandshakeOrder,
    LaunchConfig, SessionStatus, StackFrameDto, VariableDto, MAX_SOURCE_BYTES,
};
use crate::common::executor::factory::ExecTarget;
use crate::common::executor::ProcessGuard;
use crate::AppError;

static NEXT_SESSION: AtomicI64 = AtomicI64::new(1);

/// 会话身份：项目 id 与执行单元根（adapter workspace / IPC `projectPath`）。
///
/// 收进结构体避免 `start_with` 参数持续膨胀（clippy `too_many_arguments`），
/// 也让「一次会话属于哪个项目/单元」在调用点显式化。
pub(crate) struct SessionScope {
    pub(crate) project_id: String,
    pub(crate) project_path: String,
}

/// A DAP debug session bound to a single adapter process.
pub struct DapSession {
    /// Unique session identifier.
    pub session_id: String,
    /// Project this session belongs to.
    pub project_id: String,
    /// Filesystem path of the project.
    pub project_path: String,
    /// Name of the launch configuration used.
    pub config_name: String,
    status: Mutex<SessionStatus>,
    status_message: Mutex<Option<String>>,
    last_thread_id: Mutex<i64>,
    client: Arc<DapClient>,
    kill: Mutex<Option<ProcessGuard>>,
    stopped_waiters: Mutex<Vec<oneshot::Sender<()>>>,
    terminated_emitted: AtomicBool,
    /// 事件投递端口（`AppHandle` 只在 `events::TauriEventSink` 内出现，
    /// 本类型不依赖 Tauri 运行时 ⇒ 可在 `#[cfg(test)]` 注入记录器）。
    sink: Arc<dyn DapEventSink>,
    /// 会话所属适配器族 —— 决定收尾时要做的**适配器专属**清理（目前只有 Delve 会留下
    /// `__debug_bin*` / `debug.test` 之类产物，见 [`super::cleanup`]）。
    /// 同时是断点源路径等**语言专属**翻译的路由键（见 `LanguageBackend`）：manager 据此
    /// 反查编排后端，不在各调用点硬编码语言名。
    kind: AdapterKind,
    /// 创建会话时解析出的执行环境；实时断点翻译必须复用它，不能按 project 根猜测。
    execution_target: ExecTarget,
}

/// Bridges DAP client events to session methods via `Weak` (breaks init cycle).
struct SessionHandler(Weak<DapSession>);

impl SessionHandler {
    /// Try to upgrade the weak reference to the parent session.
    fn upgrade(&self) -> Option<Arc<DapSession>> {
        self.0.upgrade()
    }
}

impl DapEventHandler for SessionHandler {
    fn on_initialized(&self) {}

    fn on_stopped(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move { s.handle_stopped(body).await });
        }
    }

    fn on_continued(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move { s.handle_continued(body).await });
        }
    }

    fn on_terminated(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move {
                s.finish_terminated(None, body).await;
            });
        }
    }

    fn on_output(&self, body: Value) {
        if let Some(s) = self.upgrade() {
            tokio::spawn(async move { s.emit_event("output", body) });
        }
    }

    fn on_other_event(&self, event: &str, body: Value) {
        log::debug!("[DAP] event {event}: {body}");
    }
}

impl DapSession {
    /// Launch a debug session: spawn adapter, run handshake, apply breakpoints.
    pub async fn start(
        sink: Arc<dyn DapEventSink>,
        project_id: String,
        project_path: String,
        target: ExecTarget,
        config: LaunchConfig,
        breakpoints: Vec<BreakpointSpec>,
        adapter_binary: Option<String>,
    ) -> Result<Arc<Self>, AppError> {
        let plugin = adapter::plugin_for(&config.type_)?;

        if !plugin.is_available(&target).await {
            return Err(AppError::Dap(format!(
                "Debug adapter for type '{}' not found. {}",
                config.type_,
                plugin.install_hint()
            )));
        }

        if let Some(pre) = &config.pre_launch_task {
            process::run_pre_launch_task(&target, pre).await?;
        }

        // Single resolve path — always against project ExecTarget.
        let spawn = plugin
            .resolve_spawn(&target, adapter_binary.as_deref())
            .await?;
        let adapter_proc = process::spawn_adapter(&target, &project_path, &spawn).await?;
        let process::AdapterProcess { io, guard } = adapter_proc;
        Self::start_with(
            io,
            Some(guard),
            sink,
            SessionScope {
                project_id,
                project_path,
            },
            target,
            config,
            breakpoints,
        )
        .await
    }

    /// Connect to an **external** DAP endpoint that Neeko does not own as a child
    /// process (e.g. the java-debug server inside a JDTLS JVM).
    ///
    /// Availability is NOT checked here — for external endpoints it is answered by
    /// the caller's own capability probe, not by `is_available`. No `preLaunchTask`
    /// runs either: the endpoint is already up. Detaching is just closing the TCP
    /// stream, so the session carries no process guard.
    pub async fn connect(
        addr: &str,
        sink: Arc<dyn DapEventSink>,
        project_id: String,
        project_path: String,
        target: ExecTarget,
        config: LaunchConfig,
        breakpoints: Vec<BreakpointSpec>,
    ) -> Result<Arc<Self>, AppError> {
        let io = transport::connect_tcp_addr(addr).await?;
        Self::start_with(
            io,
            None,
            sink,
            SessionScope {
                project_id,
                project_path,
            },
            target,
            config,
            breakpoints,
        )
        .await
    }

    /// Shared tail for both entry points: build the session from connected I/O and
    /// run the handshake. `guard` is `None` for external endpoints.
    async fn start_with(
        io: DapIo,
        guard: Option<ProcessGuard>,
        sink: Arc<dyn DapEventSink>,
        scope: SessionScope,
        target: ExecTarget,
        config: LaunchConfig,
        breakpoints: Vec<BreakpointSpec>,
    ) -> Result<Arc<Self>, AppError> {
        let SessionScope {
            project_id,
            project_path,
        } = scope;
        let plugin = adapter::plugin_for(&config.type_)?;
        let stderr_buf = Arc::clone(&io.stderr_buf);
        let mut proc_out_rx = io.proc_out_rx;
        let adapter_exit = guard.as_ref().map(ProcessGuard::exit_handle);

        let session_id = format!("dap-{}", NEXT_SESSION.fetch_add(1, Ordering::SeqCst));
        let config_name = config.name.clone();

        // Arc::new_cyclic: handler holds Weak, client starts before Arc is fully built.
        let session = Arc::new_cyclic(|weak| {
            let handler: Arc<dyn DapEventHandler> = Arc::new(SessionHandler(weak.clone()));
            let client = DapClient::start(io.reader, io.writer, handler);
            Self {
                session_id: session_id.clone(),
                project_id: project_id.clone(),
                project_path: project_path.clone(),
                config_name: config_name.clone(),
                status: Mutex::new(SessionStatus::Starting),
                status_message: Mutex::new(None),
                last_thread_id: Mutex::new(1),
                client,
                kill: Mutex::new(guard),
                stopped_waiters: Mutex::new(Vec::new()),
                terminated_emitted: AtomicBool::new(false),
                kind: plugin.kind(),
                execution_target: target.clone(),
                sink: Arc::clone(&sink),
            }
        });

        // A child-process exit is terminal evidence even when Delve closes without
        // sending an `exited`/`terminated` DAP event.
        if let Some(adapter_exit) = adapter_exit {
            let session_exit = Arc::downgrade(&session);
            tokio::spawn(async move {
                adapter_exit.notified().await;
                if let Some(session) = session_exit.upgrade() {
                    session
                        .finish_terminated(
                            Some("Adapter process exited".into()),
                            json!({ "reason": "adapterProcessExited" }),
                        )
                        .await;
                }
            });
        }

        // Forward process pipe output into DAP-style output events.
        let session_out = Arc::clone(&session);
        tokio::spawn(async move {
            while let Some((category, line)) = proc_out_rx.recv().await {
                if category == "stderr" && line.contains("layer=") {
                    log::debug!("[DAP adapter log] {line}");
                    continue;
                }
                session_out.emit_event(
                    "output",
                    json!({
                        "category": category,
                        "output": format!("{line}\n"),
                    }),
                );
            }
        });

        let handshake = session
            .run_handshake(plugin, &config, &project_path, &breakpoints)
            .await;

        if let Err(e) = handshake {
            // 先取走守卫、释放锁，再 await 终止（禁止跨 await 持锁）。
            let guard = session.kill.lock().await.take();
            if let Some(guard) = guard {
                guard.terminate().await;
            }
            let detail = stderr_buf.lock().await.clone();
            let detail = detail.trim().to_string();
            let base = match &e {
                AppError::Dap(msg) => msg.clone(),
                other => other.to_string(),
            };
            if detail.is_empty() {
                return Err(AppError::Dap(base));
            }
            return Err(AppError::Dap(format!("{base} | adapter stderr: {detail}")));
        }

        Ok(session)
    }

    async fn run_handshake(
        self: &Arc<Self>,
        plugin: &dyn DebugAdapterPlugin,
        config: &LaunchConfig,
        project_path: &str,
        breakpoints: &[BreakpointSpec],
    ) -> Result<(), AppError> {
        self.set_status(SessionStatus::Starting, Some("Initializing adapter".into()))
            .await;

        let init_args = json!({
            "clientID": "neeko",
            "clientName": "Neeko",
            "adapterID": plugin.adapter_id(),
            "pathFormat": "path",
            "linesStartAt1": true,
            "columnsStartAt1": true,
            "supportsVariableType": true,
            "supportsVariablePaging": false,
            "locale": "en-us",
        });
        let init_resp = self
            .client
            .request("initialize", init_args)
            .await
            .map_err(|e| AppError::Dap(format!("initialize failed: {e}")))?;
        log::info!("[DAP] initialize ok: {init_resp}");

        let launch_args = plugin.build_launch_args(config, project_path)?;
        let stop_on_entry = config.stop_on_entry.unwrap_or(false);
        let entry_fn = plugin.entry_function_for_stop_on_entry(stop_on_entry);
        // 请求命令名来自插件：本仓所有适配器均返回 `launch`（attach 形态已随 A 下线）。
        let start_cmd = plugin.launch_request_command(config);

        match plugin.handshake_order() {
            HandshakeOrder::LaunchBeforeBreakpoints => {
                self.set_status(
                    SessionStatus::Starting,
                    Some("Building / launching…".into()),
                )
                .await;
                self.client
                    .request_timeout(start_cmd, launch_args, Duration::from_secs(180))
                    .await
                    .map_err(|e| AppError::Dap(format!("{start_cmd} failed: {e}")))?;
                self.client
                    .wait_for_initialized(Duration::from_secs(30))
                    .await?;
                self.apply_breakpoints(breakpoints, entry_fn).await;
                let _ = self.client.request("configurationDone", json!({})).await;
            }
            HandshakeOrder::BreakpointsBeforeLaunch => {
                let _ = self
                    .client
                    .wait_for_initialized(Duration::from_secs(3))
                    .await;
                self.apply_breakpoints(breakpoints, entry_fn).await;
                let _ = self.client.request("configurationDone", json!({})).await;
                self.client
                    .request_timeout(start_cmd, launch_args, Duration::from_secs(60))
                    .await
                    .map_err(|e| AppError::Dap(format!("{start_cmd} failed: {e}")))?;
            }
            HandshakeOrder::PipelinedLaunch => {
                // lldb-dap / CodeLLDB：launch 请求内启动进程并**门控响应**——必须
                // pipelined：launch 先发不等响应 → 收 `initialized` → setBreakpoints
                // → configurationDone → launch 响应才返回（顺序 await 会 timeout）。
                //
                // 断点必须在 launch **之后**才发：lldb 系 adapter 在进程/模块存在后
                // 才能解析文件断点。实测（CodeLLDB 1.12.3 + 真机 Rust 测试二进制）
                // launch 前发断点 → 每个断点都回 `verified:false` 且不带 `line`
                // （pending 形态，永不转 verified），launch 后发 → `verified:true`
                // + 解析出的 line。进程要等 configurationDone 才真正跑起来，
                // 因此「launch → 断点 → configurationDone」不会漏掉快速跑完的测试。
                self.set_status(
                    SessionStatus::Starting,
                    Some("Building / launching…".into()),
                )
                .await;
                let (start_seq, start_rx) =
                    self.client.send_request(start_cmd, launch_args).await?;
                self.client
                    .wait_for_initialized(Duration::from_secs(30))
                    .await?;
                self.apply_breakpoints(breakpoints, entry_fn).await;
                let _ = self.client.request("configurationDone", json!({})).await;
                let resp = self
                    .client
                    .await_response(start_seq, start_cmd, start_rx, Duration::from_secs(180))
                    .await
                    .map_err(|e| AppError::Dap(format!("{start_cmd} failed: {e}")))?;
                self.client.finish_request(start_cmd, resp).await?;
            }
        }

        if stop_on_entry {
            self.set_status(
                SessionStatus::Starting,
                Some("Waiting for entry stop…".into()),
            )
            .await;
            if self
                .wait_for_stopped(Duration::from_secs(15))
                .await
                .is_err()
            {
                log::warn!("[DAP] no stopped event after configurationDone");
                self.set_status(SessionStatus::Running, Some("Debug session running".into()))
                    .await;
            }
        } else if *self.status.lock().await != SessionStatus::Stopped {
            // Some adapters (notably Delve in mode:exec) can emit `stopped` while
            // the launch handshake is still finishing. Do not overwrite that
            // breakpoint stop with the generic Running status, otherwise the UI
            // loses the stack/source reveal and appears to hang at a breakpoint.
            self.set_status(SessionStatus::Running, Some("Debug session running".into()))
                .await;
        }

        let status = *self.status.lock().await;
        self.emit_event(
            "session",
            json!({ "status": status.as_str(), "configName": config.name }),
        );
        Ok(())
    }

    async fn handle_stopped(&self, body: Value) {
        if let Some(tid) = body.get("threadId").and_then(|t| t.as_i64()) {
            *self.last_thread_id.lock().await = tid;
        }
        // 终态粘滞：已 terminated 后迟到的 stopped 事件不得改写状态或再广播 stopped。
        if !self.set_status(SessionStatus::Stopped, None).await {
            return;
        }
        self.emit_event("stopped", body);
        let waiters = std::mem::take(&mut *self.stopped_waiters.lock().await);
        for tx in waiters {
            let _ = tx.send(());
        }
    }

    async fn handle_continued(&self, body: Value) {
        // 终态粘滞：已 terminated 后迟到的 continued 不得把 UI 写回 Running。
        if !self.set_status(SessionStatus::Running, None).await {
            return;
        }
        self.emit_event("continued", body);
    }

    async fn apply_breakpoints(
        &self,
        breakpoints: &[BreakpointSpec],
        entry_function: Option<&str>,
    ) {
        for (path, lines) in group_breakpoints(breakpoints) {
            let source = json!({ "path": path });
            let bps: Vec<Value> = lines.iter().map(|l| json!({ "line": l })).collect();
            match self
                .client
                .request(
                    "setBreakpoints",
                    json!({ "source": source, "breakpoints": bps }),
                )
                .await
            {
                Ok(body) => {
                    let unresolved = unresolved_breakpoint_lines(&body);
                    if !unresolved.is_empty() {
                        log::warn!(
                            "[DAP] adapter did not resolve {} breakpoint(s) in {path}: lines {}",
                            unresolved.len(),
                            unresolved.join(", ")
                        );
                        // 同时落到 Debug Console（category=console → 前端按 sys 渲染）：
                        // 「断点没生效」若只在日志里，用户无从判断原因。
                        //
                        // 文案保持语言中立且**不臆测原因**：适配器未解析既可能是"该行没有
                        // 可执行代码"，也可能是"源码/类对不上"。历史文案举了 `fn main`（Delve
                        // 场景）并把 Java 的路径形态问题归因成"代码没编进去"，把用户引向错方向。
                        self.emit_output(
                            "console",
                            &format!(
                                "Breakpoint(s) not resolved by the adapter in {path}: lines {}. \
                                 The adapter found no executable code matching those lines — \
                                 check that the file belongs to the debugged program, that the \
                                 build is current, and that the source matches the running code.",
                                unresolved.join(", ")
                            ),
                        );
                    }
                }
                Err(e) => log::warn!("[DAP] setBreakpoints failed for {path}: {e}"),
            }
        }
        if let Some(func) = entry_function {
            if let Err(e) = self
                .client
                .request(
                    "setFunctionBreakpoints",
                    json!({ "breakpoints": [{ "name": func }] }),
                )
                .await
            {
                log::warn!("[DAP] setFunctionBreakpoints({func}) failed: {e}");
            } else {
                log::info!("[DAP] entry function breakpoint: {func}");
            }
        } else {
            let _ = self
                .client
                .request("setFunctionBreakpoints", json!({ "breakpoints": [] }))
                .await;
        }
        let _ = self
            .client
            .request("setExceptionBreakpoints", json!({ "filters": [] }))
            .await;
    }

    async fn wait_for_stopped(&self, timeout: Duration) -> Result<(), AppError> {
        if *self.status.lock().await == SessionStatus::Stopped {
            return Ok(());
        }
        let (tx, rx) = oneshot::channel();
        self.stopped_waiters.lock().await.push(tx);
        if *self.status.lock().await == SessionStatus::Stopped {
            return Ok(());
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(_)) => {
                if *self.status.lock().await == SessionStatus::Stopped {
                    Ok(())
                } else {
                    Err(AppError::Dap("stopped wait canceled".into()))
                }
            }
            Err(_) => {
                if *self.status.lock().await == SessionStatus::Stopped {
                    Ok(())
                } else {
                    Err(AppError::Dap("Timed out waiting for stopped event".into()))
                }
            }
        }
    }

    async fn resolve_thread_id(&self) -> i64 {
        let last = *self.last_thread_id.lock().await;
        let Ok(body) = self.client.request("threads", json!({})).await else {
            return last;
        };
        let Some(arr) = body.get("threads").and_then(|t| t.as_array()) else {
            return last;
        };

        let pick = |t: &Value| -> Option<(i64, String)> {
            let id = t.get("id").and_then(|i| i.as_i64())?;
            let name = t
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .to_string();
            if name.eq_ignore_ascii_case("Dummy") {
                return None;
            }
            Some((id, name))
        };

        for t in arr {
            if let Some((id, _)) = pick(t) {
                if id == last {
                    return id;
                }
            }
        }
        for t in arr {
            if let Some((id, name)) = pick(t) {
                if name.starts_with('*') {
                    *self.last_thread_id.lock().await = id;
                    return id;
                }
            }
        }
        for t in arr {
            if let Some((id, _)) = pick(t) {
                *self.last_thread_id.lock().await = id;
                return id;
            }
        }
        last
    }

    async fn finish_terminated(&self, message: Option<String>, body: Value) {
        if self
            .terminated_emitted
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        // 先落终态 + 广播，再做清理：cleanup 是同步目录遍历（`spawn_blocking` 仍可能耗时），
        // 若放在前面会让 `info()` 快照仍是 running、UI 停在运行中（尤其快速退出的测试进程，
        // 其 terminated 事件可能早于 launch 响应到达）。
        self.set_status(SessionStatus::Terminated, message).await;
        // 唤醒等待 stopped 的握手（stopOnEntry / 快速退出）：终态已达成，不必再等超时。
        let waiters = std::mem::take(&mut *self.stopped_waiters.lock().await);
        drop(waiters);
        self.emit_event("terminated", body);
        let guard = self.kill.lock().await.take();
        if let Some(guard) = guard {
            guard.terminate().await;
        }
        // Drop Delve leftovers (`__debug_bin*` / `debug.test`) under the project tree.
        //
        // 两条约束：
        // 1. **适配器专属**：只有 Delve 会留下这类产物，lldb / Java 都不会 ——
        //    无条件遍历项目树是白做功（Java 会话尤其频繁）。
        // 2. **不得阻塞**：`cleanup_debug_artifacts` 是同步目录遍历（深度 ≤ 8），而本函数处于
        //    会话收尾路径（适配器事件 / 用户停止 / 被调试进程退出），必须放进 `spawn_blocking`
        //    （红线 3：异步上下文禁止同步阻塞 IO）。
        if self.kind == AdapterKind::Go {
            let root = std::path::PathBuf::from(&self.project_path);
            let label = self.project_path.clone();
            let removed =
                tokio::task::spawn_blocking(move || super::cleanup::cleanup_debug_artifacts(&root))
                    .await
                    .unwrap_or(0);
            if removed > 0 {
                log::info!("[dap] removed {removed} debug artifact(s) under {label}");
            }
        }
    }

    /// Send updated breakpoints for a file to the adapter.
    pub async fn set_breakpoints_for_file(
        &self,
        file_path: &str,
        lines: &[u32],
    ) -> Result<Vec<BreakpointSpec>, AppError> {
        let bps: Vec<Value> = lines.iter().map(|l| json!({ "line": l })).collect();
        let body = self
            .client
            .request(
                "setBreakpoints",
                json!({
                    "source": { "path": file_path },
                    "breakpoints": bps,
                }),
            )
            .await?;
        let mut out = Vec::new();
        if let Some(arr) = body.get("breakpoints").and_then(|b| b.as_array()) {
            for b in arr {
                let line = b
                    .get("line")
                    .and_then(|l| l.as_u64())
                    .and_then(|l| u32::try_from(l).ok())
                    .unwrap_or(0);
                let verified = b.get("verified").and_then(|v| v.as_bool()).unwrap_or(false);
                out.push(BreakpointSpec {
                    file_path: file_path.to_string(),
                    line,
                    verified,
                    // 适配器回显只对应**有效行**（enabled && !muted 已过滤）——恒为已启用。
                    enabled: true,
                });
            }
        }
        Ok(out)
    }

    /// Send a debug control action (continue, next, stepIn, etc.) to the adapter.
    pub async fn control(&self, action: &str) -> Result<(), AppError> {
        let action = ControlAction::parse(action)?;
        let thread_id = self.resolve_thread_id().await;
        self.client
            .request(action.dap_command(), json!({ "threadId": thread_id }))
            .await?;
        Ok(())
    }

    /// Fetch the current thread's stack trace from the adapter.
    pub async fn stack_trace(&self) -> Result<Vec<StackFrameDto>, AppError> {
        let thread_id = self.resolve_thread_id().await;
        let body = self
            .client
            .request(
                "stackTrace",
                json!({ "threadId": thread_id, "startFrame": 0, "levels": 32 }),
            )
            .await?;
        Ok(parse_stack_frames(&body))
    }

    /// 按 `sourceReference` 取回虚拟源码内容（DAP `source` 请求）。
    ///
    /// 适配器不落盘源码时（远程调试 / 被调试进程侧提供源码）只有引用可用。
    /// 超过 [`MAX_SOURCE_BYTES`] 一律拒绝而不是截断：截断的源码会静默误导定位，
    /// 且守住 IPC 单次返回上限。
    pub async fn source_content(&self, source_reference: i64) -> Result<String, AppError> {
        if source_reference <= 0 {
            return Err(AppError::InvalidInput(
                "sourceReference must be a positive integer".into(),
            ));
        }
        let body = self
            .client
            .request("source", json!({ "sourceReference": source_reference }))
            .await?;
        parse_source_content(&body)
    }

    /// Fetch variables for a given `variablesReference`.
    ///
    /// Used to lazily expand child variables of a container reported by a
    /// previous `scopes`/`variables` response.
    pub async fn variables_by_reference(
        &self,
        reference: i64,
    ) -> Result<Vec<VariableDto>, AppError> {
        if reference <= 0 {
            return Ok(Vec::new());
        }
        let vbody = self
            .client
            .request("variables", json!({ "variablesReference": reference }))
            .await?;
        Ok(parse_variable_list(&vbody))
    }

    /// Fetch scopes and variables for a given stack frame.
    pub async fn scopes_variables(&self, frame_id: i64) -> Result<Vec<VariableDto>, AppError> {
        let scopes_body = self
            .client
            .request("scopes", json!({ "frameId": frame_id }))
            .await?;
        let mut vars = Vec::new();
        if let Some(scopes) = scopes_body.get("scopes").and_then(|s| s.as_array()) {
            for scope in scopes.iter().take(2) {
                let reference = scope
                    .get("variablesReference")
                    .and_then(|r| r.as_i64())
                    .unwrap_or(0);
                if reference <= 0 {
                    continue;
                }
                let vbody = self
                    .client
                    .request("variables", json!({ "variablesReference": reference }))
                    .await?;
                vars.extend(parse_variable_list(&vbody));
            }
        }
        Ok(vars)
    }

    /// Evaluate an expression in the current debug context.
    pub async fn evaluate(
        &self,
        expression: &str,
        frame_id: Option<i64>,
    ) -> Result<String, AppError> {
        let mut args = json!({
            "expression": expression,
            "context": "repl",
        });
        if let Some(fid) = frame_id {
            if let Some(obj) = args.as_object_mut() {
                obj.insert("frameId".into(), json!(fid));
            }
        }
        let body = self.client.request("evaluate", args).await?;
        Ok(body
            .get("result")
            .and_then(|r| r.as_str())
            .unwrap_or("")
            .to_string())
    }

    /// 被调试进程（A 路径的测试 JVM）**自行退出** → 结束会话。
    ///
    /// 与 [`Self::stop`] 区分：那条是用户主动停止，要发 `disconnect`；这里目标进程已经没了，
    /// 发请求只会等超时，故**不发 DAP 请求**，语义等价于适配器发来 `terminated`。
    ///
    /// 为什么需要它：A 路径的测试 JVM 由 Neeko 自己 spawn（`JavaDebuggee`），**attach 模式下
    /// 适配器不保证上报 `terminated`**（实测只有 `thread exited`）。若只依赖适配器，测试跑完后
    /// 会话会永远停在 `stopped`：黄线高亮不消失、工具栏一直显示"停止"、断点状态不再更新。
    /// 进程退出是 Neeko 掌握的**本地权威事实**，必须据此收敛。
    ///
    /// 同时终止**适配器子进程**：它由 Neeko spawn（`kill` 里的守卫），目标没了就无事可做，
    /// 不取走守卫会让它常驻到会话被替换为止。这里刻意**不发 `disconnect`** —— 被调试进程
    /// 已消失，协商只会等到超时；适配器随后（或已经）关流，`client` 的 EOF 处理会再走一次
    /// 收尾，幂等。
    ///
    /// Stop the debug session and disconnect from the adapter.
    pub async fn stop(&self) {
        // A broken adapter must not hold the UI in stopping for the full request timeout.
        // The process guard is the authoritative cleanup path; disconnect is best effort.
        let _ = tokio::time::timeout(
            Duration::from_secs(2),
            self.client
                .request("disconnect", json!({ "terminateDebuggee": true })),
        )
        .await;
        self.finish_terminated(Some("Stopped".into()), json!({ "reason": "stopped" }))
            .await;
    }

    /// 会话的适配器族（`start_with` 建会话时由 launch `type` 经 registry 派生）。
    /// 语言专属逻辑的路由键——调用方据此反查 `LanguageBackend`，不在各处硬编码语言名。
    #[must_use]
    pub const fn kind(&self) -> AdapterKind {
        self.kind
    }

    /// Return the execution environment captured when this session was created.
    #[must_use]
    pub const fn execution_target(&self) -> &ExecTarget {
        &self.execution_target
    }

    /// Whether this session has not reached its terminal state.
    pub async fn is_live(&self) -> bool {
        *self.status.lock().await != SessionStatus::Terminated
    }

    /// 会话当前是否停在断点/异常上（`stopped`）。
    ///
    /// 供授权判定使用：**直接比枚举**，不经 `DapSessionInfo.status`（线上字符串）
    /// 往返 —— 后者一旦拼写漂移就会静默变成"永不授权"，症状只是"库源码打不开"。
    pub async fn is_stopped(&self) -> bool {
        *self.status.lock().await == SessionStatus::Stopped
    }

    /// Get a snapshot of the current session state for the frontend.
    pub async fn info(&self) -> DapSessionInfo {
        DapSessionInfo {
            session_id: self.session_id.clone(),
            project_id: self.project_id.clone(),
            project_path: self.project_path.clone(),
            config_name: self.config_name.clone(),
            status: self.status.lock().await.as_str().to_string(),
            status_message: self.status_message.lock().await.clone(),
        }
    }

    /// 写入状态并广播快照。返回 `true` = 已应用。
    ///
    /// **终态粘滞**：一旦进入 `Terminated`，任何非终态写入都被拒绝（返回 `false`，
    /// 不广播）。快速退出的测试进程会在握手收尾前发来 `exited`/`terminated`——
    /// 若允许握手尾部或无序事件把状态写回 `Running`，`terminated_emitted` 已置位，
    /// 不会再有第二次终止事件，UI 就永远停在 Running。
    async fn set_status(&self, status: SessionStatus, message: Option<String>) -> bool {
        {
            let mut current = self.status.lock().await;
            if *current == SessionStatus::Terminated && status != SessionStatus::Terminated {
                return false;
            }
            *current = status;
        }
        *self.status_message.lock().await = message;
        self.sink.session_status(self.info().await);
        true
    }

    /// Forward an external source's line (e.g. a build note) as a
    /// DAP `output` event. Body shape matches the adapter proc_out fan-in
    /// (`{ category, output }`), so the frontend renders it identically.
    ///
    /// 同步：事件投递本身没有异步工作（见 [`Self::emit_event`]），保持 `async` 只会让
    /// 调用方（输出泵等）被迫异步化，而泵需要**同步**回调才能脱离会话被单测。
    pub(crate) fn emit_output(&self, category: &str, line: &str) {
        self.emit_event(
            "output",
            json!({
                "category": category,
                "output": format!("{line}\n"),
            }),
        );
    }

    /// 向前端投递一个 DAP 事件。
    ///
    /// 同步：端口实现（`TauriEventSink`）内部的 `AppHandle::emit` 是同步调用，
    /// 函数体内**没有任何 `.await`** —— 因此不声明 `async`（假异步会传染给所有调用方）。
    fn emit_event(&self, kind: &str, body: Value) {
        self.sink.debug_event(DapEventPayload {
            session_id: self.session_id.clone(),
            project_id: self.project_id.clone(),
            kind: kind.to_string(),
            body,
        });
    }
}

fn group_breakpoints(bps: &[BreakpointSpec]) -> Vec<(String, Vec<u32>)> {
    let mut map: HashMap<String, Vec<u32>> = HashMap::new();
    for b in bps {
        map.entry(b.file_path.clone()).or_default().push(b.line);
    }
    map.into_iter().collect()
}

/// 从 DAP `setBreakpoints` 响应体提取**未解析**断点的行号（`verified != true`；
/// 适配器可能不回 `line`，此时记 `?`）。返回空 = 全部解析成功。
///
/// 用于给出「断点没生效」的显式证据：例如断点落在 `fn main`，但调试目标是测试
/// 二进制（`main` 不参与编译）时，适配器会回 `verified:false` —— 不记录则用户
/// 只看到「没停在断点上」，无从判断原因。
fn unresolved_breakpoint_lines(body: &Value) -> Vec<String> {
    body.get("breakpoints")
        .and_then(|b| b.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|b| b.get("verified").and_then(|v| v.as_bool()) != Some(true))
                .map(|b| {
                    b.get("line")
                        .and_then(|l| l.as_u64())
                        .map_or_else(|| "?".to_string(), |l| l.to_string())
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Parse a DAP `stackTrace` body into frames.
///
/// `source` 三字段（`path` / `name` / `sourceReference`）同源解析：`path` 是
/// 磁盘路径，`sourceReference > 0` 表示源码归适配器所有、需走 `source` 请求；
/// 二者可同时缺失（native 帧）。纯函数，便于单测。
fn parse_stack_frames(body: &Value) -> Vec<StackFrameDto> {
    let Some(arr) = body.get("stackFrames").and_then(|s| s.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .map(|f| {
            let source = f.get("source");
            let text = |key: &str| {
                source
                    .and_then(|s| s.get(key))
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            };
            StackFrameDto {
                id: f.get("id").and_then(|i| i.as_i64()).unwrap_or(0),
                name: f
                    .get("name")
                    .and_then(|n| n.as_str())
                    .unwrap_or("?")
                    .to_string(),
                source_path: text("path"),
                line: f
                    .get("line")
                    .and_then(|l| l.as_u64())
                    .and_then(|l| u32::try_from(l).ok())
                    .unwrap_or(0),
                column: f
                    .get("column")
                    .and_then(|c| c.as_u64())
                    .and_then(|c| u32::try_from(c).ok())
                    .unwrap_or(0),
                source_name: text("name"),
                // 0 / 负数 / 缺失一律视为「无虚拟源码」。
                source_reference: source
                    .and_then(|s| s.get("sourceReference"))
                    .and_then(Value::as_i64)
                    .filter(|r| *r > 0),
            }
        })
        .collect()
}

/// 从 DAP `source` 响应体取内容并施加上限（纯函数，便于单测）。
///
/// 超限**拒绝而非截断**：截断的源码会静默误导定位；上限同时守住 IPC 返回红线。
fn parse_source_content(body: &Value) -> Result<String, AppError> {
    let content = body
        .get("content")
        .and_then(|c| c.as_str())
        .unwrap_or_default();
    if content.len() as u64 > MAX_SOURCE_BYTES {
        return Err(AppError::Dap(format!(
            "source content exceeds the {MAX_SOURCE_BYTES} byte limit"
        )));
    }
    Ok(content.to_string())
}

/// Extract `variables` from a DAP `variables` response body.
fn parse_variable_list(body: &Value) -> Vec<VariableDto> {
    body.get("variables")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(VariableDto::from_dap_json).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 快速退出的测试进程（Go `mode:exec`）：`exited` / `terminated` 事件可能早于握手
    /// 收尾到达。终态必须**粘滞** —— 握手尾部的 `set_status(Running)` 与迟到的
    /// `stopped` / `continued` 都不得把会话写回 live，否则 UI 永远显示 Running。
    #[tokio::test]
    async fn stopped_during_handshake_is_sticky_against_running_fallback() {
        use crate::dap::testing::{go_launch_config, FakeAdapter, RecordingSink};

        let adapter = FakeAdapter::start_stopped_on_configuration_done().await;
        let sink = RecordingSink::new();
        let session = DapSession::connect(
            adapter.addr(),
            sink.clone(),
            "p1".to_string(),
            "/proj".to_string(),
            ExecTarget::Local,
            go_launch_config("Go"),
            Vec::new(),
        )
        .await
        .expect("connect");

        assert_eq!(
            session.info().await.status,
            "stopped",
            "breakpoint stop must not be overwritten by handshake Running fallback"
        );
    }

    #[tokio::test]
    async fn termination_during_handshake_is_sticky_against_later_status_updates() {
        use crate::dap::testing::{go_launch_config, FakeAdapter, RecordingSink};

        let adapter = FakeAdapter::start_terminated_on_configuration_done().await;
        let sink = RecordingSink::new();
        let session = DapSession::connect(
            adapter.addr(),
            sink.clone(),
            "p1".to_string(),
            "/proj".to_string(),
            ExecTarget::Local,
            go_launch_config("Go"),
            Vec::new(),
        )
        .await
        .expect("connect");

        assert_eq!(
            session.info().await.status,
            "terminated",
            "handshake completion must not overwrite termination to running"
        );

        adapter.emit_continued();
        adapter.emit_stopped();
        tokio::time::sleep(Duration::from_millis(80)).await;

        assert_eq!(session.info().await.status, "terminated");
        let statuses = sink.statuses();
        let term_idx = statuses
            .iter()
            .position(|s| s == "terminated")
            .expect("terminated status emitted");
        assert!(
            statuses[term_idx..].iter().all(|s| s == "terminated"),
            "no status may follow terminated: {statuses:?}"
        );
        let kinds = sink.kinds();
        assert!(kinds.iter().any(|k| k == "terminated"));
        let kind_idx = kinds
            .iter()
            .position(|k| k == "terminated")
            .expect("terminated kind");
        assert!(
            kinds[kind_idx + 1..]
                .iter()
                .all(|k| k != "continued" && k != "stopped"),
            "late events must not emit after terminated: {kinds:?}"
        );
    }

    #[test]
    fn unresolved_breakpoint_lines_flags_unverified_and_lineless_entries() {
        // CodeLLDB 的 pending 断点不带 `line`（`?`）；`verified` 缺失同样视为未解析。
        let body = json!({ "breakpoints": [
            { "line": 12, "verified": true },
            { "line": 1258, "verified": false },
            { "verified": false },
            { "line": 7 }
        ]});
        assert_eq!(
            unresolved_breakpoint_lines(&body),
            vec!["1258".to_string(), "?".to_string(), "7".to_string()]
        );
    }

    #[test]
    fn unresolved_breakpoint_lines_empty_when_all_verified_or_body_malformed() {
        assert!(unresolved_breakpoint_lines(&json!({
            "breakpoints": [{ "line": 3, "verified": true }]
        }))
        .is_empty());
        // 响应体异常（缺字段 / 非数组）→ 不误报
        assert!(unresolved_breakpoint_lines(&json!({})).is_empty());
        assert!(unresolved_breakpoint_lines(&json!({ "breakpoints": "x" })).is_empty());
    }

    #[test]
    fn parse_stack_frames_reads_source_path_name_and_reference() {
        let body = json!({ "stackFrames": [
            {
                "id": 7,
                "name": "com.demo.Foo.bar",
                "line": 12,
                "column": 3,
                "source": { "name": "Foo.java", "path": "/src/Foo.java", "sourceReference": 0 }
            },
            {
                "id": 8,
                "name": "remote.frame",
                "line": 5,
                "column": 1,
                "source": { "name": "Bar.java", "sourceReference": 42 }
            },
            { "id": 9, "name": "native", "line": 1, "column": 1 }
        ]});
        let frames = parse_stack_frames(&body);
        assert_eq!(frames.len(), 3);

        assert_eq!(frames[0].source_path.as_deref(), Some("/src/Foo.java"));
        assert_eq!(frames[0].source_name.as_deref(), Some("Foo.java"));
        // sourceReference=0 → 无虚拟源码
        assert_eq!(frames[0].source_reference, None);

        // 无 path 但有引用 → 虚拟源码
        assert_eq!(frames[1].source_path, None);
        assert_eq!(frames[1].source_name.as_deref(), Some("Bar.java"));
        assert_eq!(frames[1].source_reference, Some(42));

        // 无 source 字段 → 全空，不 panic
        assert_eq!(frames[2].source_path, None);
        assert_eq!(frames[2].source_name, None);
        assert_eq!(frames[2].source_reference, None);
    }

    #[test]
    fn parse_source_content_reads_text_and_missing_content_yields_empty() {
        assert_eq!(
            parse_source_content(&json!({ "content": "class A {}" })).expect("content"),
            "class A {}"
        );
        // 适配器未回 content → 空串（不 panic）
        assert_eq!(parse_source_content(&json!({})).expect("empty"), "");
    }

    #[test]
    fn parse_source_content_rejects_over_limit_instead_of_truncating() {
        // 夹具尺寸：`MAX_SOURCE_BYTES` 是 u64，测试按 usize 使用（单次转换，三处复用）。
        let limit = usize::try_from(MAX_SOURCE_BYTES).expect("source limit fits usize");
        let over = "x".repeat(limit + 1);
        assert!(matches!(
            parse_source_content(&json!({ "content": over })),
            Err(AppError::Dap(_))
        ));
        // 恰好等于上限 → 放行（边界）
        let exact = "x".repeat(limit);
        assert_eq!(
            parse_source_content(&json!({ "content": exact }))
                .expect("exact limit")
                .len(),
            limit
        );
    }

    #[test]
    fn parse_stack_frames_rejects_non_positive_reference_and_bad_body() {
        let body = json!({ "stackFrames": [
            { "id": 1, "name": "a", "source": { "sourceReference": -3 } },
            { "id": 2, "name": "b", "source": { "sourceReference": "x" } }
        ]});
        let frames = parse_stack_frames(&body);
        assert_eq!(frames[0].source_reference, None);
        assert_eq!(frames[1].source_reference, None);
        // 缺字段 / 非数组 → 空列表（不 panic）
        assert!(parse_stack_frames(&json!({})).is_empty());
        assert!(parse_stack_frames(&json!({ "stackFrames": "x" })).is_empty());
    }
}
