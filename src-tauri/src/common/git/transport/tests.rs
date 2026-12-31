use super::*;

use std::sync::{Arc, Mutex};

use crate::common::executor::factory::ExecTarget;
use crate::common::executor::ExecChunkSink;
use crate::common::executor::ExecStream;

// ── run_git_opts_streaming：Console 可见性的传输能力 ─────────────────────

type StreamCalls = Arc<Mutex<Vec<(ExecStream, String)>>>;

fn collecting_sink(calls: &StreamCalls) -> ExecChunkSink {
    let calls = Arc::clone(calls);
    Arc::new(move |stream, text: &str| {
        calls.lock().unwrap().push((stream, text.to_string()));
    })
}

fn joined_stream(calls: &StreamCalls, stream: ExecStream) -> String {
    calls
        .lock()
        .unwrap()
        .iter()
        .filter(|(s, _)| *s == stream)
        .map(|(_, t)| t.as_str())
        .collect()
}

#[tokio::test]
async fn streaming_delivers_stdout_chunks_and_matches_aggregate() {
    let calls: StreamCalls = Arc::new(Mutex::new(Vec::new()));
    let sink = collecting_sink(&calls);

    let out = ExecTarget::Local
        .run_git_opts_streaming(
            &["--version"],
            ".",
            GitExecOptions::default(),
            GitRunHooks {
                on_output: Some(sink),
                cancel: None,
            },
        )
        .await
        .expect("git --version should succeed");

    assert_eq!(
        joined_stream(&calls, ExecStream::Stdout),
        out,
        "流式块拼接必须与聚合返回值一致"
    );
    assert!(out.contains("git version"));
    assert!(
        calls
            .lock()
            .unwrap()
            .iter()
            .all(|(s, _)| *s == ExecStream::Stdout),
        "git --version 只写 stdout"
    );
}

#[tokio::test]
async fn streaming_tags_stderr_and_still_returns_classified_git_error() {
    let calls: StreamCalls = Arc::new(Mutex::new(Vec::new()));
    let sink = collecting_sink(&calls);

    let err = ExecTarget::Local
        .run_git_opts_streaming(
            &["--no-such-flag"],
            ".",
            GitExecOptions::default(),
            GitRunHooks {
                on_output: Some(sink),
                cancel: None,
            },
        )
        .await
        .expect_err("unknown flag must fail");

    let git_err = err
        .downcast_ref::<GitExecError>()
        .expect("failure must stay a classified GitExecError");
    assert_eq!(git_err.kind, ErrorKind::Other);
    assert_ne!(git_err.exit_code, 0);

    let streamed_stderr = joined_stream(&calls, ExecStream::Stderr);
    assert!(!streamed_stderr.is_empty(), "stderr 必须以流式块交付");
    assert_eq!(
        streamed_stderr, git_err.stderr,
        "流式 stderr 必须与 GitExecError 携带的内容逐字一致"
    );
}

#[test]
fn git_command_timeout_leaves_long_ops_unbounded() {
    // 长操作：耗时由 hook / 网络决定 ⇒ 不设墙钟（VS Code 模型）。
    assert_eq!(git_command_timeout(&["push", "--progress"]), None);
    assert_eq!(git_command_timeout(&["fetch", "--all"]), None);
    assert_eq!(git_command_timeout(&["pull"]), None);
    assert_eq!(git_command_timeout(&["commit", "-m", "x"]), None);
    // 读类命令保留上界，避免卡住的轮询占死调用方。
    assert_eq!(git_command_timeout(&["status"]), Some(LOCAL_GIT_TIMEOUT));
    assert_eq!(git_command_timeout(&[]), Some(LOCAL_GIT_TIMEOUT));
}

/// `worktree add` / `worktree remove` 的耗时由**文件系统规模**决定（大工作树的 checkout 与
/// 递归删除是分钟级），与 push / fetch 同属「正常慢」—— 墙钟只会把成功报成失败，
/// 而且**不杀进程**（超时只停止等待）⇒ 删除其实完成了、UI 却说失败。
///
/// 元数据类子命令（`list` / `prune` / `lock` …）不碰工作树内容，保留上界：
/// 一个卡住的轮询不应占死调用方（`ProjectScope::resolve` 依赖它）。
#[test]
fn git_command_timeout_treats_worktree_content_ops_as_unbounded() {
    assert_eq!(
        git_command_timeout(&["worktree", "remove", "--force", "/tmp/wt"]),
        None,
        "递归删除整棵工作树没有上界（58G 的 feat-team 实测远超 30s）"
    );
    assert_eq!(
        git_command_timeout(&["worktree", "add", "-b", "feat", "/tmp/wt"]),
        None,
        "`worktree add` 是完整 checkout，同样没有上界"
    );
    // 元数据类子命令保留上界
    assert_eq!(
        git_command_timeout(&["worktree", "list", "--porcelain"]),
        Some(LOCAL_GIT_TIMEOUT)
    );
    assert_eq!(
        git_command_timeout(&["worktree", "prune"]),
        Some(LOCAL_GIT_TIMEOUT)
    );
}

