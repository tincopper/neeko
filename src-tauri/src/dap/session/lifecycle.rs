//! DAP 会话生命周期：启动 / 连接 / 握手 / 终止。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::Mutex;

use super::super::adapter::{self, DebugAdapterPlugin};
use super::super::client::{DapClient, DapEventHandler};
use super::super::events::DapEventSink;
use super::super::process;
use super::super::transport::{self, DapIo};
use super::super::types::{
    AdapterKind, BreakpointSpec, HandshakeOrder, LaunchConfig, SessionStatus,
};
use super::core::{DapSession, SessionHandler, SessionScope, NEXT_SESSION};
use crate::common::executor::factory::ExecTarget;
use crate::common::executor::ProcessGuard;
use crate::AppError;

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

    pub(super) async fn finish_terminated(&self, message: Option<String>, body: Value) {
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
            let removed = tokio::task::spawn_blocking(move || {
                super::super::cleanup::cleanup_debug_artifacts(&root)
            })
            .await
            .unwrap_or(0);
            if removed > 0 {
                log::info!("[dap] removed {removed} debug artifact(s) under {label}");
            }
        }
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
}
