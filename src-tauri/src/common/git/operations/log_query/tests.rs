//! Tests for the git log panel query layer (pure arg builders + real-git operations).

use super::*;
use crate::common::executor::factory::ExecTarget;
use crate::common::git::transport::GitTransport;
use crate::common::types::{CommitLogQuery, GitRefEntry};

fn q() -> CommitLogQuery {
    CommitLogQuery {
        limit: 50,
        ..Default::default()
    }
}

fn tempdir() -> tempfile::TempDir {
    tempfile::tempdir().expect("tempdir")
}

async fn git_local(path: &str, args: &[&str]) -> crate::common::executor::ExecOutput {
    crate::common::testing::exec_git_fixture(std::path::Path::new(path), args).await
}

async fn git_ok(path: &str, args: &[&str]) {
    let out = git_local(path, args).await;
    assert!(
        out.exit_code == 0,
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Repo with 4 commits on `main` plus a `side` branch commit not reachable from `main`,
/// an annotated-less tag (`v1.0.0`), and a fake remote-tracking ref.
async fn seeded_repo() -> (tempfile::TempDir, String) {
    let dir = tempdir();
    let path = dir.path().to_string_lossy().to_string();
    git_ok(&path, &["init", "-q", "-b", "main"]).await;
    git_ok(&path, &["config", "user.email", "a@example.test"]).await;
    git_ok(&path, &["config", "user.name", "Alice"]).await;
    git_ok(&path, &["config", "core.autocrlf", "false"]).await;
    std::fs::write(dir.path().join(".gitattributes"), "* -text\n").expect("write attributes");
    std::fs::write(dir.path().join("a.txt"), "one\n").expect("write a");
    std::fs::create_dir_all(dir.path().join("src")).expect("mkdir src");
    std::fs::write(dir.path().join("src/lib.txt"), "lib\n").expect("write src/lib");
    git_ok(&path, &["add", "-A"]).await;
    git_ok(&path, &["commit", "-qm", "feat: first commit"]).await;

    std::fs::write(dir.path().join("b.txt"), "two\n").expect("write b");
    git_ok(&path, &["add", "-A"]).await;
    git_ok(&path, &["commit", "-qm", "fix: second commit"]).await;

    git_ok(&path, &["config", "user.name", "Bob"]).await;
    git_ok(&path, &["config", "user.email", "b@example.test"]).await;
    std::fs::write(dir.path().join("a.txt"), "one\nthree\n").expect("write a2");
    git_ok(&path, &["add", "-A"]).await;
    git_ok(&path, &["commit", "-qm", "docs: third commit"]).await;

    git_ok(&path, &["checkout", "-qb", "side"]).await;
    std::fs::write(dir.path().join("side.txt"), "side\n").expect("write side");
    git_ok(&path, &["add", "-A"]).await;
    git_ok(&path, &["commit", "-qm", "chore: side only"]).await;
    git_ok(&path, &["checkout", "-q", "main"]).await;

    git_ok(&path, &["tag", "v1.0.0"]).await;
    let head = String::from_utf8_lossy(&git_local(&path, &["rev-parse", "HEAD"]).await.stdout)
        .trim()
        .to_string();
    git_ok(&path, &["update-ref", "refs/remotes/origin/main", &head]).await;
    git_ok(&path, &["update-ref", "refs/remotes/origin/HEAD", &head]).await;
    (dir, path)
}

// ── pure argument builders ─────────────────────────────────────────────────

#[test]
fn default_query_builds_minimal_log_args() {
    let args = build_log_args(&q()).expect("default args");
    assert_eq!(
        args[..4],
        ["log", LOG_FORMAT, "--decorate=full", "--topo-order"]
    );
    assert_eq!(
        &args[4..],
        ["-n", "50", "HEAD"],
        "default query must only carry -n 50 HEAD"
    );
}

#[test]
fn filter_args_appear_in_stable_order_with_path_after_double_dash() {
    let mut query = q();
    query.revision = Some("side".to_string());
    query.search = Some("second commit".to_string());
    query.author = Some("Alice".to_string());
    query.since = Some("2026-01-01T00:00:00Z".to_string());
    query.until = Some("2026-12-31T00:00:00Z".to_string());
    query.path = Some("src/main.rs".to_string());
    query.skip = 10;
    query.limit = 20;

    let args = build_log_args(&query).expect("filtered args");
    let pos = |needle: &str| {
        args.iter()
            .position(|a| a == needle)
            .unwrap_or_else(|| panic!("missing arg {needle} in {args:?}"))
    };
    let grep = pos("--grep=second commit");
    let fixed = pos("--fixed-strings");
    let icase = pos("--regexp-ignore-case");
    let author = pos("--author=Alice");
    let since = pos("--since=2026-01-01T00:00:00Z");
    let until = pos("--until=2026-12-31T00:00:00Z");
    let n_flag = pos("-n");
    let limit = pos("20");
    let skip = pos("--skip=10");
    let revision = pos("side");
    let dashdash = pos("--");
    let path = pos("src/main.rs");

    assert!(grep < fixed && fixed < icase);
    assert!(icase < author && author < since && since < until);
    assert!(until < n_flag && n_flag < limit && limit < skip);
    assert!(skip < revision && revision < dashdash && dashdash < path);
}

#[test]
fn count_args_reuse_filters_without_pagination() {
    let mut query = q();
    query.search = Some("fix".to_string());
    query.author = Some("Bob".to_string());
    query.path = Some("a.txt".to_string());
    query.skip = 40;
    let args = build_count_args(&query).expect("count args");
    assert_eq!(&args[..2], ["rev-list", "--count"]);
    assert!(args.contains(&"--grep=fix".to_string()));
    assert!(args.contains(&"--author=Bob".to_string()));
    assert!(!args.iter().any(|a| a == "-n" || a.starts_with("--skip")));
    let dashdash = args.iter().position(|a| a == "--").expect("-- present");
    assert_eq!(args[dashdash + 1], "a.txt");
}

#[test]
fn limit_is_clamped_to_page_bounds() {
    let mut query = q();
    query.limit = 0;
    let args = build_log_args(&query).expect("limit 0");
    let n = args.iter().position(|a| a == "-n").expect("-n");
    assert_eq!(args[n + 1], "1");

    query.limit = 1000;
    let args = build_log_args(&query).expect("limit 1000");
    let n = args.iter().position(|a| a == "-n").expect("-n");
    assert_eq!(args[n + 1], MAX_LOG_PAGE_SIZE.to_string());
}

#[test]
fn ref_scope_builds_branch_scope_flags() {
    for (scope, flag) in [
        ("all", "--all"),
        ("local", "--branches"),
        ("remote", "--remotes"),
    ] {
        let mut query = q();
        query.ref_scope = Some(scope.to_string());
        let args = build_log_args(&query).expect("scope log args");
        assert_eq!(args.last().map(String::as_str), Some(flag));
        let count_args = build_count_args(&query).expect("scope count args");
        assert_eq!(count_args.last().map(String::as_str), Some(flag));
    }
}

#[test]
fn invalid_or_conflicting_ref_scope_is_rejected() {
    let mut query = q();
    query.ref_scope = Some("tags".to_string());
    assert!(build_log_args(&query).is_err());

    let mut conflict = q();
    conflict.ref_scope = Some("all".to_string());
    conflict.revision = Some("main".to_string());
    assert!(build_log_args(&conflict).is_err());
}

#[test]
fn invalid_revision_is_rejected() {
    for rev in ["-x", "--all", "main\nnext", "main branch"] {
        let mut query = q();
        query.revision = Some(rev.to_string());
        assert!(
            build_log_args(&query).is_err(),
            "revision {rev:?} must be rejected"
        );
    }
}

#[test]
fn control_characters_are_rejected_in_text_filters() {
    for field in ["search", "author", "since", "until"] {
        let mut query = q();
        match field {
            "search" => query.search = Some("bad\nvalue".to_string()),
            "author" => query.author = Some("bad\0value".to_string()),
            "since" => query.since = Some("2026-01-01\r".to_string()),
            _ => query.until = Some("2026-01-01\n".to_string()),
        }
        assert!(build_log_args(&query).is_err(), "{field} control char");
    }
}

#[test]
fn illegal_relative_path_is_rejected() {
    for path in ["/etc/passwd", "../outside.txt", "a/../../b", "C:\\Windows"] {
        let mut query = q();
        query.path = Some(path.to_string());
        assert!(
            build_log_args(&query).is_err(),
            "path {path:?} must be rejected"
        );
    }
}

#[test]
fn empty_filters_collapse_to_none() {
    let mut query = q();
    query.revision = Some("  ".to_string());
    query.search = Some("  ".to_string());
    query.author = Some(String::new());
    query.path = Some("  ".to_string());
    let args = build_log_args(&query).expect("empty filters");
    assert_eq!(args.last().map(String::as_str), Some("HEAD"));
    assert!(!args
        .iter()
        .any(|a| a.starts_with("--grep") || a.starts_with("--author")));
}

#[test]
fn hex_search_detection_requires_4_to_40_hex_chars() {
    assert!(is_hex_search("fbb2bc3"));
    assert!(!is_hex_search("release"));
    assert!(!is_hex_search("abc"));
    let forty = "a".repeat(40);
    assert!(is_hex_search(&forty));
    assert!(!is_hex_search(&"a".repeat(41)));
    assert!(is_hex_search("ABCD1234"));
}

// ── parsers ────────────────────────────────────────────────────────────────

#[test]
fn ref_tree_parser_groups_filters_and_sorts() {
    let refs = concat!(
        "refs/heads/main\0main\0111\0origin/main\n",
        "refs/heads/feature/x\0feature/x\0222\0\n",
        "refs/remotes/origin/main\0origin/main\0111\0\n",
        "refs/remotes/origin/HEAD\0origin/HEAD\0111\0\n",
        "refs/tags/v2.0.0\0v2.0.0\0333\0\n",
        "refs/tags/v1.0.0\0v1.0.0\0333\0\n",
    );
    let tree = parse_ref_tree(refs, "main\n");
    assert_eq!(tree.current_branch.as_deref(), Some("main"));
    let names = |v: &[GitRefEntry]| v.iter().map(|e| e.name.clone()).collect::<Vec<_>>();
    assert_eq!(names(&tree.locals), ["feature/x", "main"]);
    assert_eq!(names(&tree.remotes), ["origin/main"]);
    assert_eq!(names(&tree.tags), ["v2.0.0", "v1.0.0"]);
    assert_eq!(tree.locals[1].kind, "local");
    assert_eq!(tree.locals[1].target_hash, "111");
    assert_eq!(tree.locals[1].upstream.as_deref(), Some("origin/main"));
    assert_eq!(tree.locals[0].upstream, None);
    assert_eq!(tree.remotes[0].upstream, None);
}

#[test]
fn ref_tree_parser_detached_head_is_none() {
    let tree = parse_ref_tree("", "\n");
    assert_eq!(tree.current_branch, None);
    assert!(tree.locals.is_empty());
}

#[test]
fn commit_branches_parser_dedupes_and_drops_head_markers() {
    let parsed = parse_commit_branches("main\norigin/main\norigin/HEAD\nHEAD\nmain\n\n");
    assert_eq!(parsed, ["main", "origin/main"]);
}

// ── operations (real git in temp repo) ─────────────────────────────────────

#[tokio::test]
async fn query_filters_by_author_grep_path_and_revision() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;

    let mut by_author = q();
    by_author.author = Some("Alice".to_string());
    let page = query_commit_log(&transport, &path, &by_author)
        .await
        .expect("author filter");
    assert_eq!(page.total, 2);
    assert!(page.commits.iter().all(|c| c.author == "Alice"));

    let mut by_grep = q();
    by_grep.search = Some("third".to_string());
    let page = query_commit_log(&transport, &path, &by_grep)
        .await
        .expect("grep filter");
    assert_eq!(page.total, 1);
    assert_eq!(page.commits[0].message, "docs: third commit");

    let mut by_path = q();
    by_path.path = Some("b.txt".to_string());
    let page = query_commit_log(&transport, &path, &by_path)
        .await
        .expect("path filter");
    assert_eq!(page.total, 1);
    assert_eq!(page.commits[0].message, "fix: second commit");

    let mut on_side = q();
    on_side.revision = Some("side".to_string());
    let page = query_commit_log(&transport, &path, &on_side)
        .await
        .expect("revision filter");
    // `side` branched off `main`, so its history includes main's commits plus its own.
    assert_eq!(page.total, 4);
    assert_eq!(page.commits[0].message, "chore: side only");
}

#[tokio::test]
async fn query_paginates_with_total_and_has_more() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;

    let mut first = q();
    first.limit = 2;
    let page = query_commit_log(&transport, &path, &first)
        .await
        .expect("first page");
    assert_eq!(page.commits.len(), 2);
    assert_eq!(page.total, 3);
    assert!(page.has_more);

    let mut last = q();
    last.limit = 2;
    last.skip = 2;
    let page = query_commit_log(&transport, &path, &last)
        .await
        .expect("last page");
    assert_eq!(page.commits.len(), 1);
    assert_eq!(page.total, 3);
    assert!(!page.has_more);
}

