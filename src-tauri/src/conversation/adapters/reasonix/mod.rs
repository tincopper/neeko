//! Reasonix session adapter。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）：`ReasonixAdapter` 与
//! `AgentSessionAdapter` 实现在 [`adapter`]，会话文件路径推导与主会话判定在 [`paths`]，
//! 转录加载与文本抽取在 [`transcript`]，正文消息投影在 [`messages`]。
//!
//! Layout: `~/.reasonix/projects/<sanitized-cwd>/sessions/<id>.jsonl`
//! Companion: `<id>.jsonl.meta`, `<id>.events.jsonl` (full history log)
//!
//! **Full transcript source:** For multi-turn sessions the main `*.jsonl` is often
//! only a stub (system + first user + first assistant tool call). The complete
//! message list lives in sibling `*.events.jsonl` as `replace` / `append` ops.
//! `parse_messages` prefers reconstructing from events when present and richer.
//!
//! Main-session filter (D3): only primary `.jsonl` transcripts for listing.
//! Excludes: `*recovery*`, `*.events.jsonl` as scan hits, indexes, goal-state,
//! ckpt dirs, subagents.
//!
//! Resume (official CLI docs + local v1.17.11):
//! - `reasonix --continue` — latest session
//! - `reasonix --resume` — interactive picker (needs TTY)
//! - `reasonix --resume <session-id|path|unique-title-substring>` — resume that session
//!   (needs interactive TTY; Neeko PTY provides this)
//! - `reasonix run --resume PATH "task"` — one-shot non-interactive run on a session file
//!
//! History panel Resume uses the **interactive** form so the user continues the TUI
//! session, not a one-shot `run` task.

mod adapter;
mod messages;
mod paths;
mod transcript;

#[cfg(test)]
mod tests;

pub use adapter::ReasonixAdapter;
pub(crate) use paths::is_main_reasonix_session;
