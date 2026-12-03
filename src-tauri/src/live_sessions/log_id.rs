//! 会话 id 在日志里的**短形态**（唯一实现）。
//!
//! # 为什么单独一个文件
//!
//! 它是「日志可读性」的一条策略（`8` 个字符），不是某个转移的判据。注册表与 hooks
//! 接线都要在日志里指认会话，而两处的 id 来源不同：
//!
//! | 来源 | 谁铸造 | 字符集 |
//! | --- | --- | --- |
//! | `SessionEntry.session_id` | 我们自己（PTY / `agent_stream`） | UUID，ASCII |
//! | `SessionEntry.native_session_id` | **外部 CLI 上报**（`HookEvent.agent_session_id`） | 任意 UTF-8 |
//!
//! 于是 `&id[..8]` 这种写法只在**第一行**成立；第二行是外部输入，字节切片会 panic
//! （`日本語…` 的 `len() == 8` 落在 `語` 中间）。日志行不该有能力掐掉一次上报的后续步骤 ——
//! 所以这里走 [`crate::common::text::char_prefix`]（UTF-8 安全），两处共用一个实现。
//!
//! 空 id 返回空串：日志里 `""` 比编一个 `"session"` 诚实（那条日志本来就在说「id 是空的」）。
//!
//! # 为什么判据挂在 `short()` 上，而不是挂在调用点
//!
//! `log::info!` 的实参是**惰性求值**的：该级别未启用时连格式化都不发生，于是同一个字节切片
//! 在测试里「不 panic」、在开了 info 日志的生产里 panic。调用点级别的用例因此**证明不了**
//! 任何事（实测：把本文件退回 `&id[..8]`，注册表那条非 ASCII 用例仍然绿）。
//! 判据只能钉在唯一的实现上 —— 这里。

use crate::common::text::char_prefix;

/// 日志里 id 的可见长度（字符，不是字节）。
const LOG_ID_CHARS: usize = 8;

/// 日志用短 id（不超过 [`LOG_ID_CHARS`] 个字符，UTF-8 安全）。
#[must_use]
pub(crate) fn short(id: &str) -> &str {
    char_prefix(id, LOG_ID_CHARS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_to_the_visible_budget() {
        assert_eq!(short("3f9a1c2b-4d5e-6f70-8192-a3b4c5d6e7f8"), "3f9a1c2b");
        assert_eq!(short("abc"), "abc", "短 id 不补白、不截断");
        assert_eq!(short(""), "");
    }

    /// **回归钉**：外部 CLI 的 id 可以是任意 UTF-8。旧实现（`&id[..id.len().min(8)]`）
    /// 在这里 panic —— 而 panic 点在日志行上，症状是「这条上报没走完」。
    #[test]
    fn a_non_ascii_id_never_panics() {
        // 恰好 8 个字符：不截断，且**不 panic**（`&s[..8]` 会切在「語」中间）。
        assert_eq!(short("日本語セッション"), "日本語セッション");
        // 超过预算：按字符截到 8，不切半个字。
        assert_eq!(short("日本語セッションです"), "日本語セッション");
        assert_eq!(short("日本語"), "日本語");
        // 宽度混排：'a' 1B + 'あ' 3B —— 按字节截 2 会切在 'あ' 中间。
        assert_eq!(short("aあいうえ"), "aあいうえ");
    }
}
