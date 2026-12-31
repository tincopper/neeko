//! 会话生命周期事件的发布：相位推进、错误直发、reader 退出判定、panic 载荷。

use crate::lsp::attempt_diagnostics::{AttemptDiagnostics, TAIL_INLINE_MAX_BYTES};
use crate::lsp::session::lifecycle::{crash_message, Lifecycle};
use crate::lsp::session::status::LspSessionStatus;
use crate::lsp::transport::LspTransport;

/// 推进生命周期相位并经 transport 发布事件（session 未构造时也可用的自由函数）。
///
/// **终态门**：进入终态（关闭 / 崩溃）后唯一允许继续发布的投影是 `stopped` 本身
/// （关闭路径先 `Lifecycle::close()` 再发终态事件）。其余状态 —— 尤其是由 work-done
/// 进度合成的 `indexing` 与握手完成后的 `ready` —— 一律丢弃：迟到的服务端通知不得
/// 把状态标 chip 从终态“复活”成绿点（而 `snapshot()` 读同一个 lifecycle 仍报
/// `stopped`，两者必须同源）。
pub(crate) fn publish_status(
    lifecycle: &Lifecycle,
    transport: &dyn LspTransport,
    project_path: &str,
    language_id: &str,
    status: LspSessionStatus,
    message: Option<&str>,
    progress_pct: Option<u32>,
) {
    let terminal_notice = matches!(status, LspSessionStatus::Stopped);
    if lifecycle.is_terminal() && !terminal_notice {
        log::debug!(
            "[LSP] Dropping {} event for {project_path}:{language_id}: session already terminal",
            status.as_str()
        );
        return;
    }
    lifecycle.set(&status);
    transport.push_session_event(
        project_path,
        language_id,
        status.as_str(),
        message,
        progress_pct,
    );
}

/// Push a session `error` lifecycle event to the frontend.
///
/// 失败路径（会话尚未构造 / reader 线程内）没有 `&self` 可借用，统一经此直发；
/// 状态串取自类型化枚举，保证与 `publish_status` 同源。
pub(crate) fn emit_session_error(
    transport: &dyn LspTransport,
    project_path: &str,
    language_id: &str,
    message: &str,
) {
    transport.push_session_event(
        project_path,
        language_id,
        LspSessionStatus::Error(message.to_string()).as_str(),
        Some(message),
        None,
    );
}

/// Reader 循环退出时的崩溃判定 + 事件发布。
///
/// 判定完全交给 [`Lifecycle::on_reader_exit`]（单一真相，天然幂等）：
/// 优雅关闭（close 路径已先落终态）→ 静默，避免「关闭后闪错误」；
/// 非优雅关闭（子进程提前退出，如 `kill gopls`）→ 发 `error` 供前端展示
/// message + 重试入口。返回是否本次真的发出了崩溃事件。
///
/// capture-at-transition：文案在本函数**一次合成**（`crash_message` + 证据尾部），
/// 存入 lifecycle 并写进该次尝试的键控诊断 —— 事件与快照投影同一份字符串。
pub(crate) fn on_reader_exit(
    lifecycle: &Lifecycle,
    transport: &dyn LspTransport,
    project_path: &str,
    language_id: &str,
    server_name: &str,
    diagnostics: &AttemptDiagnostics,
    init_completed: &std::sync::atomic::AtomicBool,
) -> bool {
    // 握手未完成 ⇒ 本次尝试还**没有**成为会话：终态由 manager 的装配失败分支唯一
    // 落账（审计 channel D13）。两处都写会让同一故障产生两条不同文案的 error。
    // 注意 `drain_pending` 仍必须先跑完（等待方要快速失败），此处只管终态归属。
    if !init_completed.load(std::sync::atomic::Ordering::Acquire) {
        log::debug!(
            "[LSP] reader exited for {project_path}:{language_id} before initialize completed; \
             terminal state is owned by the assembly failure path"
        );
        return false;
    }
    let tail = diagnostics.tail_inline(TAIL_INLINE_MAX_BYTES);
    let message = crash_message(server_name, tail.as_deref());
    if !lifecycle.on_reader_exit(&message) {
        return false;
    }
    diagnostics.record_failure(&message);
    emit_session_error(transport, project_path, language_id, &message);
    true
}

/// panic 载荷 → 可读文案（应用无全局 panic hook，载荷必须落进日志）。
pub(crate) fn panic_payload_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic payload".to_string())
}
