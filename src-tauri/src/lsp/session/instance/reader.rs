//! reader 线程：进程 I/O 的唯一观测者 —— 响应 / 通知 / 服务端请求的分发与崩溃判定。

use std::collections::{HashMap, HashSet};
use std::io::BufReader;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::Result;
use crossbeam_channel::Sender;
use lsp_server::{Message, RequestId};

use crate::lsp::attempt_diagnostics::AttemptDiagnostics;
use crate::lsp::diag_bus::DiagnosticBus;
use crate::lsp::session::lifecycle::Lifecycle;
use crate::lsp::session::notify::{
    handle_diagnostics_notification, handle_log_message_notification, handle_progress_notification,
    handle_server_status_notification, SERVER_STATUS_METHOD,
};
use crate::lsp::session::request::PendingSender;
use crate::lsp::settings_model::SettingsModel;
use crate::lsp::transport::LspTransport;

use super::events::{on_reader_exit, panic_payload_message};
use super::pending::drain_pending;

/// reader 线程闭包的捕获项：由装配侧备齐，线程函数只做 spawn 与循环。
pub(super) struct ReaderThreadCtx {
    pub(super) reader_stream: BufReader<Box<dyn std::io::Read + Send>>,
    pub(super) pending: Arc<Mutex<HashMap<RequestId, PendingSender>>>,
    pub(super) project_path: String,
    pub(super) workspace_root: String,
    pub(super) language_id: String,
    pub(super) server_name: String,
    pub(super) transport: Arc<dyn LspTransport>,
    pub(super) settings: SettingsModel,
    pub(super) writer: Sender<Message>,
    pub(super) in_flight_progress: Arc<Mutex<HashSet<String>>>,
    pub(super) lifecycle: Arc<Lifecycle>,
    pub(super) diagnostics: Arc<AttemptDiagnostics>,
    pub(super) init_completed: Arc<AtomicBool>,
    pub(super) diag_bus: Arc<DiagnosticBus>,
}

