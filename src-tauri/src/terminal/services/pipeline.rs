//! PTY pipeline orchestration（会话创建管线 + watcher 线程）。

use anyhow::Result;
use portable_pty::{Child, PtyPair};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{Emitter, Listener};

use crate::common::terminal::drain::SessionDrainMap;
use crate::common::terminal::events::terminal_closed_event;
use crate::live_sessions::wiring::pty::ForegroundReading;
use crate::terminal::manager::{PipelineConfig, PtyHandle, TerminalClosedPayload};

use super::io::{spawn_reader_thread, spawn_writer_listener};
use super::logging::{log_error, log_info};

/// Spawn the full PTY pipeline: reader, writer, watcher threads and emit
/// the initial session state.
///
/// `live` 是本会话的 live-sessions 接线；登记在 `spawn_watcher_thread` **之前**
/// （顺序不变量见 `live_sessions::wiring::pty` 模块注释）。
#[allow(clippy::too_many_arguments)] // pipeline spawn: 9 deps are a stable unit, grouping adds ceremony
pub(crate) fn spawn_pty_pipeline(
    id: &str,
    pair: PtyPair,
    child: Box<dyn Child + Send + Sync>,
    config: &PipelineConfig,
    sessions: &Arc<Mutex<HashMap<String, crate::common::terminal::types::TerminalSession>>>,
    pty_handles: &Arc<Mutex<HashMap<String, PtyHandle>>>,
    drains: &SessionDrainMap,
    // 会话创建前算好的历史计划（已在 `run_blocking` 里完成所有阻塞 fs）。
    // `None` = 不落盘不回放。
    history: Option<crate::common::terminal::history::HistoryPlan>,
    live: Option<crate::live_sessions::wiring::pty::LiveTerminal<'_>>,
    app_handle: &tauri::AppHandle,
) -> Result<crate::common::terminal::types::TerminalSession> {
    let pid = child.process_id();
    log_info(&format!("{} Shell spawned, PID: {:?}", config.prefix, pid));

    // Windows: create a Job Object and assign the child process to it so that
    // the entire process tree is killed when we close the job handle.
    // Assignment must happen immediately after spawn — before the child has a
    // chance to fork grandchildren — to guarantee full tree coverage.
    #[cfg(windows)]
    let job_handle = {
        match child.as_raw_handle() {
            Some(raw) => match crate::common::utils::job_object::create_job_for_process(raw) {
                Ok(jh) => {
                    log_info(&format!(
                        "{} Job Object created for PID {:?}",
                        config.prefix, pid
                    ));
                    Some(jh)
                }
                Err(e) => {
                    // Non-fatal: fall back to single-process TerminateProcess.
                    log::warn!(
                        "{} Failed to create Job Object for PID {:?}: {} — \
                         child process tree may not be fully terminated on stop",
                        config.prefix,
                        pid,
                        e
                    );
                    None
                }
            },
            None => {
                log::warn!(
                    "{} Could not obtain raw handle for PID {:?} — \
                      skipping Job Object creation",
                    config.prefix,
                    pid
                );
                None
            }
        }
    };

    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| anyhow::anyhow!("Failed to clone reader: {}", e))?;

    let writer = pair
        .master
        .take_writer()
        .map_err(|e| anyhow::anyhow!("Failed to take writer: {}", e))?;

    let session = crate::common::terminal::types::TerminalSession {
        id: id.to_string(),
        pid,
        status: crate::common::terminal::types::TerminalStatus::Idle,
        history: Vec::new(),
        agent: None,
    };

    sessions
        .lock()
        .map_err(|e| anyhow::anyhow!("Lock poisoned: {}", e))?
        .insert(id.to_string(), session.clone());

    let drain = Arc::new(crate::common::terminal::drain::SessionDrain::default());
    drains
        .lock()
        .map_err(|e| anyhow::anyhow!("Lock poisoned: {}", e))?
        .insert(id.to_string(), Arc::clone(&drain));

    // 历史决策全部由 router 算好，接线用单一接缝，与 SSH 端完全同形。
    // 顺序由队列保证，且必须在 reader 启动之前。无阻塞 fs（红线 3）。
    let recorder = history.as_ref().and_then(|plan| plan.attach(&drain, id));

    let input_listener_id = spawn_writer_listener(id, writer, app_handle, config.prefix);

    // Unix：在 master 被 move 进 PtyHandle 之前取出 fd，交给 poll 泵
    // （及时 flush，消除交互 TUI「静默期不 flush」导致的输出延迟）。
    #[cfg(unix)]
    let master_fd = pair.master.as_raw_fd();

    // 前台进程组探测需要 shell 自己的 pid（`child` 即将 move 进 `PtyHandle`）。
    // 拿不到 ⇒ `None` ⇒ 该会话退回静默窗口（PRD R3）。
    let shell_pid = child.process_id();

    // 纯 shell 判据（PRD R3）：agent 终端有 hook / CLI 自报，**终端形态不参与判定**。
    // 判据来自登记事实（`agent_id`），不另造一份副本。两个消费者共用这一个值 ——
    // 前台探测（watcher）与字节推断（探针）：它们都只在纯 shell 上携带信息。
    let plain_shell = live.is_some_and(|live| live.is_plain_shell());

    // 前台探测的**目标**：由平台层构造（Unix = master fd + shell pid；其余平台恒 `None`）。
    //
    // 必须在这里构造：`pair.master` 马上被 move 进 `PtyHandle`。本文件从此**不认识** fd
    // 这个类型 —— 红线 10 的判据是「通用文件里不出现平台专属类型 / `#[cfg]`」，而
    // 「本平台有没有这个概念」由 `ProbeTarget` 的两种实现回答。
    let foreground_target = plain_shell
        .then(|| crate::platform::foreground::ProbeTarget::new(&*pair.master, shell_pid))
        .flatten();

    pty_handles
        .lock()
        .map_err(|e| anyhow::anyhow!("Lock poisoned: {}", e))?
        .insert(
            id.to_string(),
            PtyHandle {
                master: pair.master,
                child,
                #[cfg(windows)]
                job_handle,
                input_listener_id,
                app_handle: app_handle.clone(),
            },
        );

    // live-sessions 登记：会话已在两张表里就绪、进程已存活，而退出信号的唯一生产者
    // （watcher 线程）尚未启动 —— 这是唯一不会「先 exit 后 register」的时机。
    if let Some(live) = live {
        live.register(app_handle, id);
    }

    // 活动探针：reader 线程 stamp，watcher 线程 poll（输出流动 = 在跑 / 静默 = 撤诉）。
    let activity = crate::live_sessions::wiring::pty::OutputActivity::new(
        live.and_then(|l| l.status_channel()),
        plain_shell,
    );

    spawn_watcher_thread(
        id,
        config,
        pty_handles,
        sessions,
        drains,
        // 登记已在上方完成（早于本线程启动），线程只需要注册表句柄发退出信号。
        live.map(|live| live.shared_registry()),
        activity.clone(),
        app_handle,
        foreground_target,
    )?;
    #[cfg(unix)]
    spawn_reader_thread(id, reader, config, drains, activity, recorder, master_fd)?;
    #[cfg(not(unix))]
    spawn_reader_thread(id, reader, config, drains, activity, recorder)?;

    log_info(&format!("{} Session {} ready", config.prefix, &id[..8]));
    Ok(session)
}