#[tokio::test]
async fn hash_search_returns_single_commit_and_respects_revision_scope() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;
    let side_hash = String::from_utf8_lossy(&git_local(&path, &["rev-parse", "side"]).await.stdout)
        .trim()
        .to_string();

    let mut by_prefix = q();
    by_prefix.search = Some(side_hash[..7].to_string());
    let page = query_commit_log(&transport, &path, &by_prefix)
        .await
        .expect("hash search on HEAD");
    assert_eq!(page.total, 0, "side commit is outside HEAD scope");
    assert!(page.commits.is_empty());

    let mut on_side = q();
    on_side.revision = Some("side".to_string());
    on_side.search = Some(side_hash[..7].to_string());
    let page = query_commit_log(&transport, &path, &on_side)
        .await
        .expect("hash search on side");
    assert_eq!(page.total, 1);
    assert_eq!(page.commits[0].hash, side_hash);
    assert!(!page.has_more);
}

#[tokio::test]
async fn query_rejects_illegal_path() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;
    let mut query = q();
    query.path = Some("../escape.txt".to_string());
    assert!(query_commit_log(&transport, &path, &query).await.is_err());
}

#[tokio::test]
async fn ref_tree_operation_lists_groups_and_current_branch() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;
    let tree = get_git_ref_tree(&transport, &path).await.expect("ref tree");
    assert_eq!(tree.current_branch.as_deref(), Some("main"));
    assert_eq!(
        tree.locals
            .iter()
            .map(|e| e.name.as_str())
            .collect::<Vec<_>>(),
        ["main", "side"]
    );
    assert_eq!(
        tree.remotes
            .iter()
            .map(|e| e.name.as_str())
            .collect::<Vec<_>>(),
        ["origin/main"]
    );
    assert_eq!(
        tree.tags
            .iter()
            .map(|e| e.name.as_str())
            .collect::<Vec<_>>(),
        ["v1.0.0"]
    );

    git_ok(&path, &["checkout", "-q", "--detach", "HEAD"]).await;
    let tree = get_git_ref_tree(&transport, &path)
        .await
        .expect("detached ref tree");
    assert_eq!(tree.current_branch, None);
}

