//! `git blame --line-porcelain` 解析（纯函数）。
//!
//! ## 为什么是 line-porcelain
//!
//! 普通 `--porcelain` 会在**后续行复用首行的提交元数据**（同一提交只输出一次
//! `author` / `author-mail` / `summary`），解析器必须维护「当前提交上下文」。
//! `--line-porcelain` 保证**每一行**都带完整元数据，记录边界与行一一对应 ——
//! 编辑器的消费单位就是「某一行属于哪个提交」，用 line 形态不再需要跨记录状态机。
//!
//! ## 记录形态
//!
//! ```text
//! <sha> <orig-line> <final-line> [<group-size>]
//! author <name>
//! author-mail <<email>>
//! author-time <unix-seconds>
//! author-tz <tz>
//! committer ...
//! summary <subject>
//! [previous <sha> <path>]
//! [boundary]
//! filename <path>
//! \t<line content>
//! ```
//!
//! 解析器只消费本任务用到的字段；`committer*` / `filename` / `previous` / 内容行
//! 一律忽略。**容错契约**：缺 `summary` 正常（空提交消息），缺 `author` / 行号 /
//! sha 该条丢弃 —— 缺了归属身份的行在 UI 上无事可报，不能伪装成空作者。

use chrono::{DateTime, SecondsFormat, Utc};

use crate::common::types::GitBlameLine;

/// 短哈希长度（与 `CommitEntry.short_hash` 的 7 字符口径一致）。
const SHORT_HASH_LEN: usize = 7;

/// 解析 `git blame --line-porcelain` 输出为按行号升序的 [`GitBlameLine`]。
///
/// 输出空 / 全是畸形记录 → 空 Vec（调用方按「无归属」隐藏，不视作错误）。
#[must_use]
pub fn parse_blame_porcelain(output: &str) -> Vec<GitBlameLine> {
    let mut rows: Vec<GitBlameLine> = Vec::new();
    let mut current: Option<PartialBlameLine> = None;

    for line in output.lines() {
        // 内容行（以 tab 起头）标志一条记录结束；内容本身不消费。
        if line.starts_with('\t') {
            if let Some(row) = current.take().and_then(PartialBlameLine::finish) {
                rows.push(row);
            }
            continue;
        }

        if let Some((sha, _orig, final_line)) = parse_header(line) {
            // 上一行缺内容行也收口：畸形输入不应连累后续记录。
            if let Some(row) = current.take().and_then(PartialBlameLine::finish) {
                rows.push(row);
            }
            current = Some(PartialBlameLine::new(sha, final_line));
            continue;
        }

        let Some(record) = current.as_mut() else {
            continue;
        };
        let Some((key, value)) = line.split_once(' ') else {
            continue;
        };
        match key {
            "author" => record.author = Some(value.to_string()),
            "author-mail" => record.author_email = Some(trim_mail(value).to_string()),
            "author-time" => record.author_time = unix_seconds_to_iso(value),
            "summary" => record.subject = Some(value.to_string()),
            // 其余字段（committer* / filename / previous / boundary）不消费。
            _ => {}
        }
    }

    if let Some(row) = current.take().and_then(PartialBlameLine::finish) {
        rows.push(row);
    }

    rows.sort_by_key(|row| row.line);
    rows.dedup_by_key(|row| row.line);
    rows
}

struct PartialBlameLine {
    commit_hash: String,
    line: u32,
    author: Option<String>,
    author_email: Option<String>,
    author_time: Option<String>,
    subject: Option<String>,
}

impl PartialBlameLine {
    const fn new(commit_hash: String, line: u32) -> Self {
        Self {
            commit_hash,
            line,
            author: None,
            author_email: None,
            author_time: None,
            subject: None,
        }
    }

    /// 只收「有归属身份」的行：缺 sha / 行号（构造期已保证）或作者时丢弃。
    fn finish(self) -> Option<GitBlameLine> {
        let author = self.author?;
        Some(GitBlameLine {
            line: self.line,
            short_hash: short_hash_of(&self.commit_hash),
            commit_hash: self.commit_hash,
            author,
            author_email: self.author_email.unwrap_or_default(),
            author_time: self.author_time.unwrap_or_default(),
            subject: self.subject.unwrap_or_default(),
        })
    }
}

/// 头行：`<sha> <orig-line> <final-line> [<group-size>]`，前三个字段必须成立。
///
/// group-size 只在非 `--line-porcelain` 形态出现；这里宽容接受第 4 字段，
/// 不把它当提交元数据（否则 `author` 行会被误判成头行）。
fn parse_header(line: &str) -> Option<(String, u32, u32)> {
    let mut parts = line.split(' ');
    let sha = parts.next()?;
    if !is_hex_object_id(sha) {
        return None;
    }
    let orig = parts.next()?.parse::<u32>().ok()?;
    let final_line = parts.next()?.parse::<u32>().ok()?;
    Some((sha.to_string(), orig, final_line))
}

