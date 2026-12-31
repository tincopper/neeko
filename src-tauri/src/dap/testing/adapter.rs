use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

use super::super::protocol::encode_message;

/// 假 DAP 适配器：监听一个临时端口，按 DAP 帧协议应答，并记录收到的请求。
///
/// 用法：`let adapter = FakeAdapter::start().await;` → 把 `adapter.addr()` 交给
/// `DapSession::connect`（或注入到编排链路）→ 用 `seen_commands()` /
/// `breakpoint_requests()` 断言链路行为。
pub struct FakeAdapter {
    addr: String,
    outbox: mpsc::UnboundedSender<Value>,
    seen: Arc<Mutex<Vec<String>>>,
    breakpoint_args: Arc<Mutex<Vec<Value>>>,
    frames: Arc<Mutex<Vec<Value>>>,
}

impl FakeAdapter {
    /// Bind an ephemeral port and start serving one connection.
    pub async fn start() -> Self {
        Self::start_with(true).await
    }

    /// `verify_breakpoints = false` 时 `setBreakpoints` 一律回 `verified:false`
    /// （模拟适配器未解析断点 ⇒ 必须有 Console 诊断）。
    pub async fn start_with(verify_breakpoints: bool) -> Self {
        Self::start_configured(verify_breakpoints, false, false).await
    }

    /// 在 `configurationDone` 响应前派发 `stopped`（模拟断点事件早于
    /// 握手收尾）。用于验证 stopped 不会被后续 Running 状态覆盖。
    pub async fn start_stopped_on_configuration_done() -> Self {
        Self::start_configured(true, false, true).await
    }

    /// 在 `configurationDone` 响应前派发 `exited` + `terminated`（模拟快速跑完的
    /// 测试进程：事件到达早于握手收尾）。用于验证终态不可被后续状态写回覆盖。
    pub async fn start_terminated_on_configuration_done() -> Self {
        Self::start_configured(true, true, false).await
    }

    async fn start_configured(
        verify_breakpoints: bool,
        terminate_on_configuration_done: bool,
        stop_on_configuration_done: bool,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind fake adapter");
        let addr = listener
            .local_addr()
            .expect("fake adapter addr")
            .to_string();

        let (outbox, mut out_rx) = mpsc::unbounded_channel::<Value>();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let breakpoint_args = Arc::new(Mutex::new(Vec::new()));
        let frames = Arc::new(Mutex::new(vec![json!({
            "id": 1,
            "name": "main",
            "line": 1,
            "column": 1,
            "source": { "path": "/proj/src/main.go" },
        })]));

        let seen_r = Arc::clone(&seen);
        let bp_r = Arc::clone(&breakpoint_args);
        let frames_r = Arc::clone(&frames);
        let server_outbox = outbox.clone();
        tokio::spawn(async move {
            let Ok((sock, _)) = listener.accept().await else {
                return;
            };
            let (mut reader, mut writer) = sock.into_split();
            let writer_task = tokio::spawn(async move {
                while let Some(msg) = out_rx.recv().await {
                    if writer.write_all(&encode_message(&msg)).await.is_err() {
                        break;
                    }
                    let _ = writer.flush().await;
                }
            });

            let mut buf: Vec<u8> = Vec::new();
            let mut seq: i64 = 1_000;
            loop {
                let Some(msg) = read_message(&mut reader, &mut buf).await else {
                    break;
                };
                if msg.get("type").and_then(Value::as_str) != Some("request") {
                    continue;
                }
                let command = msg
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let request_seq = msg.get("seq").and_then(Value::as_i64).unwrap_or(-1);
                let args = msg.get("arguments").cloned().unwrap_or(json!({}));
                seen_r
                    .lock()
                    .expect("infallible: fake adapter seen")
                    .push(command.clone());

                seq += 1;
                let mut out = vec![json!({
                    "seq": seq,
                    "type": "response",
                    "request_seq": request_seq,
                    "success": true,
                    "command": command,
                })];
                let body = match command.as_str() {
                    "setBreakpoints" => {
                        bp_r.lock()
                            .expect("infallible: fake adapter bp args")
                            .push(args.clone());
                        let lines = args
                            .pointer("/breakpoints")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        Some(json!({
                            "breakpoints": lines
                                .iter()
                                .map(|b| json!({
                                    "verified": verify_breakpoints,
                                    "line": b.get("line").cloned().unwrap_or(Value::Null),
                                }))
                                .collect::<Vec<_>>(),
                        }))
                    }
                    "stackTrace" => {
                        let frames = frames_r
                            .lock()
                            .expect("infallible: fake adapter frames")
                            .clone();
                        Some(json!({ "stackFrames": frames }))
                    }
                    "source" => Some(json!({ "content": "fn main() {}\n" })),
                    "evaluate" => Some(json!({ "result": "42", "variablesReference": 0 })),
                    _ => None,
                };
                if let Some(body) = body {
                    out[0]["body"] = body;
                }
                // 真适配器在 launch 响应后派发 `initialized`（会话据此判定握手就绪）。
                if command == "launch" || command == "attach" {
                    seq += 1;
                    out.push(json!({
                        "seq": seq,
                        "type": "event",
                        "event": "initialized",
                        "body": {},
                    }));
                }
                // 事件先于 configurationDone 响应到达：握手收尾还没更新最终状态。
                if command == "configurationDone"
                    && (terminate_on_configuration_done || stop_on_configuration_done)
                {
                    let events = if stop_on_configuration_done {
                        vec![("stopped", json!({ "reason": "breakpoint", "threadId": 1 }))]
                    } else {
                        vec![
                            ("exited", json!({ "exitCode": 0 })),
                            ("terminated", json!({})),
                        ]
                    };
                    for (event, body) in events {
                        let _ = server_outbox.send(json!({
                            "seq": 9_001,
                            "type": "event",
                            "event": event,
                            "body": body,
                        }));
                    }
                    // @wall-clock-ok 假适配器按事件流节奏投递（被测的是 DAP 会话处理）
                    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
                }
                for msg in out {
                    if server_outbox.send(msg).is_err() {
                        break;
                    }
                }
            }
            writer_task.abort();
        });

        Self {
            addr,
            outbox,
            seen,
            breakpoint_args,
            frames,
        }
    }

