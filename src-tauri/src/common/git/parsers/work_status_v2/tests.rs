//! v2 解析器的测试。
//!
//! 两类：
//!
//! 1. **对拍**（`differential_*`）—— 同一仓库、同一时刻，v1 解析器
//!    （`parse_status_line`）与 v2 解析器（`parse_work_status_v2`）必须产出逐字相同的
//!    `FileChange` 列表。这是「换格式不改语义」的唯一证明方式：断言两份实现一致，
//!    而不是断言某一份「看起来对」。
//! 2. **纯函数直测** —— 构造字节直接喂解析器（分支归一、`branch.ab` 缺失等
//!    不适合建仓库的场景）。

use super::*;
use crate::common::git::parsers::status::parse_status_line;
use crate::common::testing::{exec_git_fixture_blocking, git_fixture};
use crate::common::types::FileStatus;
use std::path::Path;

// ── 夹具 ────────────────────────────────────────────────────────────────

/// 在 `dir` 里跑 git 并返回 stdout（`-z` 输出按 NUL 保留，不做 lossy 裁剪）。
///
/// 委托 [`git_fixture`]：**密闭配置环境**（不读本机的 system / global gitconfig）。
/// 直接 spawn `git` 会让夹具的形态随机器配置漂 —— `init.defaultBranch` 就曾让
/// 「push main」在 CI 红、本地绿（v1.0.15）。
fn git(dir: &Path, args: &[&str]) -> Vec<u8> {
    git_fixture(dir, args)
}

/// 建一个确定性的测试仓库（对齐红线 11：仓库级 `core.autocrlf=false` +
/// `.gitattributes * -text` 双保险，避免 Windows CI 上换行语义漂移）。
fn init_repo(dir: &Path) {
    git(dir, &["init", "-q", "-b", "main", "."]);
    git(dir, &["config", "user.email", "t@example.com"]);
    git(dir, &["config", "user.name", "tester"]);
    git(dir, &["config", "core.autocrlf", "false"]);
    std::fs::write(dir.join(".gitattributes"), "* -text\n").expect("write gitattributes");
    std::fs::write(dir.join("a.txt"), "a\n").expect("write a");
    std::fs::write(dir.join("b.txt"), "b\n").expect("write b");
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-qm", "init"]);
}

/// 对拍：同一仓库上 v1 与 v2 必须产出逐字相同的条目。
fn assert_entries_match(dir: &Path) {
    let v1_raw = git(dir, &["status", "--porcelain"]);
    let v1: Vec<_> = String::from_utf8_lossy(&v1_raw)
        .lines()
        .filter_map(parse_status_line)
        .collect();

    let v2_raw = git(dir, &["status", "--porcelain=v2", "-z", "--branch"]);
    let v2 = parse_work_status_v2(&v2_raw)
        .expect("v2 output must parse")
        .entries;

    assert_eq!(
        v1.len(),
        v2.len(),
        "entry count differs\nv1={v1:#?}\nv2={v2:#?}"
    );
    for (a, b) in v1.iter().zip(v2.iter()) {
        assert_eq!(a, b, "entry differs between v1 and v2");
    }
}

// ── 对拍 ────────────────────────────────────────────────────────────────

#[test]
fn differential_clean_repo() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    assert_entries_match(tmp.path());
}

#[test]
fn differential_modified_and_staged() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    // 已暂存新增 + 工作区修改（同一文件两种状态并存）
    std::fs::write(tmp.path().join("staged.txt"), "s\n").expect("write");
    git(tmp.path(), &["add", "staged.txt"]);
    std::fs::write(tmp.path().join("a.txt"), "a modified\n").expect("write");
    assert_entries_match(tmp.path());
}

#[test]
fn differential_untracked_file_and_collapsed_dir() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    std::fs::write(tmp.path().join("loose.txt"), "x\n").expect("write");
    std::fs::create_dir_all(tmp.path().join("newdir")).expect("mkdir");
    std::fs::write(tmp.path().join("newdir/inner.txt"), "y\n").expect("write");
    assert_entries_match(tmp.path());
}

/// rename 在 v2 `-z` 下是 `new\0old`（与 v1 行的 `old -> new` **顺序相反**）。
#[test]
fn differential_rename() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    git(tmp.path(), &["mv", "b.txt", "renamed.txt"]);
    assert_entries_match(tmp.path());
}