#[tokio::test]
async fn filter_options_and_containing_branches() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;

    let options = get_git_log_filter_options(&transport, &path, None)
        .await
        .expect("authors");
    assert_eq!(options.authors, ["Alice", "Bob"]);
    assert_eq!(options.current_author.as_deref(), Some("Bob"));
    assert_eq!(options.paths, ["src"]);

    let side_options = get_git_log_filter_options(&transport, &path, Some("side"))
        .await
        .expect("authors on side");
    assert_eq!(side_options.authors, ["Alice", "Bob"]);

    let head = String::from_utf8_lossy(&git_local(&path, &["rev-parse", "HEAD"]).await.stdout)
        .trim()
        .to_string();
    let branches = get_commit_branches(&transport, &path, &head)
        .await
        .expect("containing branches");
    assert!(branches.iter().any(|b| b == "main"));
    assert!(!branches.iter().any(|b| b == "HEAD" || b.ends_with("/HEAD")));

    let side_hash = String::from_utf8_lossy(&git_local(&path, &["rev-parse", "side"]).await.stdout)
        .trim()
        .to_string();
    let branches = get_commit_branches(&transport, &path, &side_hash)
        .await
        .expect("side containing branches");
    assert!(branches.iter().any(|b| b == "side"));
    assert!(!branches.iter().any(|b| b == "main"));
}

