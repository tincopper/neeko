//! **两条取数路径的对拍**：同一个仓库，Local 走 git2、远端走合并脚本，必须产出相同的
//! `RepoLayout`。
//!
//! # 为什么这是必需的护栏
//!
//! `load_repo_layout` 有两条实现（`ExecTarget::Local` → git2；WSL/SSH → 一条脚本），
//! 二者必须给出同一份结构。分开测试各自「看起来对」是不够的：分支去重、`refs/heads/`
//! 剥前缀、主工作树剔除、detached 归一 —— 任何一条规则只在一侧改对，另一侧就静默分叉，
//! 而症状是「本地项目侧栏正常、远程项目缺分支」这种只在特定环境出现的缺陷。
//!
//! 这里用**真实的本地 git 仓库**同时跑两条路径：脚本路径通过
//! `ShellLocalTransport`（`open_repo_async` 恒 `None` → 强制走脚本）在本机执行同一段
//! shell，因此断言的是「两条取数路径一致」，而不是「某一条看起来对」。

use crate::common::executor::factory::ExecTarget;
use crate::common::git::operations::info::{get_git_branch_info_shell, get_git_info_shell};
use std::path::Path;

/// 在 `dir` 里跑 git（夹具专用；生产路径一律走 transport）。
fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .args(["-C", dir.to_str().expect("tempdir path is UTF-8")])
        .args(args)
        .output()
        .expect("git should be available");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// 建一个带 linked worktree、带 origin 的仓库（路径全由 `tempdir()` 派生，红线 13）。
fn repo_with_worktree_and_remote(tmp: &Path) -> std::path::PathBuf {
    let main = tmp.join("repo");
    std::fs::create_dir_all(&main).expect("create repo dir");
    git(&main, &["init", "-q", "-b", "main", "."]);
    git(&main, &["config", "user.email", "t@example.com"]);
    git(&main, &["config", "user.name", "tester"]);
    // 确定性换行（红线 11）
    git(&main, &["config", "core.autocrlf", "false"]);
    std::fs::write(main.join(".gitattributes"), "* -text\n").expect("write gitattributes");
    std::fs::write(main.join("README.md"), "# repo\n").expect("write readme");
    git(&main, &["add", "-A"]);
    git(&main, &["commit", "-qm", "init"]);

    // 一个本地分支 + 一个「远程跟踪」分支（不真的连远端：直接建 ref）
    git(&main, &["branch", "local-only"]);
    let head = {
        let out = std::process::Command::new("git")
            .args(["-C", main.to_str().expect("utf8"), "rev-parse", "HEAD"])
            .output()
            .expect("git rev-parse");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    git(&main, &["update-ref", "refs/remotes/origin/main", &head]);
    git(
        &main,
        &["update-ref", "refs/remotes/origin/remote-only", &head],
    );
    git(
        &main,
        &["remote", "add", "origin", "https://github.com/o/r.git"],
    );

    // linked worktree
    let wt = tmp.join("linked");
    git(
        &main,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "feature",
            wt.to_str().expect("utf8"),
        ],
    );
    main
}

#[tokio::test]
async fn local_git2_and_script_paths_produce_the_same_layout() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let main = repo_with_worktree_and_remote(tmp.path());
    let work_dir = main.to_string_lossy().to_string();

    // 路径 A：Local → git2
    let via_git2 = get_git_branch_info_shell(&ExecTarget::Local, &work_dir)
        .await
        .expect("git2 path must succeed");

    // 路径 B：脚本（ShellLocalTransport 让 open_repo_async 恒 None ⇒ 强制走脚本分支）
    let shell = crate::common::testing::ShellLocalTransport;
    let via_script = get_git_branch_info_shell(&shell, &work_dir)
        .await
        .expect("script path must succeed");

    assert_eq!(
        via_git2.current_branch, via_script.current_branch,
        "两条路径的当前分支必须一致"
    );
    assert_eq!(
        via_git2.branches, via_script.branches,
        "两条路径的分支清单必须逐字一致（含去重规则）"
    );
    assert_eq!(
        via_git2.worktrees.len(),
        via_script.worktrees.len(),
        "两条路径的 worktree 数量必须一致"
    );
    for (a, b) in via_git2.worktrees.iter().zip(via_script.worktrees.iter()) {
        assert_eq!(a.path, b.path, "worktree 路径身份必须一致");
        assert_eq!(
            a.branch, b.branch,
            "worktree 分支名必须一致（含 refs/heads 剥前缀）"
        );
        assert_eq!(a.head, b.head, "worktree HEAD 必须一致");
    }
}

#[tokio::test]
async fn both_paths_agree_on_provider() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let main = repo_with_worktree_and_remote(tmp.path());
    let work_dir = main.to_string_lossy().to_string();

    let via_git2 = get_git_info_shell(&ExecTarget::Local, &work_dir)
        .await
        .expect("git2 path");
    let shell = crate::common::testing::ShellLocalTransport;
    let via_script = get_git_info_shell(&shell, &work_dir)
        .await
        .expect("script path");

    assert_eq!(via_git2.git_provider, via_script.git_provider);
    assert_eq!(
        via_git2.branches, via_script.branches,
        "分支清单（含 origin/x → x 去重）两条路径必须一致"
    );
}