/// 40 位十六进制（SHA-1）。sha256 仓库为 64 位，同样接受。
fn is_hex_object_id(token: &str) -> bool {
    (40..=64).contains(&token.len()) && token.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `author-mail <a@b>` → `a@b`；无尖括号时原样返回（容错）。
fn trim_mail(value: &str) -> &str {
    value
        .strip_prefix('<')
        .and_then(|v| v.strip_suffix('>'))
        .unwrap_or(value)
}

/// unix 秒 → RFC 3339（UTC）。非数字 → `None`（展示层退化为只显示作者）。
fn unix_seconds_to_iso(value: &str) -> Option<String> {
    let seconds = value.trim().parse::<i64>().ok()?;
    let dt: DateTime<Utc> = DateTime::from_timestamp(seconds, 0)?;
    Some(dt.to_rfc3339_opts(SecondsFormat::Secs, true))
}

fn short_hash_of(hash: &str) -> String {
    hash.chars().take(SHORT_HASH_LEN).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 两条记录：同一提交的相邻行（line-porcelain 每行重复完整元数据）。
    const TWO_LINES: &str = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 1
author Alice
author-mail <alice@example.com>
author-time 1700000000
author-tz +0000
committer Alice
committer-mail <alice@example.com>
committer-time 1700000000
committer-tz +0000
summary first commit
filename src/main.rs
\tfn main() {}

bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2 2 1
author Bob
author-mail <bob@example.com>
author-time 1700003600
author-tz +0000
committer Bob
committer-mail <bob@example.com>
committer-time 1700003600
committer-tz +0000
summary second commit
previous aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa src/main.rs
filename src/main.rs
\tprintln!(\"hi\");
";

    #[test]
    fn parses_one_row_per_content_line_with_metadata() {
        let rows = parse_blame_porcelain(TWO_LINES);
        assert_eq!(rows.len(), 2);

        assert_eq!(rows[0].line, 1);
        assert_eq!(rows[0].author, "Alice");
        assert_eq!(rows[0].author_email, "alice@example.com");
        assert_eq!(rows[0].subject, "first commit");
        assert_eq!(rows[0].commit_hash.len(), 40);
        assert_eq!(rows[0].short_hash, "aaaaaaa");
        assert_eq!(rows[0].author_time, "2023-11-14T22:13:20Z");

        assert_eq!(rows[1].line, 2);
        assert_eq!(rows[1].author, "Bob");
        assert_eq!(rows[1].short_hash, "bbbbbbb");
        assert_eq!(rows[1].author_time, "2023-11-14T23:13:20Z");
    }

    #[test]
    fn tolerates_missing_summary_and_mail() {
        // `summary` 空（无提交消息）≠ 记录非法：作者与行号仍在，必须产出。
        let output = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 7 1
author Alice
author-time 1700000000
\tcode here
";
        let rows = parse_blame_porcelain(output);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].line, 7);
        assert_eq!(rows[0].subject, "");
        assert_eq!(rows[0].author_email, "");
    }

    #[test]
    fn drops_records_without_author_identity() {
        // 缺 author 的记录在 UI 上无事可报 —— 丢弃比造出空作者更诚实。
        let output = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 1
summary no author
\tcode
";
        assert!(parse_blame_porcelain(output).is_empty());
    }

    #[test]
    fn skips_malformed_header_lines() {
        let output = "\
not-a-header
author Ghost
\taaa
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2 2 1
author Bob
author-time not-a-number
\tbbb
";
        let rows = parse_blame_porcelain(output);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].line, 2);
        // 非法时间不伪造：「无法解析 → 只显示作者」，时间留空由展示层退化。
        assert_eq!(rows[0].author_time, "");
    }

    #[test]
    fn accepts_rows_without_trailing_content_line() {
        // 防御截断：最后一条记录没有内容行也要收口（已拿到的元数据仍可用）。
        let output = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 3 1
author Alice
";
        let rows = parse_blame_porcelain(output);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].line, 3);
    }

    #[test]
    fn empty_or_blank_output_yields_no_rows() {
        assert!(parse_blame_porcelain("").is_empty());
        assert!(parse_blame_porcelain("\n\n").is_empty());
    }

    #[test]
    fn sorts_and_dedups_by_line() {
        let output = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 2 1
author Alice
\ttwo
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 2 1 1
author Bob
\tone
";
        let rows = parse_blame_porcelain(output);
        assert_eq!(rows.iter().map(|r| r.line).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(rows[0].author, "Bob");
    }
}