// ── run_git_opts 空 work_dir 纵深防御 ─────────────────────────────────

#[tokio::test]
async fn local_run_git_opts_rejects_empty_work_dir() {
    // 回归：空 work_dir 会让 `cd ''` 停在进程当前目录（macOS sh 行为），
    // 导致 git 在错误仓库执行；必须显式报错而非静默污染数据。
    let err = ExecTarget::Local
        .run_git_opts(
            &["rev-parse", "--abbrev-ref", "HEAD"],
            "",
            GitExecOptions::default(),
        )
        .await
        .expect_err("empty work_dir must be rejected");
    assert!(
        err.to_string().contains("empty work directory"),
        "unexpected error: {err}"
    );
}

// ── classify_stderr ────────────────────────────────────────────────────

#[test]
fn should_classify_ssh_as_auth_ssh() {
    assert_eq!(
        classify_stderr("Permission denied (publickey).\nfatal: Could not read"),
        ErrorKind::AuthSsh
    );
    assert_eq!(
        classify_stderr("Host key verification failed."),
        ErrorKind::AuthSsh
    );
}

#[test]
fn should_classify_https_auth_failures() {
    assert_eq!(
        classify_stderr("fatal: Authentication failed"),
        ErrorKind::Auth
    );
    assert_eq!(
        classify_stderr(
            "fatal: could not read Username for 'https://...': terminal prompts disabled"
        ),
        ErrorKind::Auth
    );
    assert_eq!(
        classify_stderr("remote: HTTP Basic: Access denied"),
        ErrorKind::Auth
    );
    assert_eq!(
        classify_stderr("remote: Invalid username or password."),
        ErrorKind::Auth
    );
    assert_eq!(
        classify_stderr("remote: Support for password authentication was removed."),
        ErrorKind::Auth
    );
}

#[test]
fn should_classify_network_errors() {
    assert_eq!(
        classify_stderr("fatal: unable to access 'https://...': Could not resolve host"),
        ErrorKind::Network
    );
    assert_eq!(
        classify_stderr("fatal: Connection timed out"),
        ErrorKind::Network
    );
}

#[test]
fn should_classify_ambiguous_patterns() {
    assert_eq!(
        classify_stderr("ERROR: Repository not found."),
        ErrorKind::Ambiguous
    );
    assert_eq!(
        classify_stderr("fatal: Could not read from remote repository."),
        ErrorKind::Ambiguous
    );
    assert_eq!(
        classify_stderr(
            "fatal: the remote end hung up unexpectedly The requested URL returned error: 403"
        ),
        ErrorKind::Ambiguous
    );
}

#[test]
fn should_classify_other_for_empty_or_unknown() {
    assert_eq!(classify_stderr(""), ErrorKind::Other);
    assert_eq!(
        classify_stderr("some unrelated git message"),
        ErrorKind::Other
    );
}

// ── argv 形态（行为冻结 golden）─────────────────────────────────────────
//
// 迁移前 Local 拼 `git -c k=v <args>`、WSL/SSH 拼 `git -c k=v -- <args>`（`--` 在
// 全局选项与子命令之间，实测被 git 拒绝：`unknown option: --`）。统一为 argv 形态后
// 不再插入 `--`，且调用方零 shell 拼装 —— 本用例把「最终 argv」钉死。

#[test]
fn git_argv_matches_pre_migration_shape_and_omits_stray_double_dash() {
    let opts = GitExecOptions {
        env: &[],
        extra_config: &[("core.autocrlf", "false")],
    };
    let argv = build_git_argv(opts.config_args(), &["status", "--porcelain"]);
    assert_eq!(argv, ["-c", "core.autocrlf=false", "status", "--porcelain"]);
}

