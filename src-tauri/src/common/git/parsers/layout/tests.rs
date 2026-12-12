//! `RepoLayout` 解析器的测试。
//!
//! 全部是**纯函数**（吃构造好的字节）—— 不建仓库、不连远端：解析器的契约与传输方式无关，
//! 用真实仓库测反而会把「git 的输出形态」和「我们的解析规则」混在一起。

use super::*;
use crate::common::executor::factory::ExecTarget;
use crate::common::types::GitBranchRef;

/// WSL/SSH 的路径归一是**词法**的（不碰宿主 `std::path`），所以测试可以用远端 target。
fn remote_target() -> ExecTarget {
    ExecTarget::Remote {
        host: "example.invalid".to_string(),
        port: 22,
        username: "u".to_string(),
        auth: crate::common::connection::types::AuthMethod::Unset,
    }
}

// ── 分支 ref 来源保留（Local / shell 共用同一解析规则）──────────────────

#[test]
fn branch_ref_serde_preserves_namespace_and_name() {
    let local = GitBranchRef::Local {
        name: "feature/login".to_string(),
    };
    let remote = GitBranchRef::Remote {
        remote: "upstream".to_string(),
        name: "release/v2".to_string(),
    };

    assert_eq!(
        serde_json::to_value(local).expect("local branch serializes"),
        serde_json::json!({ "kind": "local", "name": "feature/login" })
    );
    assert_eq!(
        serde_json::to_value(remote).expect("remote branch serializes"),
        serde_json::json!({ "kind": "remote", "remote": "upstream", "name": "release/v2" })
    );
}

#[test]
fn local_nested_branch_remains_local() {
    let local = vec!["main".to_string(), "feature/login".to_string()];
    let remote = Vec::new();

    assert_eq!(
        merge_branch_refs(&local, &remote),
        vec![
            GitBranchRef::Local {
                name: "main".to_string(),
            },
            GitBranchRef::Local {
                name: "feature/login".to_string(),
            },
        ]
    );
}

#[test]
fn remote_branch_preserves_remote_and_nested_name() {
    let local = vec!["main".to_string()];
    let remote = vec![
        "origin/feature/login".to_string(),
        "upstream/release/v2".to_string(),
    ];

    assert_eq!(
        merge_branch_refs(&local, &remote),
        vec![
            GitBranchRef::Local {
                name: "main".to_string(),
            },
            GitBranchRef::Remote {
                remote: "origin".to_string(),
                name: "feature/login".to_string(),
            },
            GitBranchRef::Remote {
                remote: "upstream".to_string(),
                name: "release/v2".to_string(),
            },
        ]
    );
}

#[test]
fn remote_head_symrefs_are_skipped_without_dropping_nested_head_branch() {
    let local = Vec::new();
    let remote = vec![
        "origin/HEAD".to_string(),
        "origin/feature/HEAD".to_string(),
        "origin/dev".to_string(),
    ];

    let merged = merge_branch_refs(&local, &remote);
    assert_eq!(
        merged,
        vec![
            GitBranchRef::Remote {
                remote: "origin".to_string(),
                name: "feature/HEAD".to_string(),
            },
            GitBranchRef::Remote {
                remote: "origin".to_string(),
                name: "dev".to_string(),
            },
        ]
    );
}

#[test]
fn same_name_local_and_remote_refs_are_both_preserved() {
    let local = vec!["feature/x".to_string()];
    let remote = vec!["origin/feature/x".to_string()];

    assert_eq!(
        merge_branch_refs(&local, &remote),
        vec![
            GitBranchRef::Local {
                name: "feature/x".to_string(),
            },
            GitBranchRef::Remote {
                remote: "origin".to_string(),
                name: "feature/x".to_string(),
            },
        ]
    );
}

// ── for-each-ref 解析 ───────────────────────────────────────────────────