    /// Endpoint address to hand to `DapSession::connect`.
    #[must_use]
    pub fn addr(&self) -> &str {
        &self.addr
    }

    /// 收到的请求命令序列（按到达顺序）。
    #[must_use]
    pub fn seen_commands(&self) -> Vec<String> {
        self.seen
            .lock()
            .expect("infallible: fake adapter seen")
            .clone()
    }

    /// 每次 `setBreakpoints` 的 arguments（断言"下发的是翻译后的路径"）。
    #[must_use]
    pub fn breakpoint_requests(&self) -> Vec<Value> {
        self.breakpoint_args
            .lock()
            .expect("infallible: fake adapter bp args")
            .clone()
    }

    /// 覆盖适配器返回的调用栈帧（外部源码授权测试用）。
    pub fn set_stack_frames(&self, frames: Vec<Value>) {
        *self.frames.lock().expect("infallible: fake adapter frames") = frames;
    }

    /// 推一个 `stopped` 事件（`resolve_external_source` 要求会话处于 Stopped）。
    pub fn emit_stopped(&self) {
        self.emit_event("stopped", json!({ "reason": "breakpoint", "threadId": 1 }));
    }

    /// 推一个 `continued` 事件（验证终态后迟到事件不得复活状态）。
    pub fn emit_continued(&self) {
        self.emit_event("continued", json!({ "threadId": 1 }));
    }

    fn emit_event(&self, event: &str, body: Value) {
        let _ = self.outbox.send(json!({
            "seq": 9_000,
            "type": "event",
            "event": event,
            "body": body,
        }));
    }
}

/// 读满一个 DAP 帧（返回 `None` = 对端关闭）。
async fn read_message<R: AsyncReadExt + Unpin>(reader: &mut R, buf: &mut Vec<u8>) -> Option<Value> {
    loop {
        if let Some(msg) = super::super::protocol::try_decode(buf) {
            return Some(msg);
        }
        let mut tmp = [0u8; 8192];
        match reader.read(&mut tmp).await {
            Ok(0) | Err(_) => return None,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    }
}
