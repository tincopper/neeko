//! 注释翻译域共享常量与判据。
//!
//! OpenCode 没有原生 `--no-session` flag，翻译走临时会话。会话标题与扫描过滤必须
//! 同源（写入侧 `agent/chat/adapter/opencode/protocol.rs` ↔ 扫描侧
//! `conversation/adapters/opencode/`），否则用户 History 会残留翻译会话。

/// 无会话翻译在 OpenCode 侧使用的会话标题前缀（固定标记，便于扫描过滤与清理）。
pub const OPENCODE_TRANSLATE_SESSION_TITLE: &str = "[neeko-translate]";

/// 该标题（可空）是否属于翻译临时会话 —— 写入侧与扫描侧的**唯一判据**。
///
/// 收 `Option` 是因为 DB 行的 `title` 可空：判空与 `starts_with` 必须同处，否则每个
/// 扫描点各写一遍 `.as_deref().is_some_and(..)`，漏一处就漏过滤。
#[must_use]
pub fn is_opencode_translate_title(title: Option<&str>) -> bool {
    title.is_some_and(|t| t.starts_with(OPENCODE_TRANSLATE_SESSION_TITLE))
}
