//! 各语言**版本串解析器**（插件数据 `VersionProbe::parse` 的实现）。
//!
//! 为什么集中在这里而不是散在 builtins 各文件：它们都是「从某条命令的输出里抠出版本」
//! 的纯函数，形态完全一致（一行文本 + 一个正则式的首段匹配），集中后单测一次覆盖全部。
//! 语言**知识**（该跑哪条命令）仍留在各 builtins 的探针声明里（红线 15）。
//!
//! 约定：解析不出返回 `None`（调用方回退静态 label），**不 panic、不返回占位串**。

/// 取输出里第一个「像版本号」的片段（`21.0.2` / `1.22.3` / `3.4.5`）。
///
/// 不引入正则（本模块只有简单的字符扫描）：从每个候选位置起，接受
/// `数字 ('.' 数字)*`，长度 ≥ 3 且至少含一个点才算版本。
fn first_version(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
            i += 1;
        }
        let candidate = &text[start..i];
        // 去掉尾部的点（`21.` → `21`）
        let trimmed = candidate.trim_end_matches('.');
        if trimmed.contains('.') && trimmed.len() >= 3 {
            return Some(trimmed.to_string());
        }
    }
    None
}

/// `go version` → `go1.22.3 darwin/arm64` 里的 `1.22.3`。
#[must_use]
pub fn parse_go_version(output: &str) -> Option<String> {
    first_version(output)
}

/// `java -version` 的 stderr 首行：`openjdk version "21.0.2" 2024-01-16` → `21.0.2`。
///
/// 注意 `java -version` 把版本打到 **stderr**，而探针只读 stdout —— 所以 Java 用
/// `java -XshowSettings:properties -version` 之外的更稳做法是读 `$JAVA_HOME/release`；
/// 这里保留输出解析，供需要时使用。
#[must_use]
pub fn parse_java_version(output: &str) -> Option<String> {
    // `JAVA_VERSION="21.0.2"`（release 文件）与 `openjdk version "21.0.2"`（-version）都能命中。
    first_version(output)
}

/// `rustc --version` → `rustc 1.79.0 (129f3b996 2024-06-10)` 里的 `1.79.0`。
#[must_use]
pub fn parse_rustc_version(output: &str) -> Option<String> {
    first_version(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn go_version_line_yields_semver() {
        assert_eq!(
            parse_go_version("go version go1.22.3 darwin/arm64\n"),
            Some("1.22.3".to_string())
        );
    }

    #[test]
    fn java_release_and_version_lines_both_work() {
        assert_eq!(
            parse_java_version("JAVA_VERSION=\"21.0.2\"\n"),
            Some("21.0.2".to_string())
        );
        assert_eq!(
            parse_java_version("openjdk version \"17.0.10\" 2024-01-16"),
            Some("17.0.10".to_string())
        );
    }

    #[test]
    fn rustc_version_line_yields_semver() {
        assert_eq!(
            parse_rustc_version("rustc 1.79.0 (129f3b996 2024-06-10)\n"),
            Some("1.79.0".to_string())
        );
    }

    #[test]
    fn unparsable_output_returns_none_instead_of_placeholder() {
        assert_eq!(parse_go_version(""), None);
        assert_eq!(parse_go_version("no digits here"), None);
        // 单个数字不算版本（缺 `.`）
        assert_eq!(parse_go_version("build 7"), None);
    }
}
