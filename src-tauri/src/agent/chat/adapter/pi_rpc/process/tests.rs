use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, Mutex};

use crate::common::error::AppError;

use super::io::{append_stderr, launch_args, spawn_reader, tail_of, StderrSink, STDERR_TAIL_LIMIT};
use super::{KillProbe, PiRpcProcess};

/// 读循环测试夹具：`(客户端写端, 事件接收端, pending 表)`。
type Harness = (
    tokio::io::DuplexStream,
    mpsc::Receiver<Value>,
    Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
);

fn ended_flag() -> Arc<std::sync::atomic::AtomicBool> {
    Arc::new(std::sync::atomic::AtomicBool::new(false))
}

/// 等一个进程级标志置位（有界，不靠 sleep 赌读循环已经跑过）。
async fn wait_for(flag: &std::sync::atomic::AtomicBool) {
    assert!(
        crate::common::testing::wait_until_async(
            || flag.load(std::sync::atomic::Ordering::Relaxed),
            Duration::from_secs(2),
        )
        .await,
        "process flag was not set in time"
    );
}

/// **顺序护栏**：适配器参数必须排在用户参数之后。
///
/// pi 对重复选项是后写者胜。用户在启动参数里写了 `--mode json` 时，
/// 若 `--mode rpc` 排在它前面就会被覆盖 —— 通道切成 json，整个 rpc 协议
/// 失效且没有任何报错（表现为「Pi 连上了但永远没有回复」）。
///
/// 变异验证：把 `spawn` 里的顺序换回来 → 本用例红。
#[test]
fn adapter_flags_come_after_user_args() {
    let extra = ["--provider", "x", "--mode", "json"];
    let args = launch_args(&extra);

    let mode_positions: Vec<usize> = args
        .iter()
        .enumerate()
        .filter(|(_, a)| **a == "--mode")
        .map(|(i, _)| i)
        .collect();
    assert_eq!(mode_positions.len(), 2, "user + adapter each provide one");
    // 最后一个 --mode 必须是 rpc
    let last = *mode_positions.last().unwrap();
    assert_eq!(
        args[last + 1],
        "rpc",
        "adapter --mode must be the last one so it wins"
    );
}

/// 用户参数原样出现在前面，不被丢弃也不被改写。
#[test]
fn user_args_are_preserved_verbatim() {
    let args = launch_args(&["--provider", "foo", "--session", "abc"]);
    assert_eq!(
        &args[..4],
        &["--provider", "foo", "--session", "abc"],
        "user args must survive"
    );
}

/// 空用户参数 → 只有适配器契约。
#[test]
fn empty_user_args_yield_only_adapter_flags() {
    assert_eq!(launch_args(&[]), vec!["--mode", "rpc", "--no-themes"]);
}

/// 用 duplex 管道驱动读循环，不起真进程。
fn make_harness() -> Harness {
    let (client, server) = tokio::io::duplex(64 * 1024);
    let pending = Arc::new(Mutex::new(HashMap::new()));
    let (tx, rx) = mpsc::channel(64);
    spawn_reader(Box::pin(server), Arc::clone(&pending), ended_flag(), tx);
    (client, rx, pending)
}

#[tokio::test]
async fn response_is_routed_to_pending_and_not_broadcast() {
    let (mut pi_side, mut events, pending) = make_harness();
    let (resp_tx, resp_rx) = oneshot::channel();
    pending.lock().await.insert("abc".into(), resp_tx);

    {
        use tokio::io::AsyncWriteExt;
        pi_side
            .write_all(
                br#"{"type":"response","id":"abc","success":true,"data":{"ok":1}}
"#,
            )
            .await
            .unwrap();
    }

    let got = resp_rx.await.expect("response must be routed by id");
    assert_eq!(got["data"]["ok"], 1);
    assert!(
        events.try_recv().is_err(),
        "响应不得广播到事件流（否则前端会把回包渲染成对话事件）"
    );
}

#[tokio::test]
async fn messages_without_id_are_broadcast_as_events() {
    let (mut pi_side, mut events, _pending) = make_harness();
    {
        use tokio::io::AsyncWriteExt;
        pi_side
            .write_all(
                br#"{"type":"agent_start"}
"#,
            )
            .await
            .unwrap();
    }
    let ev = events.recv().await.expect("event");
    assert_eq!(ev["type"], "agent_start");
}

