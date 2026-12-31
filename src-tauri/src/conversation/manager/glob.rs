//! 适配器 `file_pattern` → 正则的纯函数（basename-only glob 补 `**/` 前缀）。
//!
//! 单独成文件是因为它**没有状态、可直测**：扫描编排（[`super::scan`]）只消费成品正则。

use regex::Regex;

/// Normalize adapter `file_pattern` so basename-only globs match nested paths.
///
/// - If the pattern already contains `/` or starts with `**/`, it is returned as-is.
/// - Otherwise (e.g. `*.jsonl`, `rollout-*.jsonl`), prefix `**/` so WalkDir relative
///   paths like `2026/07/16/rollout-….jsonl` match.
///
/// This fixes silent empty scans for Codex/Pi/Gemini/Qoder-style nested layouts
/// without requiring every adapter to remember `**/`.
pub(crate) fn normalize_file_pattern(pattern: &str) -> String {
    let p = pattern.trim();
    if p.is_empty() {
        return p.to_string();
    }
    if p.contains('/') || p.starts_with("**/") {
        p.to_string()
    } else {
        format!("**/{p}")
    }
}

/// Convert a simple glob pattern into a regular expression.
///
/// Globstar rules:
/// - `**/` matches zero or more path segments (including root), so `**/*.jsonl`
///   matches both `session.jsonl` and `a/b/session.jsonl`.
/// - bare `**` (not followed by `/`) matches any characters including `/`.
/// - single `*` matches a single path segment (no `/`).
///
/// # Why `#[allow(clippy::expect_used)]` is safe
///
/// 兜底 `.*` 是常量字面量，语法上不可能编译失败。
#[allow(clippy::expect_used)]
pub(super) fn pattern_to_regex(pattern: &str) -> Regex {
    let mut regex_str = String::new();
    let chars: Vec<char> = pattern.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    // `**/` = zero or more directories (optional prefix)
                    if i + 2 < chars.len() && chars[i + 2] == '/' {
                        regex_str.push_str("(?:.*/)?");
                        i += 2; // skip second `*` and `/`
                    } else {
                        // bare `**`
                        regex_str.push_str(".*");
                        i += 1; // skip second `*`
                    }
                } else {
                    // `*` = 匹配单层文件名（不含 /）
                    regex_str.push_str("[^/]*");
                }
            }
            '?' => regex_str.push_str("[^/]"),
            '.' => regex_str.push_str("\\."),
            c if c.is_ascii_alphanumeric() || c == '/' || c == '-' || c == '_' => {
                regex_str.push(c);
            }
            c => {
                // 转义其他特殊字符
                regex_str.push_str(&regex::escape(&c.to_string()));
            }
        }
        i += 1;
    }
    Regex::new(&format!("^{regex_str}$"))
        .unwrap_or_else(|_| Regex::new(".*").expect("infallible: .* is always a valid regex"))
}
