//! 会话装配：安装检查、`--version` 探测、进程 / I/O 线程启动与 `initialize` 握手。

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::{Context, Result};
use crossbeam_channel::{Receiver, Sender};
use lsp_server::{Message, Notification, Request, RequestId};

use crate::lsp::attempt_diagnostics::TAIL_INLINE_MAX_BYTES;
use crate::lsp::inflight::InflightRequestTracker;
use crate::lsp::plugin::LspPlugin;
use crate::lsp::process::{classify_probe_run, probe_command, ProbeVerdict};
use crate::lsp::session::lifecycle::Lifecycle;
use crate::lsp::session::request::{self, PendingSender};
use crate::lsp::session::status::LspSessionStatus;
use crate::lsp::spawn_spec::LspExecContext;
use crate::lsp::types::{parse_server_version_output, LspServerInfo};

use super::capabilities::{
    build_client_capabilities, init_options_for, merge_client_capabilities,
    parse_initialize_response,
};
use super::events::publish_status;
use super::pending::await_init_response;
use super::session::{request_timeout_for, LspSession, SessionPlumbing};

/// `<server> --version` 探测超时。重量级服务器（jdtls 的完整 OSGi JVM）由插件
/// 数据 `tuning.version_probe=false` 直接跳过探测，不走这里。
const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

/// `initialize` 握手的通用上限：插件未声明 `request_timeout_ms` 时用它。
///
/// 60s 覆盖「进程启动 + 项目首次索引」的常规区间；重量级服务器（java / rust）由插件
/// 数据声明更大的值。**不允许无界**：服务器活而不答会永久占住 `spawn_blocking` 线程
/// 与 per-key 创建门，使该 key 的全部 LSP 命令悬挂。
const INIT_TIMEOUT_DEFAULT: std::time::Duration = std::time::Duration::from_secs(60);

