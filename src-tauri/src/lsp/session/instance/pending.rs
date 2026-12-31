//! 在途请求：reader 退出 / 超时后摘除发送端，以及有界等待的看门狗。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;

use anyhow::{Context, Result};
use lsp_server::{Message, RequestId};

use crate::lsp::session::request::PendingSender;

/// 摘掉全部在途等待的发送端（reader 已退出 ⇒ 响应不可能再到达，等待方应快速失败
/// 而不是挂死）。
pub(super) fn drain_pending(pending: &Mutex<HashMap<RequestId, PendingSender>>) {
    if let Ok(mut map) = pending.lock() {
        map.clear();
    }
}

/// 等待 `initialize` 响应，且**不得挂死**（两条独立的解锁条件）：
/// 1. reader 线程退出 ⇒ 响应不可能再到达 → 摘掉 pending 发送端快速失败
///    （mode ⑤/⑥：子进程启动后立即退出，失败必须产生才能「自我解释」）；
/// 2. `timeout` 到期 ⇒ 看门狗摘掉 pending 发送端 → 同样以「无响应」失败
///    （服务器**活着但不答**：jdtls 撞 `-data` 锁 / OSGi 卡死）。
///
/// 两条路径都走既有 `drain` 语义，不引入新原语；失败文案不变，装配失败路径照原样
/// 合成内联证据（kill 进程 + 单次终态文案）。
pub(super) fn await_init_response(
    req_id: RequestId,
    init_rx: tokio::sync::oneshot::Receiver<Message>,
    pending: &Arc<Mutex<HashMap<RequestId, PendingSender>>>,
    reader: &thread::JoinHandle<Result<()>>,
    timeout: std::time::Duration,
) -> Result<Message> {
    if reader.is_finished() {
        // 关窗：reader 在「插入 sender」与「本检查」之间退出时，它在出口的 drain
        // 可能已经跑过（见 reader 闭包），这里补一次。
        drain_pending(pending);
    }
    // 与 shutdown 等响应同一不变量：到期摘掉该 id 的发送端 → `blocking_recv` 立刻
    // 以「无响应」失败。没有它，服务器「活着但不答」会把阻塞线程与 per-key 创建门
    // 一起永久占住（审计 channel D1）。
    if let Err(e) = spawn_pending_watchdog(pending, req_id.clone(), timeout, "lsp-init-watchdog") {
        // 没看门狗就只能无界等 —— 宁可快速失败，也不退回到无界等待。
        if let Ok(mut map) = pending.lock() {
            map.remove(&req_id);
        }
        return Err(anyhow::anyhow!("Failed to spawn init watchdog: {e}"));
    }
    let response = init_rx
        .blocking_recv()
        .context("LSP initialization: no response received");
    if let Ok(mut map) = pending.lock() {
        map.remove(&req_id);
    }
    response
}

/// 有界等待的看门狗：到期把 `req_id` 从 `pending` 摘除 ⇒ 对应的 `blocking_recv`
/// 立即以「无响应」失败。
///
/// 与 [`drain_pending`] 是同一不变量（摘除发送端 = 宣告响应不可能再到达），只是触发
/// 条件从「reader 退出」换成「超时」。响应先到时，看门狗在下一轮轮询发现条目已不在
/// 便自行退出（最多多活一个轮询间隔）。
///
/// 存在的理由：`spawn_blocking` 线程与 per-key 门都不是无界资源，服务器沉默时不许
/// 永久阻塞（红线 3 的形态）。返回 `Err` 表示线程没起来 —— 调用方必须放弃等待。
pub(super) fn spawn_pending_watchdog(
    pending: &Arc<Mutex<HashMap<RequestId, PendingSender>>>,
    req_id: RequestId,
    timeout: std::time::Duration,
    thread_name: &str,
) -> std::io::Result<()> {
    /// 轮询间隔：只用于「响应已到 / 未到」的快速退出，不决定宽限时长。
    const WATCHDOG_POLL: std::time::Duration = std::time::Duration::from_millis(5);

    let pending = Arc::clone(pending);
    thread::Builder::new()
        .name(thread_name.to_string())
        .spawn(move || {
            let deadline = std::time::Instant::now() + timeout;
            loop {
                match pending.lock() {
                    // 已被响应路径 / reader 的 drain 摘除 → 无需再等
                    Ok(map) if !map.contains_key(&req_id) => return,
                    Ok(_) => {}
                    Err(_) => return,
                }
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    if let Ok(mut map) = pending.lock() {
                        map.remove(&req_id);
                    }
                    return;
                }
                thread::sleep(remaining.min(WATCHDOG_POLL));
            }
        })
        .map(|_handle| ())
}
