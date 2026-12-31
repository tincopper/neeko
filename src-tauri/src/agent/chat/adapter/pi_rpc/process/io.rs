//! Pi rpc 的 NDJSON 与 stderr I/O 辅助逻辑。

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::common::error::AppError;

/// 保留的 stderr 尾部上限（字节）。
///
/// 有界的原因：stderr 是**诊断信息**，不是数据通道。病态输出（循环报错、
/// 日志回显）不能让一个只用来解释失败的缓冲无限涨下去。2KB 够放
/// `No session found matching '<id>'` 这类原因文案。
pub(super) const STDERR_TAIL_LIMIT: usize = 2048;

/// stderr 的**有界**尾部 + 排空状态。
///
/// 抽成独立结构而不是两个散字段：尾部内容与「排空完成」是同一件事的两个观测面，
/// 必须由同一个 task 成对维护 —— 分开后没人保证 `done` 置位时尾部已经写完。
#[derive(Default)]
pub(super) struct StderrSink {
    /// 有界尾部（见 [`STDERR_TAIL_LIMIT`]）。**只用于解释错误**。
    pub(super) tail: std::sync::Mutex<String>,
    /// stderr 已 EOF（进程的 stderr 关闭）。
    pub(super) done: std::sync::atomic::AtomicBool,
    /// 与 `done` 配套的唤醒：`annotate` 在尾部为空时**有界**等它收尾。
    pub(super) settled: tokio::sync::Notify,
}

impl StderrSink {
    /// 往有界尾部追加一行。
    ///
    /// 归属在 `StderrSink` 上（而不是收一个 `&Mutex<String>`）：内容与它的上限是
    /// 同一件事的两个面，把锁字段穿过函数边界等于把「怎么存」泄给调用方。
    pub(super) fn append(&self, line: &str) {
        let mut buf = self
            .tail
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !buf.is_empty() {
            buf.push('\n');
        }
        buf.push_str(line);
        let tail = tail_of(&buf, STDERR_TAIL_LIMIT).to_string();
        *buf = tail;
    }
}

/// 拼装 `pi` 的启动参数：用户参数在前，适配器契约在后。
///
/// 抽成纯函数是为了能直测顺序 —— `spawn` 要起真进程，在它内部拼装的话
/// 测试只能复制一遍逻辑，实现被改坏时测试仍绿（本项目踩过这个坑）。
#[must_use]
pub(super) fn launch_args(user_args: &[&str]) -> Vec<String> {
    let mut args: Vec<String> = user_args.iter().map(|s| (*s).to_string()).collect();
    // 后写者胜：这两项必须在用户参数之后，见 `spawn` 的文档。
    args.extend([
        "--mode".to_string(),
        "rpc".to_string(),
        "--no-themes".to_string(),
    ]);
    args
}

/// 读循环：按行解析，响应进 pending，其余进事件通道。
pub(super) fn spawn_reader(
    stdout: crate::common::executor::BoxAsyncRead,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    ended: Arc<std::sync::atomic::AtomicBool>,
    event_tx: mpsc::Sender<Value>,
) {
    tokio::spawn(async move {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let mut lines = BufReader::new(stdout).lines();

        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                // 实测 pi 1.3.0 不产生非 JSON 行；容错到 warn 即可，不做单独收集
                //（为一条从不触发的路径写收集+展示链路是没有验证手段的死重量）。
                log::warn!(
                    "[pi-rpc] non-JSON stdout line: {}",
                    trimmed.chars().take(200).collect::<String>()
                );
                continue;
            };

            // 响应：有 id 且 type=="response" → 按 id 配对，**不进事件流**。
            if value.get("type").and_then(Value::as_str) == Some("response") {
                if let Some(id) = value.get("id").and_then(Value::as_str) {
                    if let Some(tx) = pending.lock().await.remove(id) {
                        let _ = tx.send(value);
                    }
                }
                continue;
            }

            if event_tx.send(value).await.is_err() {
                break; // 消费端已 drop
            }
        }

        log::debug!("[pi-rpc] stdout closed");
        // 读循环结束 → 在途请求**立刻**失败，而不是退化成 `AUX_TIMEOUT`(5s) 超时。
        //
        // 两种成因共用这个标志（也共用同一条错误文案）：
        // 1. stdout EOF（进程没了）—— 生产上的唯一常见成因；
        // 2. 事件消费端 drop（见上方 `break`）—— 此时**没人再读本连接的事件**，
        //    请求也就注定答不出来（留看它的只会是一个已废弃的会话）。
        //
        // 先置 `ended` 再 `clear()`：否则「clear 之后、请求注册之前」的窗口里
        // 新发的请求会等满超时（见 `request` 的同名检查）。
        ended.store(true, std::sync::atomic::Ordering::Relaxed);
        pending.lock().await.clear();
    });
}

/// stderr 读循环：按行累积**有界**尾部。
///
/// 逐行而非逐字节：错误原因都是行文本，按行切能让尾部从一条完整的原因开始
///（而不是从半个 UTF-8 字符/半个单词）。
pub(super) fn spawn_stderr_reader(
    stderr: crate::common::executor::BoxAsyncRead,
    sink: Arc<StderrSink>,
) {
    tokio::spawn(async move {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            sink.append(&line);
        }
        // 先置标志再唤醒：`annotate` 用「先注册 notified、后查标志」的顺序读取，
        // 两者配合才不丢唤醒。
        sink.done.store(true, std::sync::atomic::Ordering::Relaxed);
        sink.settled.notify_waiters();
    });
}

/// 取 `s` 的尾部（至多 `limit` 字节，且从字符边界开始）。
///
/// `&str` 切片必须落在字符边界上 —— 病态输出里可能有 CJK，按字节硬切会 panic。
#[must_use]
pub(super) fn tail_of(s: &str, limit: usize) -> &str {
    if s.len() <= limit {
        return s;
    }
    let mut start = s.len() - limit;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    &s[start..]
}

/// 把 stderr 尾部附在错误上。尾部为空（或只有空白）时原样返回。
///
/// # 为什么是纯函数
///
/// 「何时装饰」是策略，「装饰成什么形状」是格式 —— 后者要能被直测，不靠起进程。
/// 两者的分界线恰好是 `&self`：格式在这里，取尾部值在 [`PiRpcProcess::annotate`]。
#[must_use]
pub(super) fn append_stderr(err: AppError, tail: &str) -> AppError {
    let tail = tail.trim();
    if tail.is_empty() {
        return err;
    }
    AppError::Agent(format!("{err} — pi stderr: {tail}"))
}
