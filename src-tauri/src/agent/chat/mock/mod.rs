//! mockAgent — in-process mock ACP agent (dev/test tool).
//!
//! Speaks the Agent Client Protocol (ACP) over JSON-RPC stdio framing,
//! exactly like the real DeepSeek Harness ACP bridge, but runs **in-process**:
//! `run_mock_loop` drives any `AsyncRead`/`AsyncWrite` pair, so `AcpAdapter`
//! can feed it a `tokio::io::duplex()` pipe instead of spawning a child
//! process. Simulates the full lifecycle: text stream, a permission request
//! (Gate), the approval reply, turn end, and cancel handling.
//!
//! Frame format (LSP-style): `Content-Length: <n>\r\n\r\n<json body>`.
//!
//! # 也模拟 ACP 的会话配置项（模型选择）
//!
//! `session/new` 返回一个 `category: "model"` 的 `configOptions` 项，`session/set_config_option`
//! 会更新当前模型并回全量配置。这让「模型列表 → 用户选择 → 真正下发」这条链路能在
//! **进程内**端到端跑通，无需任何外部 agent —— 见 `adapter/acp/tests.rs` 的
//! `mock_agent_exposes_models_and_applies_switches_end_to_end`。
//!
//! 刻意保留了真实 agent 的几处特性，避免 mock 比现实宽松：
//! - 模型项的 `id` **不叫** `"model"`（规范说 `category` 才是判据，`id` 无约束）；
//! - 响应返回**全量** `configOptions`（协议强制）；
//! - 同时提供一个 `model_config` 项与一个 `thought_level` 项。

mod config;
mod framing;
mod notifications;
mod script;

#[cfg(test)]
mod tests;

pub use script::run_mock_loop;
