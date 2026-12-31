//! PTY handle lifecycle（创建与清理）。

use anyhow::Result;
use portable_pty::{native_pty_system, PtyPair, PtySize};
use tauri::Listener;

use crate::terminal::manager::PtyHandle;

use super::logging::log_info;
use super::process::graceful_kill;

/// Close a PTY handle, killing the child process and cleaning up resources.
/// On Windows with a Job Object, drops the Job first to kill the full process
/// tree, then waits for the direct child and closes the ConPTY master.
pub(crate) fn close_pty_handle(session_id: &str, mut handle: PtyHandle) {
    handle.app_handle.unlisten(handle.input_listener_id);

    #[cfg(windows)]
    {
        if let Some(job) = handle.job_handle.take() {
            // Drop the Job Object FIRST — before closing the ConPTY master.
            //
            // Why order matters:
            //   drop(master) calls ClosePseudoConsole which lets the Windows
            //   console host kill cmd.exe.  Once cmd.exe is dead its children
            //   that have already detached from the console (e.g. a node.exe
            //   dev server using CREATE_NO_WINDOW or a fork) are no longer
            //   reachable via console teardown.  They ARE still in the Job
            //   Object, so dropping the Job kills them reliably — but only if
            //   we do it before ClosePseudoConsole triggers and the tiny window
            //   opens where detached children could theoretically survive.
            log_info(&format!(
                "[PTY] Killing process tree via Job Object for session {}",
                &session_id[..8.min(session_id.len())]
            ));
            drop(job); // ← JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE fires here
                       // Reap the direct child, then close the ConPTY.
            let _ = handle.child.wait();
            drop(handle.master);
            log_info(&format!(
                "[PTY] Session {} closed (Job Object path)",
                &session_id[..8.min(session_id.len())]
            ));
            return;
        }
        // Fallback: Job Object creation failed at spawn time — use the
        // single-process graceful_kill path below.
        log::warn!(
            "[PTY] No Job Object for session {} — falling back to single-process kill",
            &session_id[..8.min(session_id.len())]
        );
    }

    // Unix path and Windows fallback: close ConPTY first, then kill.
    drop(handle.master);
    // Snapshot the process table BEFORE killing: some tools (CLI agents,
    // language servers) call setsid() themselves and escape the process group
    // killed by graceful_kill.  The snapshot must happen while the shell is
    // still alive — once it is reaped, surviving children are reparented to
    // launchd/init and can no longer be found by the ppid chain.
    #[cfg(unix)]
    let orphans = handle
        .child
        .process_id()
        .map(|pid| crate::terminal::process_reaper::collect_session_processes(pid.cast_signed()));
    graceful_kill(&mut *handle.child);
    // Reap anything that was still a descendant of (or shares a session
    // with) the shell.
    #[cfg(unix)]
    if let Some(orphans) = orphans {
        crate::terminal::process_reaper::reap_session_tree(&orphans);
    }
    log_info(&format!(
        "[PTY] Session {} closed",
        &session_id[..8.min(session_id.len())]
    ));
}

/// Open a new PTY pair with the given dimensions.
pub(crate) fn create_pty(cols: u16, rows: u16) -> Result<PtyPair> {
    let pty_system = native_pty_system();
    pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| anyhow::anyhow!("Failed to open PTY: {}", e))
}
