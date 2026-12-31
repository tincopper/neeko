//! 会话文本原语：字符边界截断。
//!
//! 这一层是 `normalize`（预览净化）与 `adapters`（原生格式解析）的**共同下游**，
//! 自身不依赖 `conversation` 内任何模块 —— 依赖方向因此保持单向（adapters → normalize → text），
//! 不会出现 `normalize ↔ adapters` 的循环。
//!
//! ANSI 剥离不在这里：它是**零域语义**的纯字节变换，唯一实现是
//! [`crate::common::text::strip_ansi`]。本文件原先另持一份正则副本，而 `common` 那份早已升级为
//! 完整 CSI 语法（含 `ESC[?25l` 私有模式）；两份实现漂移的后果是「同一条输出在不同消费者眼里
//! 不一样」，因此这里不再保留任何剥离逻辑。
//!
//! 与展示目标无关的**噪声剥离**（隐藏块 / 注释 / 图片引用 / harness 套话）也不在这里：
//! 它在 [`crate::common::agent::transcript_noise`]，因为标题域也要用同一份（两域共用一件事
//! 只能有一个实现）。

use crate::common::text::char_prefix;

/// 对字符串截断到指定长度（在字符边界），附加省略号。
///
/// 字符边界逻辑复用 [`char_prefix`] —— UTF-8 字节边界是**一处**判据，不该有两份实现。
pub(crate) fn truncate(s: &str, max_chars: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    format!("{}...", char_prefix(s, max_chars))
}

#[cfg(test)]
mod tests {
    use super::truncate;

    #[test]
    fn should_truncate_on_char_boundary() {
        assert_eq!(truncate("  你好世界  ", 10), "你好世界");
        assert_eq!(truncate("你好世界", 2), "你好...");
    }

    #[test]
    fn does_not_split_multibyte_characters() {
        // '語' 占 3 字节；按字节截 4 会切在中间，char_prefix 必须按字符算。
        assert_eq!(truncate("日本語セッション", 4), "日本語セ...");
        assert_eq!(truncate("aあb", 2), "aあ...");
    }
}