/// 路径含空格 / 非 ASCII：v1 需要 C 转义解码，v2 `-z` 原样给出。
#[test]
fn differential_paths_with_spaces_and_non_ascii() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    std::fs::write(tmp.path().join("sp ace.txt"), "x\n").expect("write");
    std::fs::write(tmp.path().join("测试.txt"), "y\n").expect("write");
    assert_entries_match(tmp.path());
}

#[test]
fn differential_deleted() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    std::fs::remove_file(tmp.path().join("a.txt")).expect("remove");
    assert_entries_match(tmp.path());
}

/// unmerged 在 v2 是**独立记录类型** `u`，在 v1 只是 XY 里带 `U` 的普通行。
#[test]
fn differential_unmerged_conflict() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    git(tmp.path(), &["checkout", "-q", "-b", "other"]);
    std::fs::write(tmp.path().join("a.txt"), "other\n").expect("write");
    git(tmp.path(), &["commit", "-qam", "other"]);
    git(tmp.path(), &["checkout", "-q", "main"]);
    std::fs::write(tmp.path().join("a.txt"), "main\n").expect("write");
    git(tmp.path(), &["commit", "-qam", "main"]);
    // 合并必然失败，留下 unmerged 条目
    let _ = exec_git_fixture_blocking(tmp.path(), &["merge", "other"]);

    let v2_raw = git(tmp.path(), &["status", "--porcelain=v2", "-z", "--branch"]);
    let v2 = parse_work_status_v2(&v2_raw).expect("v2 must parse");
    assert!(
        v2.entries.iter().any(|e| e.path == Path::new("a.txt")),
        "冲突文件必须出现在变更列表（曾因未处理 unmerged 记录类型而整条丢弃）：{:?}",
        v2.entries
    );
    assert_entries_match(tmp.path());
}

// ── 分支与 ahead/behind ─────────────────────────────────────────────────

#[test]
fn branch_head_is_parsed() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    let raw = git(tmp.path(), &["status", "--porcelain=v2", "-z", "--branch"]);
    let status = parse_work_status_v2(&raw).expect("must parse");
    assert_eq!(status.branch, "main");
}

#[test]
fn detached_head_normalizes_to_head() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    git(tmp.path(), &["checkout", "-q", "--detach", "HEAD"]);
    let raw = git(tmp.path(), &["status", "--porcelain=v2", "-z", "--branch"]);
    let status = parse_work_status_v2(&raw).expect("must parse");
    assert_eq!(
        status.branch, "HEAD",
        "detached 归一必须与进快照的那份（files.rs）逐字一致"
    );
}

#[test]
fn unborn_repo_reports_branch_name() {
    let tmp = tempfile::tempdir().expect("tempdir");
    git(tmp.path(), &["init", "-q", "-b", "main", "."]);
    let raw = git(tmp.path(), &["status", "--porcelain=v2", "-z", "--branch"]);
    let status = parse_work_status_v2(&raw).expect("must parse");
    assert_eq!(status.branch, "main", "unborn HEAD 仍报分支名");
    assert!(status.entries.is_empty());
    assert_eq!((status.ahead, status.behind), (0, 0), "无 upstream ⇒ (0,0)");
}

#[test]
fn ahead_behind_matches_rev_list() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    // 建一个「远端」：把 main 推到一个 bare 仓库，再回退本地并新增提交。
    // bare 的 HEAD 必须显式钉到 main：`git init --bare` 的默认分支来自环境配置
    // （macOS 的系统 gitconfig 写 `main`、CI 写 `master`），不钉就变成「clone 出一个未出生
    // 的 master，然后 push main」—— v1.0.15 的 CI 就是这么红的。
    let bare = tmp.path().join("bare.git");
    git(
        tmp.path(),
        &[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            bare.to_str().expect("utf8"),
        ],
    );
    git(
        tmp.path(),
        &["remote", "add", "origin", bare.to_str().expect("utf8")],
    );
    git(tmp.path(), &["push", "-q", "-u", "origin", "main"]);
    // 上游再走 2 步
    let clone = tmp.path().join("clone");
    git(
        tmp.path(),
        &[
            "clone",
            "-q",
            bare.to_str().expect("utf8"),
            clone.to_str().expect("utf8"),
        ],
    );
    git(&clone, &["config", "user.email", "t@example.com"]);
    git(&clone, &["config", "user.name", "tester"]);
    for i in 0..2 {
        std::fs::write(clone.join(format!("u{i}.txt")), "u\n").expect("write");
        git(&clone, &["add", "-A"]);
        git(&clone, &["commit", "-qm", "up"]);
    }
    git(&clone, &["push", "-q", "origin", "main"]);
    git(tmp.path(), &["fetch", "-q", "origin"]);
    // 本地再走 1 步
    std::fs::write(tmp.path().join("local.txt"), "l\n").expect("write");
    git(tmp.path(), &["add", "-A"]);
    git(tmp.path(), &["commit", "-qm", "local"]);

    let raw = git(tmp.path(), &["status", "--porcelain=v2", "-z", "--branch"]);
    let status = parse_work_status_v2(&raw).expect("must parse");

    // 与 rev-list 口径对拍（left = behind / right = ahead）
    let rev = git(
        tmp.path(),
        &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
    );
    let rev = String::from_utf8_lossy(&rev);
    let mut parts = rev.trim().split('\t');
    let behind: u32 = parts.next().expect("behind").trim().parse().expect("num");
    let ahead: u32 = parts.next().expect("ahead").trim().parse().expect("num");

    assert_eq!(
        (status.ahead, status.behind),
        (ahead, behind),
        "branch.ab 的 +ahead/-behind 必须与 rev-list 口径一致"
    );
    assert_eq!((status.ahead, status.behind), (1, 2), "夹具本身的预期");
}

