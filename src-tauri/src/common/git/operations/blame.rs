//! Git blame 读路径（transport-aware）。
//!
//! 语义契约：
//! - 命令固定为 `git blame --line-porcelain -- <file>`（**不加** `-w` / `-M` / `-C`
//!   等改变归属判定的选项：编辑器的「谁写了这行」必须与用户 `git blame` 一致）；
//! - 工作目录是**该 Workspace 单元**的仓库根（主仓 / linked worktree 各自成立，红线 16
//!   同族：不相邻单元之间不得借道）；
//! - 「文件无归属」不是错误：未跟踪、unborn HEAD、路径不在 HEAD 树内时 git 以非零退出，
//!   这里按空结果上浮（编辑器隐藏注释）；鉴权 / 网络 / spawn 失败仍然 `Err`。

use anyhow::Result;

use crate::common::git::transport::{ErrorKind, GitExecError, GitTransport};
use crate::common::types::GitBlameLine;

/// 「该文件没有可归属的行」的 stderr 特征。
///
/// 只有这三类：未跟踪 / 路径不在 HEAD（`no such path`）、unborn HEAD 或非法 revision
/// （`no such ref`、`unknown revision`、`has no commits yet`）。鉴权与网络错误不在内 ——
/// 它们必须上浮，否则「SSH 掉线」会被静默显示成「这行没有作者」。
const NO_BLAME_PATTERNS: &[&str] = &[
    "no such path",
    "no such ref",
    "unknown revision",
    "has no commits yet",
    "fatal: not a git repository",
];

/// 读取一个文件的逐行 blame。
pub async fn get_file_blame(
    transport: &dyn GitTransport,
    work_dir: &str,
    file_path: &str,
) -> Result<Vec<GitBlameLine>> {
    let output = match transport
        .run_git(&["blame", "--line-porcelain", "--", file_path], work_dir)
        .await
    {
        Ok(output) => output,
        Err(err) => {
            if is_no_blame_error(&err) {
                return Ok(Vec::new());
            }
            return Err(err);
        }
    };
    Ok(crate::common::git::parsers::parse_blame_porcelain(&output))
}

/// 错误是否等于「这个文件本来就没有归属」（见 [`NO_BLAME_PATTERNS`]）。
fn is_no_blame_error(err: &anyhow::Error) -> bool {
    let Some(git_err) = err.downcast_ref::<GitExecError>() else {
        return false;
    };
    // 鉴权 / 网络优先判否：即使 stderr 里碰巧含有路径字样也不当作空结果。
    if matches!(
        git_err.kind,
        ErrorKind::Auth | ErrorKind::AuthSsh | ErrorKind::Network | ErrorKind::Ambiguous
    ) {
        return false;
    }
    NO_BLAME_PATTERNS
        .iter()
        .any(|pattern| git_err.stderr.contains(pattern))
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use anyhow::Result;

    use crate::common::executor::factory::ExecTarget;
    use crate::common::git::transport::{ErrorKind, GitExecError, GitExecOptions, GitTransport};

    use super::*;

    const PORCELAIN: &str = "\
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 1
author Alice
author-mail <alice@example.com>
author-time 1700000000
author-tz +0000
committer Alice
committer-mail <alice@example.com>
committer-time 1700000000
committer-tz +0000
summary first commit
filename src/main.rs
\tfn main() {}
";

    /// 记录 argv 并返回预设结果 / 错误的 transport 替身。
    struct BlameTransport {
        output: Result<String, (ErrorKind, &'static str)>,
        calls: Mutex<Vec<String>>,
    }

    impl BlameTransport {
        fn ok(output: &str) -> Self {
            Self {
                output: Ok(output.to_string()),
                calls: Mutex::new(Vec::new()),
            }
        }

        fn failing(kind: ErrorKind, stderr: &'static str) -> Self {
            Self {
                output: Err((kind, stderr)),
                calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    #[async_trait::async_trait]
    impl GitTransport for BlameTransport {
        async fn run_git(&self, args: &[&str], _work_dir: &str) -> Result<String> {
            self.calls.lock().unwrap().push(args.join(" "));
            match &self.output {
                Ok(output) => Ok(output.clone()),
                Err((kind, stderr)) => Err(GitExecError {
                    kind: *kind,
                    stderr: (*stderr).to_string(),
                    stdout: String::new(),
                    command: "git blame".to_string(),
                    exit_code: 128,
                }
                .into()),
            }
        }

        async fn run_git_opts(
            &self,
            _args: &[&str],
            _work_dir: &str,
            _opts: GitExecOptions<'_>,
        ) -> Result<String> {
            unimplemented!()
        }

        async fn run_git_with_stdin(
            &self,
            _args: &[&str],
            _work_dir: &str,
            _opts: GitExecOptions<'_>,
            _stdin: &[u8],
        ) -> Result<String> {
            unimplemented!()
        }

        fn open_repo(&self, _path: &str) -> Option<git2::Repository> {
            None
        }

        async fn open_repo_async(&self, _path: &str) -> Option<git2::Repository> {
            None
        }

        fn exec_target(&self) -> ExecTarget {
            ExecTarget::Local
        }

        async fn is_git_repo(&self, _path: &str) -> bool {
            true
        }
    }

    #[tokio::test]
    async fn runs_line_porcelain_blame_with_path_separator() {
        let transport = BlameTransport::ok(PORCELAIN);
        let rows = get_file_blame(&transport, "/repo", "src/main.rs")
            .await
            .expect("blame");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].author, "Alice");
        assert_eq!(
            transport.calls(),
            vec!["blame --line-porcelain -- src/main.rs"]
        );
    }

    #[tokio::test]
    async fn untracked_file_yields_empty_rows_not_error() {
        let transport =
            BlameTransport::failing(ErrorKind::Other, "fatal: no such path 'new.ts' in HEAD");
        let rows = get_file_blame(&transport, "/repo", "new.ts")
            .await
            .expect("untracked blame is not an error");
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn unborn_head_yields_empty_rows() {
        let transport = BlameTransport::failing(ErrorKind::Other, "fatal: has no commits yet");
        let rows = get_file_blame(&transport, "/repo", "a.ts")
            .await
            .expect("unborn head is not an error");
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn unknown_failure_propagates() {
        // 只有白名单内的「无归属」stderr 能降级为空；其它错误必须上浮（不得伪装成无作者）。
        let transport = BlameTransport::failing(ErrorKind::Other, "fatal: unexpected failure");
        assert!(get_file_blame(&transport, "/repo", "a.ts").await.is_err());
    }

    #[tokio::test]
    async fn auth_and_network_failures_propagate() {
        for kind in [
            ErrorKind::Auth,
            ErrorKind::AuthSsh,
            ErrorKind::Network,
            ErrorKind::Ambiguous,
        ] {
            // 刻意混入 no-such-path 字样：错误分类必须优先，不能被 stderr 子串降级成空结果。
            let transport = BlameTransport::failing(kind, "no such path (permission denied)");
            let result = get_file_blame(&transport, "/repo", "a.ts").await;
            assert!(result.is_err(), "{kind:?} 必须上浮");
        }
    }

    #[tokio::test]
    async fn malformed_output_is_empty_not_error() {
        let transport = BlameTransport::ok("garbage\nno header here\n");
        let rows = get_file_blame(&transport, "/repo", "a.ts")
            .await
            .expect("malformed blame hides rows");
        assert!(rows.is_empty());
    }
}