/// 非 JSON 行不能让读循环崩 —— 后续合法行还要能读到。
#[tokio::test]
async fn non_json_line_is_skipped_and_does_not_kill_the_loop() {
    let (mut pi_side, mut events, _pending) = make_harness();
    {
        use tokio::io::AsyncWriteExt;
        pi_side
            .write_all(b"Context: something human readable\n")
            .await
            .unwrap();
        pi_side
            .write_all(
                br#"{"type":"agent_start"}
"#,
            )
            .await
            .unwrap();
    }
    let ev = events.recv().await.expect("still alive");
    assert_eq!(ev["type"], "agent_start");
}

/// 迟到的响应不得二次 settle：表项已被超时移除，读循环只能丢弃。
#[tokio::test]
async fn late_response_after_removal_is_dropped() {
    let (mut pi_side, _events, pending) = make_harness();
    // 模拟「超时后已移除」
    let (tx, _rx) = oneshot::channel::<Value>();
    drop(_rx); // 接收端已走
    pending.lock().await.insert("late".into(), tx);

    {
        use tokio::io::AsyncWriteExt;
        pi_side
            .write_all(
                br#"{"type":"response","id":"late","success":true}
"#,
            )
            .await
            .unwrap();
    }
    // 读到后应当移除表项且不 panic（单线程 runtime 下 yield 即让读循环处理完）
    tokio::task::yield_now().await;
    assert!(
        pending.lock().await.is_empty(),
        "迟到响应处理后应从 pending 移除"
    );
}

/// **失败要快**：进程结束（stdout 关闭）后，**在途**请求不能退化成 5s 超时。
///
/// 实测 `pi --session <不存在>` → 立即 exit 1（stderr 里写原因），stdout 一条
/// 响应都没有。旧实现在读循环结束时只 `log::debug!`，于是握手那条请求只能
/// 等满 `AUX_TIMEOUT`，报 `timed out after 5s` —— 慢 5 秒且原因完全错误（AC3）。
///
/// 构造上故意**先确认请求已注册**（读到它写出的命令行）再让进程退出：
/// 这样只有 `pending.clear()` 能 settle 它，`ended` 检查帮不上忙。
///
/// 变异验证：删掉读循环末尾的 `pending.clear()` → 本用例卡到 5s 超时变红。
#[tokio::test]
async fn in_flight_request_fails_fast_when_the_process_ends() {
    use tokio::io::AsyncReadExt;

    let (pi_out, session_in) = tokio::io::duplex(64 * 1024);
    let (mut cmd_out, our_in) = tokio::io::duplex(64 * 1024);
    let proc = Arc::new(PiRpcProcess::from_split(session_in, our_in));

    let started = std::time::Instant::now();
    let req = {
        let proc = Arc::clone(&proc);
        tokio::spawn(async move {
            proc.request(json!({"type": "get_available_models"}), None)
                .await
        })
    };

    // 读到写出的命令 = 请求已进 pending（注册发生在写之前）。
    let mut buf = [0u8; 64];
    let n = cmd_out.read(&mut buf).await.unwrap();
    assert!(n > 0, "请求必须真的发出去了");

    // 现在 pi 退出（stdout EOF）—— 在途请求必须立即失败。
    drop(pi_out);
    let err = req
        .await
        .expect("request task must not panic")
        .expect_err("process is gone");

    assert!(
        started.elapsed() < Duration::from_secs(1),
        "不得等满 AUX_TIMEOUT（{:?}）",
        started.elapsed()
    );
    assert!(
        err.to_string().contains("process ended before responding"),
        "文案得能看出是进程没了: {err}"
    );
}

/// 进程**已经死掉之后**才发出的请求也必须立即失败。
///
/// 场景：pi 在 `--session <不存在>` 上瞬间 exit，握手第一条请求可能落在
/// 「读循环已 `clear()` 完」之后 —— 那条 sender 永远不会被人 drop，只能等
/// 满 5s。`ended` 标志就是为这个窗口存在的。
///
/// 变异验证：删掉 `request` 里的 `ended` 检查 → 本用例卡到 5s 超时变红。
#[tokio::test]
async fn request_after_the_process_ended_fails_fast() {
    let (pi_out, session_in) = tokio::io::duplex(64 * 1024);
    let (_cmd_out, our_in) = tokio::io::duplex(64 * 1024);
    let proc = PiRpcProcess::from_split(session_in, our_in);
    drop(pi_out);
    // 确定性地等到读循环真的置了 `ended`：这里若用「sleep 一点」，慢机上读循环可能
    // 还没跑到 `clear()`，于是请求走的是 `clear()` 分支 —— 删掉 `ended` 检查本用例
    // 仍然绿（假护栏）。
    wait_for(&proc.ended).await;

    let started = std::time::Instant::now();
    let err = proc
        .request(json!({"type": "get_state"}), None)
        .await
        .expect_err("process is gone");

    assert!(
        started.elapsed() < Duration::from_secs(1),
        "不得等满 AUX_TIMEOUT（{:?}）",
        started.elapsed()
    );
    assert!(
        err.to_string().contains("process ended before responding"),
        "{err}"
    );
}

