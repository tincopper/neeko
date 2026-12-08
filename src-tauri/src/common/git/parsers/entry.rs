//! porcelain v1 / v2 共用的 **XY → `FileStatus`** 映射与 `FileChange` 组装。
//!
//! # 为什么需要这个模块
//!
//! v1（`status --porcelain` 文本）与 v2（`status --porcelain=v2 -z`）是两种**记录格式**，
//! 但「XY 两个字符怎么翻译成 `FileStatus`」是**同一个语义**。本模块是该语义的唯一实现处：
//! 两个解析器都调它，于是「换格式」不可能顺手换掉状态判定。
//!
//! 若各写一份，等价性测试就只能证明「此刻两份碰巧一致」，无法阻止将来只改一边 ——
//! 那正是本任务要消灭的重复形态（见任务 design.md §2.2）。

use std::path::PathBuf;

use crate::common::types::{FileChange, FileStatus};

/// XY → `FileStatus` 的唯一映射。
///
/// 语义（X = index 状态，Y = worktree 状态），逐字沿用 v1 解析器的历史行为：
///
/// - `??` → `Untracked`
/// - `A` 且 `Y != A` → `Added`（`AA` 属于 unmerged，落 `Modified`）
/// - 任一 `D` → `Deleted`（`DD` 也按 `Deleted` 呈现：双方都删）
/// - `X == R` → `Renamed`
/// - 其余（含 unmerged `U*`、typechange `T`）→ `Modified`
///
/// **unmerged 必须落在 `Modified`**：`FileStatus` 暂无 Conflict 变体，但冲突文件
/// **必须出现在变更列表**（曾因 `_ => continue` 在 WSL/SSH 链路把 `UU` 整条丢弃）。
#[must_use]
pub const fn file_status_from_xy(x: u8, y: u8) -> FileStatus {
    if x == b'?' && y == b'?' {
        FileStatus::Untracked
    } else if x == b'A' && y != b'A' {
        FileStatus::Added
    } else if x == b'D' || y == b'D' {
        FileStatus::Deleted
    } else if x == b'R' {
        FileStatus::Renamed
    } else {
        FileStatus::Modified
    }
}

/// 一条已分类记录的组装参数（两解析器共用的 `FileChange` 构造点）。
pub struct EntryParts {
    /// 原始路径（可能带 v1 的尾斜杠；v2 的折叠目录也带）。
    pub raw_path: String,
    pub x: u8,
    pub y: u8,
    pub renamed_from: Option<String>,
}

/// `EntryParts` → `FileChange`（**唯一构造点**）。
///
/// 两件归一在此处单点完成，两解析器都不得自己做：
///
/// 1. **折叠目录**：`?? dir/` 与 `? dir/` 的尾斜杠剥离到 `is_dir`（G1 契约：前端不再用
///    `path.endsWith('/')` 隐式判定目录）。空路径（剥完只剩空串）⇒ `None`。
/// 2. **XY 字符**：`index_status` / `worktree_status` 原样保留（含 `'?'` 与空格），
///    前端 `gitStatusGroups` / `conflictEntry` 依赖它们区分冲突与普通修改（G6 契约）。
#[must_use]
pub fn build_entry(parts: EntryParts) -> Option<FileChange> {
    let is_dir = parts.raw_path.ends_with('/');
    let clean_path = parts.raw_path.trim_end_matches('/');
    if clean_path.is_empty() {
        return None;
    }

    Some(FileChange {
        path: PathBuf::from(clean_path),
        status: file_status_from_xy(parts.x, parts.y),
        additions: 0,
        deletions: 0,
        is_dir,
        index_status: Some(parts.x as char),
        worktree_status: Some(parts.y as char),
        renamed_from: parts.renamed_from,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xy_mapping_matches_the_documented_table() {
        assert_eq!(file_status_from_xy(b'?', b'?'), FileStatus::Untracked);
        assert_eq!(file_status_from_xy(b'A', b' '), FileStatus::Added);
        // AA 是 unmerged，不是 Added
        assert_eq!(file_status_from_xy(b'A', b'A'), FileStatus::Modified);
        assert_eq!(file_status_from_xy(b'D', b' '), FileStatus::Deleted);
        assert_eq!(file_status_from_xy(b' ', b'D'), FileStatus::Deleted);
        // DD 是 unmerged，但「双方都删」按 Deleted 呈现
        assert_eq!(file_status_from_xy(b'D', b'D'), FileStatus::Deleted);
        assert_eq!(file_status_from_xy(b'R', b' '), FileStatus::Renamed);
        assert_eq!(file_status_from_xy(b'U', b'U'), FileStatus::Modified);
        assert_eq!(file_status_from_xy(b'T', b' '), FileStatus::Modified);
        assert_eq!(file_status_from_xy(b'M', b' '), FileStatus::Modified);
    }

    #[test]
    fn collapsed_directory_strips_trailing_slash_into_is_dir() {
        let entry = build_entry(EntryParts {
            raw_path: "generated/".to_string(),
            x: b'?',
            y: b'?',
            renamed_from: None,
        })
        .expect("collapsed dir must produce an entry");
        assert_eq!(entry.path, PathBuf::from("generated"));
        assert!(entry.is_dir, "trailing slash must become is_dir");
    }

    #[test]
    fn empty_path_after_stripping_is_dropped() {
        assert!(build_entry(EntryParts {
            raw_path: "/".to_string(),
            x: b'?',
            y: b'?',
            renamed_from: None,
        })
        .is_none());
    }
}
