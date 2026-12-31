//! ACP adapter — generic Agent Client Protocol over JSON-RPC stdio.
//!
//! ACP (Agent Client Protocol, https://agentclientprotocol.com) is the
//! standard interop transport for programmatic agent clients. IO shape:
//! `Spawn` a CLI that speaks ACP over stdio (e.g. DeepSeek Harness
//! `dsh-acp`, Zed agents), negotiate with `initialize` / `session/new`, then
//! stream `session/update` notifications and resolve `session/request_permission`
//! requests (Gate). The adapter is transport-agnostic: no vendor line protocol,
//! no stdout JSON-Lines assumption.
//!
//! Wire format: ACP spec allows both Content-Length framed (LSP-style) and
//! NDJSON (newline-delimited JSON). This adapter auto-detects the format
//! based on the agent: OpenCode uses NDJSON, others use Content-Length.

mod adapter;
mod framing;
mod session;
mod translate;

#[cfg(test)]
mod tests;

pub use adapter::{AcpAdapter, AcpIo};