#[test]
fn no_upstream_yields_zeroes_without_error() {
    let tmp = tempfile::tempdir().expect("tempdir");
    init_repo(tmp.path());
    let raw = git(tmp.path(), &["status", "--porcelain=v2", "-z", "--branch"]);
    let status = parse_work_status_v2(&raw).expect("must parse");
    assert_eq!(
        (status.ahead, status.behind),
        (0, 0),
        "无 upstream ⇒ (0,0)，不是错误"
    );
}

// ── 纯函数直测 ──────────────────────────────────────────────────────────

#[test]
fn empty_output_is_none() {
    assert!(parse_work_status_v2(b"").is_none());
}

#[test]
fn branch_ab_missing_keeps_zeroes() {
    let raw = b"# branch.oid abc\0# branch.head main\0";
    let status = parse_work_status_v2(raw).expect("must parse");
    assert_eq!((status.ahead, status.behind), (0, 0));
    assert_eq!(status.branch, "main");
}

#[test]
fn untracked_collapsed_dir_carries_is_dir() {
    let raw = b"? generated/\0? plain.txt\0";
    let status = parse_work_status_v2(raw).expect("must parse");
    let dir = status
        .entries
        .iter()
        .find(|e| e.path == Path::new("generated"))
        .expect("collapsed dir entry");
    assert!(dir.is_dir);
    assert!(status
        .entries
        .iter()
        .all(|e| !e.path.to_string_lossy().ends_with('/')));
}

/// v2 `-z` 下路径恒为记录最后一个字段：含空格 / 制表符都不截断。
#[test]
fn paths_containing_spaces_and_tabs_survive() {
    let raw = b"1 .M N... 100644 100644 100644 aaaa bbbb sp ace.txt\0\
1 .M N... 100644 100644 100644 aaaa bbbb tab\there.txt\0";
    let status = parse_work_status_v2(raw).expect("must parse");
    assert_eq!(status.entries.len(), 2);
    assert_eq!(status.entries[0].path, Path::new("sp ace.txt"));
    assert_eq!(status.entries[1].path, Path::new("tab\there.txt"));
}

/// rename 的 `old` 在 v2 `-z` 下是**下一条记录**（顺序与 v1 相反）。
#[test]
fn rename_reads_old_path_from_the_next_record() {
    let raw = b"2 R. N... 100644 100644 100644 aaaa bbbb R100 new name.txt\0old name.txt\0";
    let status = parse_work_status_v2(raw).expect("must parse");
    assert_eq!(status.entries.len(), 1);
    let entry = &status.entries[0];
    assert_eq!(entry.path, Path::new("new name.txt"));
    assert_eq!(entry.renamed_from.as_deref(), Some("old name.txt"));
    assert_eq!(entry.status, FileStatus::Renamed);
}

#[test]
fn unmerged_record_type_maps_to_modified_with_xy_preserved() {
    let raw = b"u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflicted.txt\0";
    let status = parse_work_status_v2(raw).expect("must parse");
    let entry = &status.entries[0];
    assert_eq!(entry.path, Path::new("conflicted.txt"));
    assert_eq!(entry.status, FileStatus::Modified);
    assert_eq!(entry.index_status, Some('U'));
    assert_eq!(entry.worktree_status, Some('U'));
}
