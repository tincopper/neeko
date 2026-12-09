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

// 两条取数路径的对拍只在 unix 跑（Windows 的 Local exec 是 `cmd /C`，跑不了 POSIX 脚本），
// 所以这两个 `use` 跟着消费者一起门控（`check_platform_imports`）。
#[cfg(unix)]
use crate::common::executor::factory::ExecTarget;
use crate::common::git::operations::info::get_git_branch_info_shell;
#[cfg(unix)]
use crate::common::git::operations::info::get_git_info_shell;
#[cfg(unix)]
use crate::common::testing::git_fixture;
#[cfg(unix)]
use std::path::Path;

/// 在 `dir` 里跑 git（夹具专用；生产路径一律走 transport）。
///
/// 委托 [`git_fixture`]：**密闭配置环境**（不读本机的 system / global gitconfig）。
/// 与两个对拍用例同条件门控 —— Windows 上它们不跑，这里不门控就会变成 dead_code。
#[cfg(unix)]
fn git(dir: &Path, args: &[&str]) {
    let _ = git_fixture(dir, args);
}

/// 建一个带 linked worktree、带 origin 的仓库（路径全由 `tempdir()` 派生，红线 13）。
#[cfg(unix)]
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

/// # 平台门控（红线 10：item 级）
///
/// 脚本路径经 **Local exec** 执行：POSIX 上是 `sh -c`，Windows 上是 `cmd /C`。
/// `cmd` 不认 `;` / `printf` —— 那个平台没有能跑 POSIX 脚本的 shell，它的契约是
/// 「拒绝」，由 `local_script_path_is_refused_without_a_posix_shell` 钉住。
#[cfg(unix)]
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

#[cfg(unix)]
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

/// 脚本里的块分隔符必须是 **POSIX 八进制**，而且从解析侧的 `BLOCK_SEPARATOR` 派生。
///
/// 为什么需要一条「只查字符串」的用例：`printf '\x1e'` 在 bash 下是对的，只有 dash
/// （Ubuntu 的 `/bin/sh`）会原样输出 4 个字符 —— 这个失效在 macOS 开发机上**不可能**观察到，
/// 只有 Linux CI 会红。把判据钉在脚本形状上，才能在本地就把回归拦住。
#[test]
fn repo_layout_script_emits_a_posix_octal_separator() {
    use crate::common::git::parsers::layout::BLOCK_SEPARATOR;

    let script = super::repo_layout_script();
    let expected = format!("printf '\\{:03o}'", u32::from(BLOCK_SEPARATOR));
    assert!(
        script.contains(&expected),
        "分隔符必须由 BLOCK_SEPARATOR 派生为 POSIX 八进制（期望 `{expected}`）：{script}"
    );
    assert!(
        !script.contains("\\x"),
        "`\\xHH` 是 bash 扩展：dash 会原样输出，脚本于是「成功」却没有分隔符：{script}"
    );
}

/// Windows 没有 POSIX shell（Local exec 是 `cmd /C`）：脚本路径必须**明确拒绝**。
///
/// 反例就是 v1.0.15 的 CI：`cmd` 不认 `;` / `printf`，脚本退化成一条错误命令，而退出码
/// 来自末尾的 `|| true` ⇒ 0，于是「成功」地返回一堆无法解析的输出。静默的成功比失败更难查。
#[cfg(windows)]
#[tokio::test]
async fn local_script_path_is_refused_without_a_posix_shell() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let work_dir = tmp.path().to_string_lossy().to_string();

    let shell = crate::common::testing::ShellLocalTransport;
    let err = get_git_branch_info_shell(&shell, &work_dir)
        .await
        .expect_err("Windows 没有 POSIX shell：脚本路径必须拒绝，而不是跑出半截输出");
    assert!(
        err.to_string().contains("POSIX shell"),
        "错误必须点明「缺 POSIX shell」，否则下次只能靠猜：{err}"
    );
}
