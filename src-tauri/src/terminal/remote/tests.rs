//! SSH 远程终端会话单测。

use super::manager::RemoteTerminalManager;
use crate::common::terminal::drain;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn poison<T: Send + 'static>(m: &Arc<Mutex<T>>) {
    let clone = Arc::clone(m);
    let _ = std::thread::spawn(move || {
        let _guard = clone.lock().unwrap();
        panic!("poison-inject");
    })
    .join();
}

/// `wait_drain` 经 RemoteTerminalManager 查表分发：有积压立即返回字节。
#[tokio::test]
async fn wait_drain_returns_buffered_bytes() {
    let manager = RemoteTerminalManager::new();
    drain::insert_drain(&manager.drains, "r1");
    let drain = drain::get_drain(&manager.drains, "r1").expect("registered drain");
    drain.push(b"remote", || drain.notify_one());
    let got = manager
        .wait_drain("r1", Duration::from_millis(50))
        .await
        .expect("registered drain must return Some");
    assert_eq!(got, b"remote");
}

/// 会话不存在：查表落空返回 `None`（调用方转 NotFound，前端停止续挂）。
#[tokio::test]
async fn wait_drain_missing_session_returns_none() {
    let manager = RemoteTerminalManager::new();
    assert_eq!(
        manager.wait_drain("nope", Duration::from_millis(10)).await,
        None
    );
}

/// 会话已关闭：返回 `None`（与 terminal_drain_wait 的 NotFound 语义一致）。
#[tokio::test]
async fn wait_drain_closed_session_returns_none() {
    let manager = RemoteTerminalManager::new();
    drain::insert_drain(&manager.drains, "gone");
    drain::get_drain(&manager.drains, "gone")
        .expect("registered drain")
        .close();
    assert_eq!(
        manager.wait_drain("gone", Duration::from_millis(10)).await,
        None
    );
}

/// 空队列挂起至 push：waiter 先注册，push 后经 notify 唤醒返回字节。
#[tokio::test]
async fn wait_drain_parks_then_push_wakes() {
    let manager = RemoteTerminalManager::new();
    drain::insert_drain(&manager.drains, "r2");
    let drain = drain::get_drain(&manager.drains, "r2").expect("registered drain");
    let waiter = {
        let manager = manager.clone();
        tokio::spawn(async move { manager.wait_drain("r2", Duration::from_secs(5)).await })
    };
    // 让 waiter 先进入挂起态（单线程 runtime 下 yield 即让 spawn 任务跑到 park 点）。
    tokio::task::yield_now().await;
    drain.push(b"wake-me", || drain.notify_one());
    let got = waiter
        .await
        .expect("waiter task panicked")
        .expect("open drain must return Some");
    assert_eq!(got, b"wake-me");
}

/// 中毒容忍：`sessions` poison 后 `close_session` 不 panic（tolerate-and-continue）。
#[test]
fn poisoned_sessions_close_does_not_panic() {
    use crate::common::terminal::types::{TerminalSession, TerminalStatus};
    let manager = RemoteTerminalManager::new();
    manager.sessions.lock().unwrap().insert(
        "r-poison".into(),
        TerminalSession {
            id: "r-poison".into(),
            pid: None,
            status: TerminalStatus::Idle,
            history: Vec::new(),
            agent: None,
        },
    );
    drain::insert_drain(&manager.drains, "r-poison");
    poison(&manager.sessions);
    manager.close_session("r-poison");
    let sessions = manager
        .sessions
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert!(!sessions.contains_key("r-poison"));
    assert_eq!(drain::session_ids(&manager.drains), Vec::<String>::new());
}

/// 中毒容忍：`ssh_handles` poison 后 `resize_session` 不报错（内部容忍，签名不变）。
#[test]
fn poisoned_ssh_handles_resize_tolerated() {
    let manager = RemoteTerminalManager::new();
    poison(&manager.ssh_handles);
    manager
        .resize_session("missing", 80, 24)
        .expect("poisoned resize must be tolerated");
    manager.close_session("missing");
}

/// 中毒容忍：`ssh_handles` poison 后 `close_session` 不 panic。
#[test]
fn poisoned_ssh_handles_close_does_not_panic() {
    let manager = RemoteTerminalManager::new();
    drain::insert_drain(&manager.drains, "r-poison-2");
    poison(&manager.ssh_handles);
    manager.close_session("r-poison-2");
    assert_eq!(drain::session_ids(&manager.drains), Vec::<String>::new());
}

/// D4：`close_all_sessions` 枚举源为 drains——仅 drain 注册（handles 失配）也要被关闭。
#[test]
fn close_all_enumerates_drains_on_mismatch() {
    let manager = RemoteTerminalManager::new();
    drain::insert_drain(&manager.drains, "orphan");
    manager.close_all_sessions();
    assert_eq!(drain::session_ids(&manager.drains), Vec::<String>::new());
}