/// `append_stderr`：空 / 全空白的尾部原样返回（不凭空造一个 ` — pi stderr:`）。
#[test]
fn append_stderr_without_tail_returns_the_error_untouched() {
    for tail in ["", "   ", "\n\n"] {
        let err = append_stderr(AppError::Agent("boom".into()), tail);
        assert_eq!(err.to_string(), "Agent error: boom");
    }
}

/// 有尾部时附在后面（前端 `⚠ 恢复会话失败: …` 会原样显示出来）。
#[test]
fn append_stderr_carries_the_tail() {
    let err = append_stderr(
        AppError::Agent("pi rpc: process ended before responding".into()),
        "No session found matching 'abc'\n",
    );
    let msg = err.to_string();
    assert!(msg.contains("No session found matching 'abc'"), "{msg}");
    assert!(msg.contains("process ended before responding"), "{msg}");
}

/// `tail_of`：短串不动，长串取尾部，且起点落在字符边界上（CJK 不能 panic）。
#[test]
fn tail_of_keeps_the_last_bytes_on_a_char_boundary() {
    assert_eq!(tail_of("abc", 8), "abc");
    assert_eq!(tail_of("abcdef", 3), "def");
    // 每个汉字 3 字节；limit=4 落在一个字符中间，必须向后续边界对齐。
    let chinese = "恢复失败";
    let tail = tail_of(chinese, 4);
    assert!(chinese.ends_with(tail));
    assert!(tail.len() <= 4);
}

/// stderr 尾部是**有界**的：病态输出不能把内存涨下去。
#[test]
fn stderr_tail_is_bounded() {
    let sink = StderrSink::default();
    for i in 0..500 {
        sink.append(&format!("line {i} {}", "x".repeat(40)));
    }
    let buf = sink
        .tail
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert!(
        buf.len() <= STDERR_TAIL_LIMIT,
        "尾部必须 ≤ {STDERR_TAIL_LIMIT} 字节，实际 {}",
        buf.len()
    );
    assert!(buf.contains("line 499"), "必须保留最新输出: {buf}");
}

/// `annotate` 读的是**这个进程自己的** stderr（夹具注入路径与生产一致）。
#[tokio::test]
async fn annotate_appends_the_captured_stderr() {
    let (pi_out, session_in) = tokio::io::duplex(64 * 1024);
    let (_we_write, our_in) = tokio::io::duplex(64 * 1024);
    let (mut err_out, err_in) = tokio::io::duplex(4 * 1024);
    let proc = PiRpcProcess::from_split_with_stderr(session_in, our_in, Some(err_in));
    drop(pi_out);

    {
        use tokio::io::AsyncWriteExt;
        err_out
            .write_all(b"No session found matching 'abc'\n")
            .await
            .unwrap();
    }
    // 关掉写端 = stderr EOF：确定性地等读循环把尾部写完（不 sleep）。
    drop(err_out);
    wait_for(&proc.stderr.done).await;

    let err = proc.annotate(AppError::Agent("boom".into())).await;
    assert!(err.to_string().contains("No session found matching 'abc'"));
}