#[tokio::test]
async fn scope_queries_filter_by_branch_scope() {
    let (_dir, path) = seeded_repo().await;
    let transport = ExecTarget::Local;

    let mut all = q();
    all.ref_scope = Some("all".to_string());
    let page = query_commit_log(&transport, &path, &all)
        .await
        .expect("all scope");
    assert_eq!(page.total, 4, "all refs include the side branch commit");

    let mut local = q();
    local.ref_scope = Some("local".to_string());
    let page = query_commit_log(&transport, &path, &local)
        .await
        .expect("local scope");
    assert_eq!(page.total, 4);

    let mut remote = q();
    remote.ref_scope = Some("remote".to_string());
    let page = query_commit_log(&transport, &path, &remote)
        .await
        .expect("remote scope");
    assert_eq!(page.total, 3, "origin/main points at main HEAD");

    let side_hash = String::from_utf8_lossy(&git_local(&path, &["rev-parse", "side"]).await.stdout)
        .trim()
        .to_string();
    let mut remote_hash = q();
    remote_hash.ref_scope = Some("remote".to_string());
    remote_hash.search = Some(side_hash[..7].to_string());
    let page = query_commit_log(&transport, &path, &remote_hash)
        .await
        .expect("remote hash scope");
    assert_eq!(
        page.total, 0,
        "side commit is not reachable from a remote ref"
    );

    let mut local_hash = q();
    local_hash.ref_scope = Some("local".to_string());
    local_hash.search = Some(side_hash[..7].to_string());
    let page = query_commit_log(&transport, &path, &local_hash)
        .await
        .expect("local hash scope");
    assert_eq!(page.total, 1);
}
