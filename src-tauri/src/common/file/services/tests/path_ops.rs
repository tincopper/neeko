//! path_ops：目录创建 / 删除 / 重命名测试。

use super::{block_on, temp_root};
use crate::common::executor::factory::ExecTarget;
use crate::common::file::services::{create_directory, delete_path, plan_rename, rename_path};
use crate::AppError;
use std::fs;

#[test]
fn create_directory_creates_nested_dirs() {
    let root = temp_root("create_dir");
    let base = root.to_str().unwrap();
    block_on(create_directory(&ExecTarget::Local, base, "a/b/c")).unwrap();
    assert!(root.join("a/b/c").is_dir());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn create_directory_rejects_empty_and_traversal() {
    let root = temp_root("create_dir_invalid");
    let base = root.to_str().unwrap();
    assert!(block_on(create_directory(&ExecTarget::Local, base, "")).is_err());
    assert!(block_on(create_directory(&ExecTarget::Local, base, "../evil")).is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn create_directory_rejects_absolute_and_backslash_traversal() {
    let root = temp_root("create_dir_abs");
    let base = root.to_str().unwrap();
    assert!(block_on(create_directory(
        &ExecTarget::Local,
        base,
        "/tmp/neeko_evil"
    ))
    .is_err());
    assert!(block_on(create_directory(&ExecTarget::Local, base, "..\\..\\evil")).is_err());
    assert!(block_on(create_directory(
        &ExecTarget::Local,
        base,
        "sub\\..\\..\\evil"
    ))
    .is_err());
    // 正常相对路径仍可创建
    block_on(create_directory(&ExecTarget::Local, base, "good/sub")).unwrap();
    assert!(root.join("good/sub").is_dir());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delete_path_removes_file() {
    let root = temp_root("delete_file");
    let base = root.to_str().unwrap();
    fs::write(root.join("a.txt"), "content").unwrap();
    block_on(delete_path(&ExecTarget::Local, base, "a.txt")).unwrap();
    assert!(!root.join("a.txt").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delete_path_removes_nested_directory() {
    let root = temp_root("delete_dir");
    let base = root.to_str().unwrap();
    fs::create_dir_all(root.join("sub/deep")).unwrap();
    fs::write(root.join("sub/deep/x.txt"), "x").unwrap();
    block_on(delete_path(&ExecTarget::Local, base, "sub")).unwrap();
    assert!(!root.join("sub").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delete_path_rejects_traversal_and_root() {
    let root = temp_root("delete_invalid");
    let base = root.to_str().unwrap();
    assert!(block_on(delete_path(&ExecTarget::Local, base, "../evil")).is_err());
    assert!(block_on(delete_path(&ExecTarget::Local, base, ".")).is_err());
    assert!(block_on(delete_path(&ExecTarget::Local, base, "/")).is_err());
    assert!(block_on(delete_path(&ExecTarget::Local, base, "")).is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delete_path_rejects_absolute_and_backslash_traversal() {
    let root = temp_root("delete_abs");
    let base = root.to_str().unwrap();
    fs::write(root.join("ok.txt"), "x").unwrap();
    // 绝对路径（根外）应被拒绝
    assert!(block_on(delete_path(&ExecTarget::Local, base, "/etc")).is_err());
    // Windows 风格反斜杠穿越应被拒绝
    assert!(block_on(delete_path(&ExecTarget::Local, base, "..\\..\\evil")).is_err());
    assert!(block_on(delete_path(&ExecTarget::Local, base, "sub\\..\\..\\evil")).is_err());
    // 根内文件仍可正常删除
    block_on(delete_path(&ExecTarget::Local, base, "ok.txt")).unwrap();
    assert!(!root.join("ok.txt").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn delete_path_missing_file_returns_not_found() {
    let root = temp_root("delete_missing");
    let base = root.to_str().unwrap();
    let err = block_on(delete_path(&ExecTarget::Local, base, "nope.txt")).unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rename_path_renames_file_and_dir() {
    let root = temp_root("rename_ok");
    let base = root.to_str().unwrap();
    fs::create_dir_all(root.join("sub")).unwrap();
    fs::write(root.join("sub/a.txt"), "x").unwrap();
    block_on(rename_path(&ExecTarget::Local, base, "sub/a.txt", "b.txt")).unwrap();
    assert!(!root.join("sub/a.txt").exists());
    assert_eq!(fs::read_to_string(root.join("sub/b.txt")).unwrap(), "x");
    // 目录重命名
    fs::create_dir_all(root.join("sub/inner")).unwrap();
    block_on(rename_path(&ExecTarget::Local, base, "sub/inner", "inner2")).unwrap();
    assert!(!root.join("sub/inner").exists());
    assert!(root.join("sub/inner2").is_dir());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rename_path_rejects_invalid_names_and_traversal() {
    let root = temp_root("rename_invalid");
    let base = root.to_str().unwrap();
    fs::write(root.join("a.txt"), "x").unwrap();
    // 新名含分隔符/穿越/空 → 拒绝
    assert!(block_on(rename_path(&ExecTarget::Local, base, "a.txt", "b/c.txt")).is_err());
    assert!(block_on(rename_path(&ExecTarget::Local, base, "a.txt", "../evil")).is_err());
    assert!(block_on(rename_path(&ExecTarget::Local, base, "a.txt", "")).is_err());
    // 旧路径穿越/绝对路径 → 拒绝
    assert!(block_on(rename_path(&ExecTarget::Local, base, "../evil", "x")).is_err());
    assert!(block_on(rename_path(&ExecTarget::Local, base, "/etc", "x")).is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn rename_path_missing_source_returns_not_found() {
    let root = temp_root("rename_missing");
    let base = root.to_str().unwrap();
    let err = block_on(rename_path(&ExecTarget::Local, base, "nope.txt", "x.txt")).unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)));
    let _ = fs::remove_dir_all(&root);
}

// ── 普通 Rename 的目标冲突语义（VS Code：目标存在即失败，绝不覆盖）──────────

/// 目标**文件**已存在 → `Conflict`，且两侧内容都原样保留。
///
/// 变异验证：删掉 `symlink_metadata` 检查 ⇒ Unix 上 `std::fs::rename` 静默覆盖
/// 目标（内容变成源文件的内容），本用例立刻变红。
#[test]
fn rename_path_conflicts_when_target_file_exists() {
    let root = temp_root("rename_conflict_file");
    let base = root.to_str().unwrap();
    fs::write(root.join("a.txt"), "source").unwrap();
    fs::write(root.join("b.txt"), "target").unwrap();

    let err = block_on(rename_path(&ExecTarget::Local, base, "a.txt", "b.txt")).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "got {err:?}");
    assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "source");
    assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "target");
    let _ = fs::remove_dir_all(&root);
}

/// 目标**目录**已存在同样是冲突（目录不能被"合并"）。
#[test]
fn rename_path_conflicts_when_target_directory_exists() {
    let root = temp_root("rename_conflict_dir");
    let base = root.to_str().unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("dst/keep")).unwrap();
    fs::write(root.join("src/x.txt"), "x").unwrap();

    let err = block_on(rename_path(&ExecTarget::Local, base, "src", "dst")).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "got {err:?}");
    assert!(root.join("src/x.txt").exists(), "源目录必须原样保留");
    assert!(root.join("dst/keep").is_dir(), "目标目录必须原样保留");
    let _ = fs::remove_dir_all(&root);
}

/// dangling symlink 也算"被占用"：`Path::exists()` 对它返回 `false`，
/// 因此判定必须走 `symlink_metadata`，否则改名会静默覆盖这个链接。
#[cfg(unix)]
#[test]
fn rename_path_conflicts_with_dangling_symlink_on_unix() {
    let root = temp_root("rename_conflict_dangling");
    let base = root.to_str().unwrap();
    fs::write(root.join("a.txt"), "source").unwrap();
    std::os::unix::fs::symlink(root.join("missing-target"), root.join("b.txt")).expect("symlink");
    assert!(
        !root.join("b.txt").exists(),
        "dangling：exists() 必须是 false"
    );

    let err = block_on(rename_path(&ExecTarget::Local, base, "a.txt", "b.txt")).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "got {err:?}");
    assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(), "source");
    assert!(
        fs::symlink_metadata(root.join("b.txt")).is_ok(),
        "dangling symlink 必须原样保留"
    );
    let _ = fs::remove_dir_all(&root);
}

// ── Rename 计划（校验 + 目录探测的单一入口）────────────────────────────────

/// 新相对路径 = 旧路径的父目录 + 纯名字；文件不是目录。
#[test]
fn plan_rename_keeps_parent_and_reports_file() {
    let root = temp_root("plan_rename_file");
    let base = root.to_str().unwrap();
    fs::create_dir_all(root.join("sub")).unwrap();
    fs::write(root.join("sub/a.txt"), "x").unwrap();

    let plan = block_on(plan_rename(&ExecTarget::Local, base, "sub/a.txt", "b.txt")).unwrap();
    assert_eq!(plan.new_relative_path, "sub/b.txt");
    assert!(!plan.was_dir);
    let _ = fs::remove_dir_all(&root);
}

/// 目录（含指向目录的符号链接）→ `was_dir = true`：断点迁移必须递归。
#[test]
fn plan_rename_reports_directory() {
    let root = temp_root("plan_rename_dir");
    let base = root.to_str().unwrap();
    fs::create_dir_all(root.join("pkg/inner")).unwrap();

    let plan = block_on(plan_rename(&ExecTarget::Local, base, "pkg", "pkg2")).unwrap();
    assert_eq!(plan.new_relative_path, "pkg2");
    assert!(plan.was_dir);
    let _ = fs::remove_dir_all(&root);
}

/// 不存在的源：仍算出新路径、按文件处理（真实错误由 `rename_path` 的 NotFound 给出）。
#[test]
fn plan_rename_tolerates_missing_source() {
    let root = temp_root("plan_rename_missing");
    let base = root.to_str().unwrap();

    let plan = block_on(plan_rename(&ExecTarget::Local, base, "gone.txt", "x.txt")).unwrap();
    assert_eq!(plan.new_relative_path, "x.txt");
    assert!(!plan.was_dir);
    let _ = fs::remove_dir_all(&root);
}

/// 校验规则不因新增入口而放宽（穿越 / 分隔符 / 空名字）。
#[test]
fn plan_rename_rejects_invalid_names_and_traversal() {
    let root = temp_root("plan_rename_invalid");
    let base = root.to_str().unwrap();
    fs::write(root.join("a.txt"), "x").unwrap();

    assert!(block_on(plan_rename(&ExecTarget::Local, base, "a.txt", "b/c.txt")).is_err());
    assert!(block_on(plan_rename(&ExecTarget::Local, base, "a.txt", "..")).is_err());
    assert!(block_on(plan_rename(&ExecTarget::Local, base, "a.txt", "")).is_err());
    assert!(block_on(plan_rename(&ExecTarget::Local, base, "../evil", "x")).is_err());
    assert!(block_on(plan_rename(&ExecTarget::Local, base, "/etc", "x")).is_err());
    let _ = fs::remove_dir_all(&root);
}
