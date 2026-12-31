//! Codex CLI 会话适配器。
//!
//! 本文件只做 `mod` 声明与 re-export（红线 9）：`CodexAdapter` 与 `AgentSessionAdapter`
//! 实现在 [`adapter`]，正文消息投影在 [`messages`]，懒命名标题索引缓存在 [`titles`]。

mod adapter;
mod messages;
mod titles;

#[cfg(test)]
mod tests;

pub use adapter::CodexAdapter;
