//! file_write：写入 / 新建文件的路径解析测试。
//!
//! 只测**不落盘**的解析层（`resolve_remote_write_path`）：WSL/Remote 的真实写入需要远端
//! 命令执行，属集成范畴。解析层正是本缺陷的落点，且完全可纯函数验证。

use crate::common::file::services::file_write::resolve_remote_write_path;
use crate::AppError;

const ROOT: &str = "/home/u/proj";

/// 回归锁定（本文件存在的原因）：编辑器 tab 存的是 canonical **绝对**路径。
///
/// 修前远端写入用裸 `format!("{base}/{path}")`，绝对路径被拼成
/// `/home/u/proj//home/u/proj/src/a.ts` —— 远端不存在的路径，保存必失败。
#[test]
fn absolute_path_is_used_as_is_without_doubling_the_root() {
    let resolved = resolve_remote_write_path(ROOT, "/home/u/proj/src/a.ts").unwrap();
    assert_eq!(resolved, "/home/u/proj/src/a.ts");
    assert!(
        !resolved.contains("//"),
        "绝对路径不得与根再次拼接（双斜杠 = 远端不存在的路径）: {resolved}"
    );
}

/// 相对路径仍按 POSIX 语义拼到根上，且与读侧 `join_remote_path` 同形。
#[test]
fn relative_path_is_joined_onto_the_root() {
    assert_eq!(
        resolve_remote_write_path(ROOT, "src/a.ts").unwrap(),
        "/home/u/proj/src/a.ts"
    );
    // 尾部斜杠 / 前导 ./ 归一（与读侧同一规则）
    assert_eq!(
        resolve_remote_write_path("/home/u/proj/", "./img/a.png").unwrap(),
        "/home/u/proj/img/a.png"
    );
    // 反斜杠来自 Windows 宿主，归一为正斜杠后再判
    assert_eq!(
        resolve_remote_write_path(ROOT, "src\\a.ts").unwrap(),
        "/home/u/proj/src/a.ts"
    );
}

/// 写入**不允许**逃出根目录：`join_remote_path` 对绝对路径原样透传（读侧需要它支持
/// 项目外只读打开），写入若直接复用就会把 `/etc/passwd` 落地。
///
/// Local 分支靠 `canonicalize` + `starts_with(root)` 拦住；远端没有 realpath 往返，
/// 这里用词法等价判据。
#[test]
fn absolute_path_outside_the_root_is_rejected() {
    for outside in ["/etc/passwd", "/home/u/proj2/a.ts", "/home/other/a.ts"] {
        let err = resolve_remote_write_path(ROOT, outside)
            .expect_err(&format!("越界写入必须被拒绝: {outside}"));
        assert!(
            matches!(err, AppError::File(ref m) if m.contains("outside root directory")),
            "越界应报范围错误（不是 NotFound，避免误诊为文件不存在）: {err:?}"
        );
    }
}

/// 路径段边界：`/home/u/proj2` 不能被 `/home/u/proj` 前缀放行。
#[test]
fn root_prefix_does_not_leak_to_sibling_directories() {
    assert!(resolve_remote_write_path(ROOT, "/home/u/proj2/a.ts").is_err());
    // 根本身（不带尾斜杠）是合法目标
    assert_eq!(resolve_remote_write_path(ROOT, ROOT).unwrap(), ROOT);
}

/// 相对路径的 `..` 仍拒绝（与 Local 分支同一口径）。
#[test]
fn relative_traversal_is_rejected() {
    for traversal in ["../evil.ts", "src/../../evil.ts", "a/../b.ts"] {
        let err = resolve_remote_write_path(ROOT, traversal)
            .expect_err(&format!("相对路径穿越必须被拒绝: {traversal}"));
        assert!(
            matches!(err, AppError::File(ref m) if m.contains("traversal")),
            "穿越应报 traversal 错误: {err:?}"
        );
    }
}

/// 根为空时无法锚定绝对路径 —— fail-closed，而不是把绝对路径当完整路径透传。
#[test]
fn empty_root_refuses_absolute_path() {
    assert!(resolve_remote_write_path("", "/etc/passwd").is_err());
    // 相对路径仍可用（调用方已给出完整路径的退化形态）
    assert_eq!(
        resolve_remote_write_path("", "rel/a.ts").unwrap(),
        "rel/a.ts"
    );
}