/// **公平性护栏**：stderr 的 EOF 比 stdout 晚到时，`annotate` 必须**等一下**。
///
/// 真实场景：`pi --session <不存在>` 立即 exit 1。stdout 与 stderr **同时** EOF，
/// 但两个读循环是独立 task，谁先被调度不确定。若 stdout 先 EOF（`ended = true`）
/// 的瞬间就取尾部，尾部还是空的 —— 错误信息**随机**丢掉真实原因，
/// 而保留 stderr 的全部目的就是让原因可见（AC3）。
///
/// 构造上保证「等」真的被测到（而不是碰巧尾部已写好）：`annotate` 先起成 task 并让出
/// 一次调度（此时它必然停在等待上），**之后**才喂 stderr。
///
/// 变异验证：把 `annotate` 里的有界等待删掉 → `annotate` 在喂 stderr 之前就返回空尾部，
/// 本用例红。
#[tokio::test]
async fn annotate_waits_for_stderr_to_settle_after_the_process_ends() {
    let (pi_out, session_in) = tokio::io::duplex(64 * 1024);
    let (_we_write, our_in) = tokio::io::duplex(64 * 1024);
    let (mut err_out, err_in) = tokio::io::duplex(4 * 1024);
    let proc = Arc::new(PiRpcProcess::from_split_with_stderr(
        session_in,
        our_in,
        Some(err_in),
    ));

    // stdout 先 EOF（进程「已结束」），并确定性等到 `ended` 置位 —— `annotate` 只有
    // 在 `ended` 为真时才会等 stderr 排空。
    drop(pi_out);
    wait_for(&proc.ended).await;

    let annotating = {
        let proc = Arc::clone(&proc);
        tokio::spawn(async move { proc.annotate(AppError::Agent("boom".into())).await })
    };
    // 让出一次调度：`annotate` 跑到等待点（stderr 还没人写）。
    tokio::task::yield_now().await;

    {
        use tokio::io::AsyncWriteExt;
        err_out
            .write_all(b"No session found matching 'late'\n")
            .await
            .unwrap();
    }
    drop(err_out);

    let err = annotating.await.expect("annotate task must not panic");
    assert!(
        err.to_string().contains("No session found matching 'late'"),
        "必须等 stderr 收尾后再取尾部: {err}"
    );
}

/// **所有权契约**：句柄 drop 时子进程必须终止。
///
/// 缺陷背景（2026-10-30）：`agent_chat_resume` 对不存在的会话 spawn 出的 pi 进程，
/// 在握手失败后无人回收 —— `start_with` 按值拿走 `proc` 后 `?` 早退，`proc` 被 drop
/// 而当时没有 `Drop` 实现 ⇒ 每次失败漏一个活着的 pi 进程（应用退出才由收敛表兜底）。
///
/// 变异验证：删掉 `impl Drop for PiRpcProcess` → 本用例红（计数 0）。
#[tokio::test]
async fn dropping_the_handle_kills_the_child_process() {
    let probe = KillProbe::new();
    let (_pi_out, session_in) = tokio::io::duplex(1024);
    let (_cmd_out, our_in) = tokio::io::duplex(1024);
    let proc = PiRpcProcess::from_split_with_hooks(session_in, our_in, None, probe.kill_fn());

    drop(proc);

    assert_eq!(probe.count(), 1, "drop 必须回收子进程");
}

/// **不得提前杀**：句柄还在手上时不能终止进程（否则「开关一次 tab 就杀掉活会话」）。
///
/// 与上一条配对才构成完整契约 —— 只有「drop 就杀」的话，把 Drop 写成无条件 kill
/// 也能让那条用例绿，但正常会话会被误杀。
#[tokio::test]
async fn a_held_handle_does_not_kill_the_child_process() {
    let probe = KillProbe::new();
    let (_pi_out, session_in) = tokio::io::duplex(1024);
    let (_cmd_out, our_in) = tokio::io::duplex(1024);
    let proc = PiRpcProcess::from_split_with_hooks(session_in, our_in, None, probe.kill_fn());

    assert_eq!(probe.count(), 0, "持有句柄期间不得终止");

    drop(proc);
}

/// 幂等：显式 `dispose()` 之后 drop 不得再杀一次。
///
/// 真实路径：`PiSession::cancel()` 会先 `dispose()`，随后会话被 drop。
/// 重复调用 kill 句柄是「已杀」的信号，不该被当作二次动作。
#[tokio::test]
async fn dispose_then_drop_kills_exactly_once() {
    let probe = KillProbe::new();
    let (_pi_out, session_in) = tokio::io::duplex(1024);
    let (_cmd_out, our_in) = tokio::io::duplex(1024);
    let proc = PiRpcProcess::from_split_with_hooks(session_in, our_in, None, probe.kill_fn());

    proc.dispose();
    drop(proc);

    assert_eq!(probe.count(), 1, "kill 句柄必须只被调用一次");
}