/// spawn reader 线程（进程 I/O 的唯一观测者）。
pub(super) fn spawn_reader_thread(ctx: ReaderThreadCtx) -> Result<thread::JoinHandle<Result<()>>> {
    let ReaderThreadCtx {
        reader_stream,
        pending: pending_clone,
        project_path: pp_reader,
        workspace_root: ws_root_reader,
        language_id: lang_id_clone,
        server_name: server_name_reader,
        transport: transport_clone,
        settings: settings_for_reader,
        writer: writer_for_reader,
        in_flight_progress: progress_tokens_reader,
        lifecycle: lifecycle_reader,
        diagnostics: diag_reader,
        init_completed: init_completed_reader,
        diag_bus,
    } = ctx;
    thread::Builder::new()
        .name(format!(
            "lsp-reader-{}",
            &server_name_reader[..4.min(server_name_reader.len())]
        ))
        .spawn(move || -> Result<()> {
            let mut reader_stream = reader_stream;
            // 手动接管 read 结果（不再用 `?` 提前返回）：循环结束点统一做
            // 崩溃判定 —— 非优雅关闭时子进程退出 = 崩溃信号（AC2）。catch_unwind
            // 兜底循环体内任何 panic（含 pending 锁中毒的早退路径）也补发崩溃
            // 事件：reader 线程静默死亡会让状态栏永久停在 running（M2 反目标）。
            // catch_unwind 会把闭包捕获的所有权带走，崩溃事件参数须在进入前克隆。
            let exit_transport = Arc::clone(&transport_clone);
            let exit_pp = pp_reader.clone();
            let exit_lang = lang_id_clone.clone();
            let exit_name = server_name_reader.clone();
            let exit_lifecycle = Arc::clone(&lifecycle_reader);
            let init_completed_exit = Arc::clone(&init_completed_reader);
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let read_result = loop {
                    match Message::read(&mut reader_stream) {
                        Ok(Some(msg)) => match &msg {
                            Message::Response(resp) => {
                                // 锁中毒不得 `?` 提前返回：那会绕过循环出口的崩溃判定。
                                let mut map = match pending_clone.lock() {
                                    Ok(map) => map,
                                    Err(e) => {
                                        break Err(anyhow::anyhow!(
                                            "LSP reader pending lock poisoned: {}",
                                            e
                                        ))
                                    }
                                };
                                if let Some(tx) = map.remove(&resp.id) {
                                    let _ = tx.send(msg);
                                    continue;
                                }
                                log::debug!("[LSP] Dropping unmatched response id={:?}", resp.id);
                            }
                            Message::Notification(notif) => {
                                if notif.method == "textDocument/publishDiagnostics" {
                                    handle_diagnostics_notification(
                                        &notif.params,
                                        &pp_reader,
                                        &lang_id_clone,
                                        &diag_bus,
                                    );
                                } else if notif.method == "window/logMessage" {
                                    // 服务器运行日志（gopls 全部走这里，从不写 stderr）→
                                    // 与 stderr 泵同宿主（attempt_diagnostics），「View
                                    // logs」面板对两类服务器才有相同的信息量。
                                    handle_log_message_notification(
                                        &notif.params,
                                        &server_name_reader,
                                        &diag_reader,
                                    );
                                } else if notif.method == "window/workDoneProgress"
                                    || notif.method == "$/progress"
                                {
                                    handle_progress_notification(
                                        &notif.params,
                                        &pp_reader,
                                        &lang_id_clone,
                                        &lifecycle_reader,
                                        &*transport_clone,
                                        &progress_tokens_reader,
                                    );
                                } else if notif.method == SERVER_STATUS_METHOD {
                                    // rust-analyzer 就绪语义（能力门控；消费点见
                                    // `notify::handle_server_status_notification`，红线 14）。
                                    handle_server_status_notification(
                                        &notif.params,
                                        &pp_reader,
                                        &lang_id_clone,
                                        &lifecycle_reader,
                                        &*transport_clone,
                                        &progress_tokens_reader,
                                    );
                                }
                            }
                            Message::Request(req) => {
                                let root = url::Url::from_directory_path(&ws_root_reader)
                                    .ok()
                                    .map(|u| u.to_string());
                                let ctx = crate::lsp::server_request::ServerRequestCtx {
                                    workspace_folder_uri: root.as_deref(),
                                    project_path: &pp_reader,
                                    language_id: &lang_id_clone,
                                    transport: &*transport_clone,
                                    settings: &settings_for_reader,
                                };
                                let resp = crate::lsp::server_request::respond_to_server_request(
                                    req, &ctx,
                                );
                                log::debug!(
                                    "[LSP] Answered server request: {} id={:?}",
                                    req.method,
                                    req.id
                                );
                                if let Err(e) = writer_for_reader.send(Message::Response(resp)) {
                                    log::warn!(
                                        "[LSP] Failed to send response for server request {}: {}",
                                        req.method,
                                        e
                                    );
                                }
                            }
                        },
                        // `Ok(None)` = 服务端关闭了连接（收到 exit 通知后）。这**不是**
                        // 优雅关闭的判据：Neeko 主动关闭的判据在 lifecycle（close 路径
                        // 先落终态）。此处仅结束循环，由出口统一判定（未主动关闭即崩溃）。
                        Ok(None) => break Ok(()),
                        Err(e) => {
                            break Err(anyhow::anyhow!("LSP reader: read error: {e}"));
                        }
                    }
                };
                // 出口统一判定（幂等）：优雅关闭 → 静默；否则崩溃 → error + 重试。
                // reader 已死 ⇒ 任何在途等待（含 initialize 握手）不可能再拿到响应：
                // 先摘掉全部发送端，让等待方按「无响应」快速失败，而不是把 sender
                // 留在 pending 里永久挂死（mode ⑤/⑥ 的可解释性依赖这条）。
                drain_pending(&pending_clone);
                on_reader_exit(
                    &lifecycle_reader,
                    &*transport_clone,
                    &pp_reader,
                    &lang_id_clone,
                    &server_name_reader,
                    &diag_reader,
                    &init_completed_reader,
                );
                read_result
            }));
            match result {
                Ok(read_result) => read_result,
                Err(payload) => {
                    // 循环体内 panic：仍按崩溃发事件（状态栏可给出重试入口），
                    // 并把 panic 载荷写进日志 —— 应用无全局 panic hook，载荷若丢
                    // 弃则只进 stderr，打包后的 GUI 里无处可查。
                    let detail = panic_payload_message(&*payload);
                    log::error!(
                        "[LSP] reader thread panicked for {pp_reader}:{lang_id_clone}: {detail}"
                    );
                    // panic 早退同样摘发送端（锁若已中毒则退化为不做）。
                    drain_pending(&pending_clone);
                    on_reader_exit(
                        &exit_lifecycle,
                        &*exit_transport,
                        &exit_pp,
                        &exit_lang,
                        &exit_name,
                        &diag_reader,
                        &init_completed_exit,
                    );
                    Err(anyhow::anyhow!("LSP reader thread panicked: {detail}"))
                }
            }
        })
        .map_err(|e| anyhow::anyhow!("Failed to spawn LSP reader thread: {}", e))
}
