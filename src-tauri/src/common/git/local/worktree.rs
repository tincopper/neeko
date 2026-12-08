#![allow(unused_imports, missing_docs)]
use super::run_cmd_local;
use crate::common::executor::factory::ExecTarget;
use crate::common::git::checkout_path::CheckoutPath;
use crate::project::types::Worktree;
use git2::Repository;

/// linked worktree 清单（Local）。**本函数是 Local 侧清单的唯一产出点。**
///
/// # 为什么走 `git worktree list --porcelain` 而不是 libgit2
///
/// porcelain 的每条记录**已经包含** `HEAD <sha>` 与 `branch refs/heads/<name>`，
/// 一条命令就能产出全部字段。改造前这里用 libgit2 枚举 worktree，再对**每个** worktree
/// 跑 `rev-parse --abbrev-ref HEAD` + `rev-parse HEAD` —— N 个 worktree = 1 + 2N 条命令，
/// 而那两个值就在 `worktree list` 的输出里。那是把已知数据重新计算一遍。
///
/// 解析（含 `refs/heads/` 剥前缀、主工作树剔除、detached 归一）走
/// [`crate::common::git::parsers::layout`]，与远端脚本路径**共用同一份规则**。
///
/// # 路径即身份（红线 12）
///
/// 返回值会被前端拼成 `WorkspaceKey`，必须与后端 `WorkspaceRef::key()` 逐字同形 ——
/// 因此对外字段取 [`CheckoutPath::identity`]（平台无关字母表）。归一在
/// [`crate::common::git::parsers::layout::normalize_worktrees`] 单点完成，本函数不自己转。
///
/// 归一失败的条目不进清单：宁可缺一项，也不对外产出第二种身份表示。
///
/// **调用方必须已在阻塞池内**：`CheckoutPath::resolve` 对 Local 走 `canonicalize`
/// （阻塞 fs，红线 3）。
pub(crate) fn get_worktrees(repo: &Repository) -> Vec<Worktree> {
    // 仓库根：worktree list 必须在主仓或任一 linked worktree 里执行，两者输出一致。
    let Some(work_dir) = repo.workdir().and_then(|p| p.to_str()) else {
        log::warn!("[git] worktree list unavailable: repository has no UTF-8 workdir");
        return Vec::new();
    };

    let output = match run_cmd_local(
        None,
        "git",
        &["-C", work_dir, "worktree", "list", "--porcelain"],
    ) {
        Ok(output) if output.exit_code == 0 => output,
        Ok(output) => {
            log::warn!(
                "[git] worktree list failed in `{work_dir}`: exit={} stderr={}",
                output.exit_code,
                String::from_utf8_lossy(&output.stderr).trim()
            );
            return Vec::new();
        }
        Err(e) => {
            log::warn!("[git] worktree list failed to spawn in `{work_dir}`: {e}");
            return Vec::new();
        }
    };

    let raw = crate::common::git::parsers::layout::parse_worktree_porcelain(
        &String::from_utf8_lossy(&output.stdout),
    );
    crate::common::git::parsers::layout::normalize_worktrees(&ExecTarget::Local, raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::exec::collect_blocking;
    use std::path::Path;

    /// 在 `dir` 下跑一条 git 命令（走 `core::exec` 统一接口，红线 1）。
    fn git_in(dir: &Path, args: &[&str]) -> String {
        let dir = dir.to_string_lossy().to_string();
        let mut full = vec!["-C", dir.as_str()];
        full.extend_from_slice(args);
        let output = collect_blocking(&ExecTarget::Local, "git", &full).expect("spawn git");
        assert_eq!(
            output.exit_code,
            0,
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    /// 真实 linked worktree 夹具：主仓（1 次提交）+ `git worktree add` 的第二工作树。
    /// 路径全由 `tempdir()` 派生（红线 13）。
    fn repo_with_worktree(tmp: &Path) -> (Repository, std::path::PathBuf, std::path::PathBuf) {
        let main = tmp.join("repo");
        std::fs::create_dir_all(&main).expect("create main repo dir");
        let repo = Repository::init(&main).expect("init git repo");
        let sig = git2::Signature::now("Test", "test@test.com").expect("signature");
        std::fs::write(main.join("README.md"), "# Test\n").expect("write README");
        {
            let mut index = repo.index().expect("index");
            index.add_path(Path::new("README.md")).expect("add README");
            index.write().expect("write index");
            let tree = repo
                .find_tree(index.write_tree().expect("write tree"))
                .expect("find tree");
            repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
                .expect("initial commit");
        }
        let worktree = tmp.join("repo-wt");
        git_in(
            &main,
            &[
                "worktree",
                "add",
                "-b",
                "feature",
                &worktree.to_string_lossy(),
            ],
        );
        (repo, main, worktree)
    }

    /// **清单路径 ≡ `WorkspaceRef` 身份形态**（前端按清单拼 `WorkspaceKey` 所依赖的契约）。
    ///
    /// 断言的是「同一目录的另一种写法（尾分隔符 + `.` 成分）经身份入口解析后与清单逐字相同」。
    /// 实测 libgit2 今天已返回 realpath 形态，故本用例当前不会由红转绿；它的价值是钉住
    /// **产出侧**的归一义务，让换实现（或换到 `git worktree list --porcelain`）时若丢掉
    /// 归一，CI 立刻红 —— 而不是等到「侧栏 chip 空白 / 激活态反复回落主仓」在现场出现。
    ///
    /// 第二条断言刻意比对**对象**而不是字符串形态：形态是平台细节（Windows `\\?\` /
    /// 分隔符），比对字符串就是在断言平台（红线 13 的同族陷阱）。
    #[test]
    fn listed_worktree_paths_are_canonical_workspace_ref_identity() {
        let tmp = tempfile::tempdir().unwrap();
        let (repo, main, worktree) = repo_with_worktree(tmp.path());

        let list = get_worktrees(&repo);
        assert_eq!(list.len(), 1, "夹具必须产出恰好一个 linked worktree");
        assert_eq!(list[0].branch, "feature");

        // 同一目录的另一种写法（尾分隔符 + `.` 成分）经身份入口解析 ⇒ 必须与清单逐字相同
        let other_form = format!("{}/./", worktree.to_string_lossy());
        let identity = crate::common::git::WorkspaceRef::resolve(
            "p1",
            &main.to_string_lossy(),
            Some(&other_form),
            &ExecTarget::Local,
        )
        .expect("identity must resolve");
        assert_eq!(
            list[0].path,
            identity
                .worktree_path()
                .expect("linked checkout has a path"),
            "清单路径与 WorkspaceRef 身份必须同形（否则前端 key 与快照 key 分叉）"
        );
        assert_eq!(
            std::fs::canonicalize(&list[0].path).expect("identity must be a usable path"),
            worktree
                .canonicalize()
                .expect("canonicalize fixture worktree"),
            "清单路径必须指向该工作树（同对象，而不是同字符串）"
        );
    }
}