#[test]
fn for_each_ref_picks_current_branch_from_star_marker() {
    let block = " |refs/heads/feat\n*|refs/heads/main\n |refs/remotes/origin/main\n";
    let (current, branches) = parse_for_each_ref(block);
    assert_eq!(current, "main");
    assert_eq!(
        branches,
        vec![
            GitBranchRef::Local {
                name: "feat".to_string(),
            },
            GitBranchRef::Local {
                name: "main".to_string(),
            },
            GitBranchRef::Remote {
                remote: "origin".to_string(),
                name: "main".to_string(),
            },
        ]
    );
}

#[test]
fn for_each_ref_without_star_yields_head_placeholder() {
    // 空块（detached 时 for-each-ref 无 `*`）⇒ 归一成 "HEAD"
    let (current, branches) = parse_for_each_ref("");
    assert_eq!(current, "HEAD");
    assert!(branches.is_empty());
}

// ── worktree 解析 ───────────────────────────────────────────────────────

const WORKTREE_BLOCK: &str = "\
worktree /repo/main
HEAD aaa111
branch refs/heads/main

worktree /repo/linked
HEAD bbb222
branch refs/heads/feat

worktree /repo/detached
HEAD ccc333
detached
";

#[test]
fn main_worktree_is_excluded() {
    let raw = parse_worktree_porcelain(WORKTREE_BLOCK);
    assert_eq!(raw.len(), 2, "首项（主工作树）必须被剔除");
    assert!(raw.iter().all(|w| w.raw_path != "/repo/main"));
}

#[test]
fn worktree_branch_has_refs_heads_prefix_stripped() {
    let raw = parse_worktree_porcelain(WORKTREE_BLOCK);
    let linked = raw
        .iter()
        .find(|w| w.raw_path == "/repo/linked")
        .expect("linked worktree");
    assert_eq!(
        linked.branch, "feat",
        "前端 filterWorktreeBranches 用 wt.branch 做集合排除，带前缀永远排除不掉"
    );
    assert_eq!(
        linked.head, "bbb222",
        "HEAD 直接来自 porcelain，不需要额外 rev-parse"
    );
}

#[test]
fn detached_worktree_branch_is_normalized() {
    let raw = parse_worktree_porcelain(WORKTREE_BLOCK);
    let detached = raw
        .iter()
        .find(|w| w.raw_path == "/repo/detached")
        .expect("detached worktree");
    assert_eq!(detached.branch, "HEAD");
    assert_eq!(detached.head, "ccc333");
}

// ── 脚本整体解析（三块 + 分隔符）────────────────────────────────────────

#[test]
fn script_blocks_split_on_record_separator() {
    let script_output = format!(
        " |refs/heads/feat\n*|refs/heads/main\n |refs/remotes/origin/main\n{sep}\
         worktree /repo/main\nHEAD aaa\nbranch refs/heads/main\n\n\
         worktree /repo/linked\nHEAD bbb\nbranch refs/heads/feat\n{sep}\
         git@github.com:o/r.git\n",
        sep = BLOCK_SEPARATOR
    );
    let layout = parse_repo_layout_script(&script_output, &remote_target()).expect("must parse");
    assert_eq!(layout.current_branch, "main");
    assert_eq!(
        layout.branches,
        vec![
            GitBranchRef::Local {
                name: "feat".to_string(),
            },
            GitBranchRef::Local {
                name: "main".to_string(),
            },
            GitBranchRef::Remote {
                remote: "origin".to_string(),
                name: "main".to_string(),
            },
        ]
    );
    assert_eq!(layout.worktrees.len(), 1);
    assert_eq!(layout.provider, GitProvider::GitHub);
}

#[test]
fn missing_remote_url_yields_unknown_provider() {
    let script_output = format!(
        "*|refs/heads/main\n{sep}worktree /r\nHEAD a\nbranch refs/heads/main\n",
        sep = BLOCK_SEPARATOR
    );
    let layout = parse_repo_layout_script(&script_output, &remote_target()).expect("must parse");
    assert_eq!(layout.provider, GitProvider::Unknown);
}

#[test]
fn output_without_separator_is_not_this_format() {
    assert!(parse_repo_layout_script("random garbage", &remote_target()).is_none());
}