#[test]
fn git_argv_without_extra_config_is_just_the_args() {
    let argv = build_git_argv(Vec::new(), &["rev-parse", "--abbrev-ref", "HEAD"]);
    assert_eq!(argv, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

// ── run_git_opts: env + extra_config 注入 ───────────────────────────────
// env 注入已通过 `should_inject_env_into_git` 验证（GIT_AUTHOR_NAME）。
// extra_config 拆分逻辑（k=v → -c k=v）是简单字符串拼接，单独单测价值低，
// 实际使用在 credential.rs 的 `-c credential.helper=` 路径会被集成测试覆盖。

#[tokio::test]
async fn should_inject_env_into_git() {
    // 通过 GIT_AUTHOR_NAME 环境变量，git var GIT_AUTHOR_IDENT 返回该作者信息
    let transport = ExecTarget::Local;
    let opts = GitExecOptions {
        // `git var GIT_AUTHOR_IDENT` 需要 name + email 同时存在;
        // CI 上可能未配置全局 git 身份,必须全部注入才能保证测试独立于机器环境。
        env: &[
            ("GIT_AUTHOR_NAME", "Neeko Test"),
            ("GIT_AUTHOR_EMAIL", "neeko@test.local"),
        ],
        extra_config: &[],
    };
    let out = transport
        .run_git_opts(&["var", "GIT_AUTHOR_IDENT"], ".", opts)
        .await
        .expect("git var should succeed");
    assert!(out.contains("Neeko Test"));
}

// ── run_git_with_stdin ──────────────────────────────────────────────────

#[tokio::test]
async fn should_feed_stdin_to_git_hash_object() {
    // git hash-object --stdin 对输入字节计算 blob hash
    let transport = ExecTarget::Local;
    let opts = GitExecOptions::default();
    let out = transport
        .run_git_with_stdin(&["hash-object", "--stdin"], ".", opts, b"hello\n")
        .await
        .expect("hash-object should succeed");
    // git hash-object of "hello\n" = a576ec7d6464f8b5c76b6a0b3c9b68c0e8c4c3b3...（运行时校验非空且为 40 hex）
    let hash = out.trim();
    assert_eq!(hash.len(), 40);
    assert!(hash.chars().all(|c| c.is_ascii_hexdigit()));
}

// ── GitExecError 分类在非零退出时生效 ────────────────────────────────────

#[tokio::test]
async fn should_return_classified_error_on_auth_failure() {
    // git push 到一个不存在的本地路径会失败；这里用一个必失败的命令触发 GitExecError
    // 用 `git --no-such-flag` 触发非零退出，stderr 不含鉴权模式 → Other
    let transport = ExecTarget::Local;
    let result = transport
        .run_git_opts(&["--no-such-flag"], ".", GitExecOptions::default())
        .await;
    assert!(result.is_err());
    let err = result.unwrap_err();
    let git_err = err.downcast_ref::<GitExecError>();
    assert!(git_err.is_some(), "error should be GitExecError");
    assert_eq!(git_err.unwrap().kind, ErrorKind::Other);
}

#[tokio::test]
async fn test_local_run_git() {
    let transport = ExecTarget::Local;
    let result = transport.run_git(&["--version"], ".").await;
    assert!(result.is_ok());
    assert!(result.unwrap().contains("git version"));
}

#[tokio::test]
async fn test_local_is_git_repo() {
    let transport = ExecTarget::Local;
    assert!(!transport.is_git_repo("/tmp").await);
}

/// `ExecTarget::Local` 是唯一带 git2 open 的 `open_repo_async` 实现：三个测试假实现一律返回
/// `None`，所以这条生产分支若无直测，被改坏（例如 Local 忘了返回 `Some`）会静默退化到 shell 兜底。
#[tokio::test]
async fn test_local_open_repo_async_matches_sync_core() {
    let (_tmp, root) = repo_with_untracked_file();
    let raw = root.to_str().unwrap();
    let transport = ExecTarget::Local;

    assert!(
        transport.open_repo(raw).is_some(),
        "sync core must find the repo"
    );
    assert!(
        transport.open_repo_async(raw).await.is_some(),
        "async entry must return the same repo, not silently degrade"
    );
    assert!(transport
        .open_repo_async("/definitely/not/a/repo")
        .await
        .is_none());
}

// ── 只读语义：git status 不得刷新 index（默认 env 见 common::executor::env_defaults）──

/// 造一个含 1 次提交的仓库，并让 index 处于「可被刷新」状态（新增未跟踪文件）。
fn repo_with_untracked_file() -> (tempfile::TempDir, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().to_path_buf();
    let repo = git2::Repository::init(&root).unwrap();
    let sig = git2::Signature::now("Test", "test@test.com").unwrap();
    std::fs::write(root.join("README.md"), "# Test\n").unwrap();
    {
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("README.md")).unwrap();
        index.write().unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "Initial commit", &tree, &[])
            .unwrap();
    }
    std::fs::write(root.join("untracked.txt"), "x\n").unwrap();
    (tmp, root)
}

fn index_mtime(root: &std::path::Path) -> std::time::SystemTime {
    std::fs::metadata(root.join(".git/index"))
        .unwrap()
        .modified()
        .unwrap()
}

/// 第一性断言：读路径不得有写副作用。
///
/// `git status` 默认会 refresh index（写 `.git/index`），这是**可选**锁操作；它与
/// IDE / 用户手工 git 争 `.git/index.lock`（现场两次 `git commit` 因此失败）。
/// 传输层已默认注入只读语义 env（见 `common::executor::env_defaults`），故 index 不得被改。
#[tokio::test]
async fn git_status_does_not_refresh_index() {
    let (_tmp, root) = repo_with_untracked_file();
    let work_dir = root.to_string_lossy().to_string();

    let before = index_mtime(&root);
    ExecTarget::Local
        .run_git(&["status", "--porcelain"], &work_dir)
        .await
        .expect("git status should succeed");
    let after = index_mtime(&root);

    assert_eq!(
        before, after,
        "git status 不得刷新 .git/index（只读语义缺失时会与 IDE/用户 git 争 index 锁）"
    );
}