/// Spawn a watcher thread that polls the child process exit status every 100ms.
/// When the child exits, clean up the PTY handle, remove the session, and emit
/// a `terminal-closed-{id}` event.
// watcher 的入参是「会话的三张表 + live 接线 + 事件句柄」：都是 pipeline 已经持有的
// 借用/克隆，收进结构体只会把同一批字段再抄一遍（与 `spawn_pty_pipeline` 同口径）。
#[allow(clippy::too_many_arguments)]
fn spawn_watcher_thread(
    id: &str,
    config: &PipelineConfig,
    pty_handles: &Arc<Mutex<HashMap<String, PtyHandle>>>,
    sessions: &Arc<Mutex<HashMap<String, crate::common::terminal::types::TerminalSession>>>,
    drains: &SessionDrainMap,
    live_sessions: Option<Arc<crate::live_sessions::Registry>>,
    activity: crate::live_sessions::wiring::pty::OutputActivity,
    app_handle: &tauri::AppHandle,
    // 前台探测的目标（平台层的类型：Unix = fd+pid，其余平台构造不出）。
    // 只纯 shell 才有它（PRD R3）：agent 终端的终端形态零参与，连构造都不发生。
    // `None` = 不参与探测（不是纯 shell / 本平台没有这个概念 / 拿不到 fd 或 pid）。
    foreground_target: Option<crate::platform::foreground::ProbeTarget>,
) -> Result<()> {
    let watch_id = id.to_string();
    let watch_pty_handles = pty_handles.clone();
    let watch_sessions = sessions.clone();
    let watch_drains = drains.clone();
    let watch_handle = app_handle.clone();
    let prefix = config.prefix.to_string();

    thread::Builder::new()
        .name(format!("{}-watcher-{}", config.thread_prefix, &id[..8]))
        .spawn(move || {
            log_info(&format!(
                "{}-WATCHER Thread started for {}",
                prefix,
                &watch_id[..8]
            ));
            // 上一帧的前台探测答案 —— 它同时承担「去重」与「日志」两个职责：
            // 电平只在答案变化时写注册表，也只在答案变化时打一行。
            //
            // `enabled` 是**每拍**算的（不是构造期快照）：身份可在运行期升级 —— 纯 shell
            // 里手敲 `claude` 之后这条行就是 agent 会话，终端形态不再参与判定。静态的那一半
            // 是 `foreground_target.is_some()`：目标只在纯 shell 上构造（非纯 shell 恒 `None`）。
            let plain_shell_session = foreground_target.is_some();
            let mut foreground = crate::live_sessions::wiring::pty::ForegroundEdge::new();

            loop {
                // Returns Some(exit_code) when the child has exited, None when still running.
                let exit_code: Option<i32> = {
                    match watch_pty_handles.lock() {
                        Ok(mut handles) => {
                            if let Some(handle) = handles.get_mut(&watch_id) {
                                #[allow(clippy::cast_possible_wrap)]
                                match handle.child.try_wait() {
                                    Ok(Some(status)) => Some(status.exit_code() as i32),
                                    Ok(None) => None,
                                    Err(_) => Some(1), // treat poll error as failure
                                }
                            } else {
                                log_info(&format!(
                                    "{}-WATCHER Handle gone, exiting for {}",
                                    prefix,
                                    &watch_id[..8]
                                ));
                                return;
                            }
                        }
                        Err(_) => return,
                    }
                };

                if let Some(code) = exit_code {
                    log_info(&format!(
                        "{}-WATCHER Child exited for {} with code {}, cleaning up",
                        prefix,
                        &watch_id[..8],
                        code
                    ));
                    if let Ok(mut handles) = watch_pty_handles.lock() {
                        // `mut handle` is required on Windows for `job_handle.take()`
                        #[allow(unused_mut)]
                        if let Some(mut handle) = handles.remove(&watch_id) {
                            handle.app_handle.unlisten(handle.input_listener_id);
                            // On Windows: drop the Job Object before the
                            // ConPTY master so that any surviving grandchild
                            // processes (e.g. detached node workers) are
                            // terminated by JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                            // before ClosePseudoConsole runs.
                            #[cfg(windows)]
                            {
                                handle.job_handle.take();
                            } // drop job first
                            drop(handle.master);
                            drop(handle.child);
                        }
                    }
                    if let Ok(mut sessions) = watch_sessions.lock() {
                        sessions.remove(&watch_id);
                    }
                    if let Ok(mut drains) = watch_drains.lock() {
                        // 先 close 再移除（孤儿泵黑洞语义，见 take_session_handle）。
                        if let Some(d) = drains.remove(&watch_id) {
                            d.close();
                        }
                    }
                    let close_event = terminal_closed_event(&watch_id);
                    if let Err(e) =
                        watch_handle.emit(&close_event, TerminalClosedPayload { exit_code: code })
                    {
                        log_error(&format!(
                            "{}-WATCHER Failed to emit close event: {}",
                            prefix, e
                        ));
                    }
                    // live-sessions：退出码 → 终止态（0/无 → Stopped，非 0 → Failed），
                    // 随后注销条目。信号是唯一写入口，这里不直接改状态。
                    if let Some(registry) = live_sessions.as_deref() {
                        crate::live_sessions::wiring::pty::exit_and_notify(
                            registry,
                            &watch_handle,
                            &watch_id,
                            Some(code),
                        );
                    }
                    return;
                }

                // live-sessions：输出活动 → 运行 / 就绪。信号是唯一写入口，这里不直接改状态；
                // 状态没变时 `poll` 不 bump（100ms tick 不会变成 IPC 风暴）。
                if let Some(registry) = live_sessions.as_deref() {
                    activity.poll(registry, Some(&watch_handle), &watch_id);
                }

                // 纯 shell 的**事实来源**：问 OS「前台进程组是 shell 自己吗」。
                //
                // 排在 `activity.poll` 之后是有意的：两者写的是不同 rank 的观察
                // （前台 = `Cli`(3)，窗口 = `Activity`(1)），所以顺序不影响仲裁结果；
                // 但让事实后写，日志里"最终结论"紧跟其成因。
                //
                // 它是**电平**（「现在前台是谁」），而 `apply` 接的是**边沿** ——
                // 所以必须经 `ForegroundEdge`：只在答案变化时发信号。每拍重发会让
                // `turn_after` 每 100ms 翻一轮，把 hook 的 `Ready` 每 100ms 抹掉一次。
                //
                // 问不到（`None`，含非 Unix 平台）⇒ `foreground_signal` 返回 `None`
                // ⇒ 什么都不做，退回静默窗口 —— 行为等于接入本判据之前。
                if let Some(registry) = live_sessions.as_deref() {
                    let reading = foreground.tick(
                        plain_shell_session && !registry.session_has_agent(&watch_id),
                        || foreground_target.and_then(|target| target.shell_is_in_foreground()),
                    );
                    // 只在**答案变化**时记一行（100ms tick 逐帧打会刷屏），
                    // 满足 PRD R6：用户报告"状态不对"时能立刻看出判据有没有生效。
                    if let (ForegroundReading::Changed(probe), Some(target)) =
                        (reading, foreground_target)
                    {
                        let pid = target.shell_pid();
                        match probe {
                            Some(true) => log_info(&format!(
                                "{}-WATCHER foreground=shell (pid {pid}) for {} ⇒ idle",
                                prefix,
                                &watch_id[..8]
                            )),
                            Some(false) => log_info(&format!(
                                "{}-WATCHER foreground=other (shell pid {pid}) for {} ⇒ running",
                                prefix,
                                &watch_id[..8]
                            )),
                            None => log_info(&format!(
                                "{}-WATCHER foreground probe unavailable for {} ⇒ silence window",
                                prefix,
                                &watch_id[..8]
                            )),
                        }
                        if let Some(signal) =
                            crate::live_sessions::wiring::pty::foreground_signal(probe)
                        {
                            registry.apply(&watch_id, signal);
                        }
                    }
                }

                thread::sleep(Duration::from_millis(100));
            }
        })?;

    Ok(())
}
