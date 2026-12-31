//! PTY input/output plumbing（writer 监听 + reader 线程）。

use anyhow::Result;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{EventId, Listener};

use crate::common::terminal::events::terminal_input_event;
use crate::terminal::manager::PipelineConfig;

use super::logging::{log_error, log_info};

/// Listen for terminal-input-{id} events and write data to the PTY.
///
/// **不在这里判定「用户开始输入」**：这条通道同时承载我们自动启动 agent 的那行命令
/// （`TerminalViewBase` 创建会话后立即写入），后端无从区分。`has_user_input` 由前端的
/// `report_live_session_activity` 上报（活动 + 行文本，是否命名由后端按 agent_id 裁决）—— 只有前端知道哪次
/// 写入来自用户，终端 I/O 不是标题源。
pub(super) fn spawn_writer_listener(
    id: &str,
    writer: Box<dyn Write + Send>,
    app_handle: &tauri::AppHandle,
    prefix: &str,
) -> EventId {
    let writer_mutex = Arc::new(Mutex::new(writer));
    let writer_clone = writer_mutex.clone();
    let prefix_owned = prefix.to_string();

    app_handle.listen(
        terminal_input_event(id),
        move |event| match serde_json::from_str::<Vec<u8>>(event.payload()) {
            Ok(data) => {
                if let Ok(mut w) = writer_clone.lock() {
                    if let Err(e) = w.write_all(&data) {
                        log_error(&format!("{}-WRITER Write error: {}", prefix_owned, e));
                    }
                }
            }
            Err(e) => {
                log_error(&format!(
                    "{}-WRITER Parse error: {} payload={}",
                    prefix_owned,
                    e,
                    event.payload()
                ));
            }
        },
    )
}

/// Spawn a reader thread that coalesces PTY output through the bounded
/// [`pump::OutputPump`] into the session's [`SessionDrain`]. The frontend
/// pulls binary chunks via the `terminal_drain` command, driven by a global
/// shared poller (`createPollingDrainScheduler`, 100ms tick) — no wake-hint
/// events are emitted (方案 B 去 eval 化).
///
/// 内存治理（任务 08-25-terminal-memory-governance）：旧实现每次 4KB read 直接
/// JSON emit，事件频率等于设备吞吐频率，前端 writeBuffer 无界积压。
///
/// Unix 平台使用 `run_polling`（poll 超时 flush）：交互式 TUI 输出一批后
/// 停顿等待时，积压数据不再滞留到下一次 read/EOF，窗口内必达 —— 消除
/// 阻塞读泵的「静默期不 flush」折衷导致的终端延迟/卡顿。
pub(super) fn spawn_reader_thread(
    id: &str,
    reader: Box<dyn Read + Send>,
    config: &PipelineConfig,
    drains: &crate::common::terminal::drain::SessionDrainMap,
    activity: crate::live_sessions::wiring::pty::OutputActivity,
    recorder: Option<crate::common::terminal::history::Recorder>,
    #[cfg(unix)] master_fd: Option<std::os::fd::RawFd>,
) -> Result<()> {
    let read_id = id.to_string();
    let prefix = config.prefix.to_string();
    let reader = reader;
    let session_drain = drains
        .lock()
        .map_err(|e| anyhow::anyhow!("Lock poisoned: {}", e))?
        .get(id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("Drain queue missing for session {id}"))?;

    thread::Builder::new()
        .name(format!("{}-reader-{}", config.thread_prefix, &id[..8]))
        .spawn(move || {
            log_info(&format!(
                "{}-READER Thread started for {}",
                prefix,
                &read_id[..8]
            ));
            let started = std::time::Instant::now();
            // 同一 flush 语义复用于两个 pump 变体：有界推入 SessionDrain。
            // long-poll 路径经 Notify 唤醒挂起的 terminal_drain_wait；
            // 轮询降级路径 tick 即唤醒（take_drain 保持空闭包）。
            let flush = |data: &[u8]| {
                // 活动打点 + CLI 自报状态扫描（自报优先于静默推断，见 wiring::pty 模块注释）。
                activity.observe(data);
                // 旁路落盘：非阻塞 try_send，队列满直接丢，绝不反压读泵。
                if let Some(rec) = &recorder {
                    rec.record(data);
                }
                session_drain.push(data, || session_drain.notify_one())
            };
            #[cfg(unix)]
            let outcome = match master_fd {
                Some(fd) => crate::terminal::pump::run_polling(
                    fd,
                    reader,
                    &crate::terminal::pump::PumpConfig::default(),
                    flush,
                ),
                None => crate::terminal::pump::run(
                    reader,
                    &crate::terminal::pump::PumpConfig::default(),
                    flush,
                ),
            };
            #[cfg(not(unix))]
            let outcome = crate::terminal::pump::run(
                reader,
                &crate::terminal::pump::PumpConfig::default(),
                flush,
            );
            log_info(&format!(
                "{}-READER finished for {} in {:?}: {} flushes / {} bytes / {} backpressure pauses",
                prefix,
                &read_id[..8],
                started.elapsed(),
                outcome.stats.flushes,
                outcome.stats.bytes,
                outcome.stats.backpressure_pauses,
            ));
            if let Some(e) = outcome.error {
                log_info(&format!("{}-READER Read ended: {}", prefix, e));
            }
            log_info(&format!(
                "{}-READER Thread exiting for {}",
                prefix,
                &read_id[..8]
            ));
        })?;

    Ok(())
}