impl LspSession {
    pub(crate) fn new(
        plugin: &LspPlugin,
        project_path: &str,
        workspace_root: &Path,
        exec_target: crate::common::executor::factory::ExecTarget,
        plumbing: SessionPlumbing,
    ) -> Result<Self> {
        let SessionPlumbing {
            app_handle,
            diag_bus,
            transport,
            diagnostics,
            settings,
        } = plumbing;
        let language_id = plugin.language_id.to_string();
        let server_name = plugin.server_binary.to_string();
        // Non-UTF-8 segments are lossy-mapped to `�`; this mirrors how the
        // existing code elsewhere in the codebase falls back to the project
        // root on unrepresentable paths. `url::Url::from_directory_path` and
        // the JSON `rootPath` field both need a `&str`, so we must pick a
        // string representation here. Crucially, `workspace_root` (the `Path`)
        // is still used for `from_directory_path` and `starts_with` checks,
        // so lossy conversion only affects the textual `rootPath` the server
        // sees — the on-disk resolution stays correct.
        let workspace_root_str = workspace_root.to_string_lossy().into_owned();

        // 执行上下文（P2a）：探测 / 启动 / 安装共用同一个「在哪执行」。env 由插件
        // tuning 派生（不按语言名分支），必须在探测之前就绪。
        let ctx = LspExecContext::for_session(plugin, workspace_root, exec_target);

        if !crate::lsp::installer::check_plugin_installed(plugin, &ctx.target) {
            log::info!(
                "[LSP] {} not found in project env, attempting auto-install for: {}",
                server_name,
                language_id
            );
            match crate::lsp::installer::install_plugin_server(plugin, &app_handle, &ctx) {
                Ok(true) => {
                    log::info!("[LSP] Auto-install succeeded for {}", language_id);
                    if !crate::lsp::installer::check_plugin_installed(plugin, &ctx.target) {
                        // 文案必须指向**真实原因**：下载式安装的产物在目标环境的
                        // `~/.neeko/bin`（可能不在 PATH 上），而不是安装失败 —— 让用户
                        // 去查安装只会白费一轮。
                        anyhow::bail!(
                            "{} was installed but is not on the project environment PATH. \
                             Download-style installs land in ~/.neeko/bin — add that directory \
                             to the PATH of the project environment (or install {} so PATH \
                             resolves it) and restart Neeko.",
                            server_name,
                            server_name
                        );
                    }
                }
                Ok(false) => {
                    log::info!("[LSP] No auto-install method for {}, skipping", language_id);
                }
                Err(e) => {
                    log::error!("[LSP] Auto-install failed for {}: {}", language_id, e);
                    anyhow::bail!(
                        "Failed to auto-install {}. Install it manually: {}",
                        server_name,
                        e
                    );
                }
            }
        }

        let cmd = &plugin.server_command;
        if cmd.is_empty() {
            anyhow::bail!("LSP server command is empty for {}", language_id);
        }
        log::info!(
            "[LSP] Spawning server: language={} binary={:?} project={} env={:?}",
            language_id,
            cmd,
            project_path,
            std::mem::discriminant(&ctx.target)
        );

        let args: Vec<&str> = cmd[1..].iter().map(|s| s.as_str()).collect();

        // 探测策略由插件自带 tuning 声明（见 plugin/builtins/java.rs 的 jdtls
        // 调优）：跳过探测的服务器版本降级为 unknown。session 层不按语言名分支。
        //
        // 形态判据按 design §2.2（方案 A「分形」）：
        // - 执行不了（Err）→ 真实启动必以同一错误失败，直接失败（不白跑一次 spawn）；
        // - 可执行但拒绝应答（非零 + stderr）→ 证据入诊断与失败消息，**继续启动**
        //   （由 spawn + 握手兜底）——「不支持 --version」的服务器不得被误杀；
        // - 弱信号（非零无 stderr / 超时）→ 仅记录。
        let mut server_info = if !plugin.tuning.version_probe {
            LspServerInfo::unknown()
        } else {
            // 探测目标由插件数据决定（默认服务器自身的 `--version`）：gopls 声明的是
            // `go version` —— 它的行为由 Go 工具链版本约束，且不支持 GNU 风格 `--version`。
            let probe_binary = plugin
                .tuning
                .version_probe_binary
                .unwrap_or(cmd[0].as_str());
            let probe_args = plugin.tuning.version_probe_args;
            // 日志要写**真实**跑的命令，否则「为什么不支持 --version」无从对账。
            let probe_label = if probe_args.is_empty() {
                probe_binary.to_string()
            } else {
                format!("{probe_binary} {}", probe_args.join(" "))
            };
            let run = probe_command(&ctx, probe_binary, probe_args, PROBE_TIMEOUT);
            match classify_probe_run(&run) {
                ProbeVerdict::Answered => {
                    let stdout = run.as_ref().map(|r| r.stdout.as_str()).unwrap_or("");
                    let stderr = run.as_ref().map(|r| r.stderr.as_str()).unwrap_or("");
                    parse_server_version_output(if stdout.trim().is_empty() {
                        stderr
                    } else {
                        stdout
                    })
                }
                ProbeVerdict::Refused { evidence } => {
                    diagnostics.push_line(
                        "warn",
                        &format!("{probe_label} refused to answer: {evidence}"),
                    );
                    LspServerInfo::unknown()
                }
                ProbeVerdict::Weak { note } => {
                    diagnostics.push_line("info", &format!("{probe_label}: {note}"));
                    LspServerInfo::unknown()
                }
                ProbeVerdict::NotRunnable { reason } => {
                    // 「修法」提示由插件 install 数据派生（数据驱动，红线 15）。
                    // 终态单写者：此处只上抛，落账（log + outcome）归 manager。
                    return Err(anyhow::anyhow!(
                        "Failed to run {} in the session environment: {}{}",
                        server_name,
                        reason,
                        crate::lsp::installer::install_hint(plugin).unwrap_or_default()
                    ));
                }
            }
        };

        // Tooling JDK 对齐（VSCode `java.jdt.ls.java.home` 语义）：env 已在上面的
        // `LspExecContext` 中派生（`java_home_from_path` 插件数据），不按语言名判断。
        let mut process = crate::lsp::process::spawn_lsp_process(&ctx, &cmd[0], &args)
            .map_err(|e| anyhow::anyhow!("Failed to spawn LSP server {}: {}", server_name, e))?;

        let process_pid = process.pid;
        // 生命周期唯一真相：spawn 前建立，reader 线程与后续所有发布共用同一 Arc。
        let lifecycle = Arc::new(Lifecycle::new());
        // 生命周期起点：spawn 成功后即推 starting（此时 session 结构尚未构造，
        // 只能经自由函数发布；状态相位与事件文案同源，见 `publish_status`）。
        publish_status(
            &lifecycle,
            transport.as_ref(),
            project_path,
            &language_id,
            LspSessionStatus::Starting,
            Some(&format!("Starting {}...", server_name)),
            None,
        );

        let (child_stdin, child_stdout, child_stderr) =
            process.take_stdio().map_err(|e| anyhow::anyhow!(e))?;
        let (writer_tx, writer_rx): (Sender<Message>, Receiver<Message>) =
            crossbeam_channel::unbounded();

        let mut child_stdin_w = child_stdin;
        let _writer_handle = thread::Builder::new()
            .name(format!(
                "lsp-writer-{}",
                &server_name[..4.min(server_name.len())]
            ))
            .spawn(move || -> Result<()> {
                for msg in writer_rx {
                    msg.write(&mut child_stdin_w)
                        .context("LSP writer: failed to write message")?;
                }
                Ok(())
            })
            .map_err(|e| anyhow::anyhow!("Failed to spawn LSP writer thread: {}", e))?;

        let stderr_name = server_name.clone();
        let diag_pump = Arc::clone(&diagnostics);
        let stderr_handle = thread::Builder::new()
            .name(format!(
                "lsp-stderr-{}",
                &server_name[..4.min(server_name.len())]
            ))
            .spawn(move || {
                let reader = BufReader::new(child_stderr);
                for line in reader.lines() {
                    let l = match line {
                        Ok(l) => l,
                        Err(_) => break,
                    };
                    let trimmed = l.trim_end().to_string();
                    if !trimmed.is_empty() {
                        let level = if trimmed.contains("error") || trimmed.contains("panic") {
                            "error"
                        } else if trimmed.contains("warn") {
                            "warn"
                        } else {
                            "info"
                        };
                        log::warn!("[LSP][{} stderr] {}", stderr_name, trimmed);
                        // 证据写入身份键句柄（不随失败蒸发；生代隔离由句柄保证）。
                        //
                        // 域 = `ServerInternal`：**stderr 是服务器自己说的话**。它的
                        // `level` 只能靠文本猜（没有结构化字段），所以更不该让它冒充
                        // 客户端结论 —— Eclipse/m2e 的内部异常正是从这里冒出来的。
                        diag_pump.push_line_from(
                            crate::lsp::types::LogSource::ServerInternal,
                            level,
                            &trimmed,
                        );
                    }
                }
            })
            .ok();

        let root_uri = url::Url::from_directory_path(workspace_root)
            .map_err(|_| anyhow::anyhow!("Invalid workspace root: {}", workspace_root_str))?
            .to_string();
        let pending: Arc<Mutex<HashMap<RequestId, PendingSender>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let reader_stream = BufReader::new(child_stdout);
        let in_flight_progress: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
        // 握手完成的观测位：`false` 期间 reader 出口**不写**终态（终态由 manager 的
        // 装配失败分支唯一落账），握手成功后才交棒给 reader 的崩溃判定
        // （审计 channel D13：两个写者会让同一故障发出两条不同文案的 error）。
        let init_completed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        // reader 线程是"进程何时死"的唯一观测者：它退出时把相位写进 lifecycle，
        // 快照与存活判定据此读取（不再各自轮询 JoinHandle）。session 结构持有同一 Arc。
        let reader_handle = super::reader::spawn_reader_thread(super::reader::ReaderThreadCtx {
            reader_stream,
            pending: Arc::clone(&pending),
            project_path: project_path.to_string(),
            workspace_root: workspace_root_str.to_string(),
            language_id: language_id.clone(),
            server_name: server_name.clone(),
            transport: Arc::clone(&transport),
            // 设置快照随 reader 线程走：`workspace/configuration` 在 reader 线程上应答。
            settings,
            writer: writer_tx.clone(),
            in_flight_progress: Arc::clone(&in_flight_progress),
            lifecycle: Arc::clone(&lifecycle),
            diagnostics: Arc::clone(&diagnostics),
            init_completed: Arc::clone(&init_completed),
            diag_bus,
        })?;

        let (init_tx, init_rx) = tokio::sync::oneshot::channel::<Message>();
        let mut init_params = serde_json::json!({
            "processId": std::process::id(), "rootUri": root_uri, "rootPath": workspace_root_str,
            "workspaceFolders": [{ "uri": root_uri, "name": Path::new(&workspace_root_str).file_name().and_then(|n| n.to_str()).unwrap_or("workspace") }],
            "capabilities": merge_client_capabilities(build_client_capabilities(), plugin),
            "clientInfo": { "name": "neeko", "version": env!("CARGO_PKG_VERSION") }
        });
        // JDT 扩展字段归属 initializationOptions（非 capabilities）。两者皆无时
        // 不注入该键 —— 保持既有各语言 initialize 载荷不变（空对象注入是无谓变更）。
        if let Some(init_options) = init_options_for(plugin) {
            if let Some(obj) = init_params.as_object_mut() {
                obj.insert("initializationOptions".into(), init_options);
            }
        }

        // 握手预算取插件数据（冷启动慢的服务器自行声明），未声明回落到通用默认。
        // 服务器活而不答（jdtls 撞 `-data` 锁）时，无 deadline 会永久占住阻塞线程与
        // per-key 创建门（审计 channel D1）。
        let init_timeout = plugin
            .request_timeout_ms
            .map_or(INIT_TIMEOUT_DEFAULT, |ms| {
                std::time::Duration::from_millis(u64::from(ms))
            });

        // id 必须来自唯一 allocator：硬编码 `1` 与业务自增的起点同值，靠「init 先完成、
        // 会话才交付」的时序才不相撞（审计 channel D4）。
        let init_req_id = request::next_request_id();
        request::register_pending(&pending, &init_req_id, init_tx)
            .map_err(|e| anyhow::anyhow!("LSP initialize: {e}"))?;

        let init_req = Request::new(init_req_id.clone(), "initialize".to_string(), init_params);
        writer_tx
            .send(Message::Request(init_req))
            .context("Failed to send initialize request")?;

        let init_response = match await_init_response(
            init_req_id.clone(),
            init_rx,
            &pending,
            &reader_handle,
            init_timeout,
        ) {
            Ok(response) => response,
            Err(e) => {
                // 子进程已退出（reader 线程结束 → init 发送端断开）。先把 stderr 泵
                // 收敛（kill → join 收在 EOF 上），再读证据尾部 —— 内联证据的确定性
                // 依赖此顺序（见 design「终态文案与内联证据」），否则会与泵赛跑而拿到
                // 空尾巴，恰是本任务要修的时刻。
                process.kill();
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                let tail = diagnostics.tail_inline(TAIL_INLINE_MAX_BYTES);
                let message = inline_failure(&e.to_string(), tail.as_deref());
                // 终态单写者：文案随 `Err` 上抛，由 manager 经**本次尝试的句柄**
                // `record_failure` 一次落账（同时进 log）。此处再推一遍会让同一条
                // 消息在 View logs 里出现两次（见 design「单写者与 begin 落点」）。
                return Err(anyhow::anyhow!(message));
            }
        };
        let server_capabilities = parse_initialize_response(init_response)?;
        // 握手成功 ⇒ 交棒：此后的 reader 退出是真正的崩溃信号（终态写者唯一）。
        init_completed.store(true, std::sync::atomic::Ordering::Release);

        log::info!("[LSP] {} initialized, capabilities received", server_name);
        publish_status(
            &lifecycle,
            transport.as_ref(),
            project_path,
            &language_id,
            LspSessionStatus::Initializing,
            None,
            None,
        );

        let notif = Notification::new("initialized".to_string(), serde_json::json!({}));
        writer_tx
            .send(Message::Notification(notif))
            .context("Failed to send initialized notification")?;
        {
            let mut map = pending
                .lock()
                .map_err(|e| anyhow::anyhow!("LSP init pending lock poisoned: {}", e))?;
            map.remove(&init_req_id);
        }

        server_info.memory_mb = 0.0;

        let session = Self {
            language_id,
            project_path: project_path.to_string(),
            server_name,
            writer: writer_tx,
            pending,
            inflight: Arc::new(Mutex::new(InflightRequestTracker::new())),
            reader: Some(reader_handle),
            shutdown_grace: std::time::Duration::from_millis(u64::from(
                plugin.tuning.shutdown_grace_ms,
            )),
            request_timeout: request_timeout_for(plugin),
            server_capabilities,
            child: Some(process),
            process_pid,
            server_info,
            transport,
            in_flight_progress,
            lifecycle,
        };
        // 生命周期终态：initialize 握手成功 → Ready（相位与事件同一入口，单写点）。
        session.publish(LspSessionStatus::Ready, None, None);
        Ok(session)
    }
}

/// 失败文案内联证据尾部（P1a）：`{base} | server stderr: {tail}` —— 与
/// `dap/session/` 的 `"{base} | adapter stderr: {detail}"` 同构。
fn inline_failure(base: &str, tail: Option<&str>) -> String {
    match tail.map(str::trim).filter(|tail| !tail.is_empty()) {
        Some(tail) => format!("{base} | server stderr: {tail}"),
        None => base.to_string(),
    }
}
