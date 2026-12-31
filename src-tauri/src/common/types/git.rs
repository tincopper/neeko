//! Git worktree, branch, commit, stash, and log query types.

use crate::common::git::refs::ParsedRef;
use serde::{Deserialize, Serialize};

// ─── Git types ────────────────────────────────────────────────────────────────

/// A git worktree entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Worktree {
    /// Worktree **身份渲染**（平台无关字母表，见 `common/git/checkout_path.rs`）。
    ///
    /// 刻意不是 `PathBuf`：这个值经 IPC 直接成为前端 `WorkspaceKey` 的路径分量，是**身份**而非
    /// OS 路径。需要交给 git / 文件系统的宿主形态时，用 `CheckoutPath::exec()`，不要在这里转换。
    pub path: String,
    /// Currently checked-out branch name.
    pub branch: String,
    /// HEAD commit hash.
    pub head: String,
}

/// A branch ref with its namespace preserved across the IPC boundary.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GitBranchRef {
    /// A local branch under `refs/heads`.
    Local {
        /// Branch name without the `refs/heads/` prefix.
        name: String,
    },
    /// A remote-tracking branch under `refs/remotes`.
    Remote {
        /// Remote name such as `origin` or `upstream`.
        remote: String,
        /// Branch name without the `<remote>/` prefix.
        name: String,
    },
}

/// `git reset` mode for "Reset Current Branch to Here...".
///
/// Serialized lowercase (`soft` / `mixed` / `hard`) to match the frontend union.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ResetMode {
    /// Move HEAD only; index and working tree unchanged.
    Soft,
    /// Move HEAD and reset the index; working tree unchanged.
    Mixed,
    /// Move HEAD, reset the index, and discard working-tree changes.
    Hard,
}

/// Git branch information including local and remote-tracking branches and worktrees.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBranchInfo {
    /// Name of the currently checked-out branch.
    pub current_branch: String,
    /// Local and remote-tracking branch refs with their source preserved.
    pub branches: Vec<GitBranchRef>,
    /// All registered worktrees.
    pub worktrees: Vec<Worktree>,
}

/// Supported git hosting providers.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub enum GitProvider {
    /// gitHub.
    GitHub,
    /// Gitee.
    Gitee,
    /// gitLab.
    GitLab,
    /// Unknown or unsupported provider.
    Unknown,
}

/// Complete git repository information for a project.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitInfo {
    /// Currently checked-out branch.
    pub current_branch: String,
    /// Local and remote-tracking branch refs with their source preserved.
    pub branches: Vec<GitBranchRef>,
    /// Registered worktrees（每个都是一条独立的Workspace，见 `git::WorkspaceRef`）。
    pub worktrees: Vec<Worktree>,
    /// Detected git hosting provider.
    ///
    /// **注意**：未提交变更列表（changed_files）**不在**本结构里 —— 它是
    /// 「每个工作树」的事实（HEAD/index/workdir 三者独立），随
    /// `GitStatusSnapshot` 按 `workspace_key` 投递与读取。放进 per-project 的 GitInfo
    /// 就是 worktree 视图串主仓内容的结构性成因。
    pub git_provider: GitProvider,
}

/// 编辑器当前行的 Git 提交归属（`git blame --line-porcelain` 的一条记录）。
///
/// 只携带展示所需字段：完整/短哈希、作者身份与时间、提交标题。行号是**磁盘文件**的
/// 1-based 行号；编辑器未保存编辑时不展示 blame（行号会与缓冲区错位）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitBlameLine {
    /// 1-based line number in the committed file.
    pub line: u32,
    /// Full commit hash.
    pub commit_hash: String,
    /// Abbreviated commit hash (7 characters).
    pub short_hash: String,
    /// Author name.
    pub author: String,
    /// Author email (without angle brackets); empty when git omits it.
    #[serde(default)]
    pub author_email: String,
    /// ISO 8601 author timestamp; empty when unparseable.
    #[serde(default)]
    pub author_time: String,
    /// Commit subject; empty for a message-less commit.
    #[serde(default)]
    pub subject: String,
}

/// A single commit entry in a log listing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitEntry {
    /// Full commit hash.
    pub hash: String,
    /// Abbreviated commit hash (7 characters).
    pub short_hash: String,
    /// Author name.
    pub author: String,
    /// ISO 8601 timestamp of the commit.
    pub timestamp: String,
    /// Commit message subject.
    pub message: String,
    /// git ref names (branches, tags) pointing to this commit.
    pub refs: String,
    /// Structured ref classification (branch/remote/tag/stash only; tool refs filtered out).
    #[serde(default)]
    pub refs_list: Vec<ParsedRef>,
    /// Parent commit hashes.
    #[serde(default)]
    pub parents: Vec<String>,
}

/// Detailed information about a single commit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitDetail {
    /// Full commit hash.
    pub hash: String,
    /// Abbreviated commit hash.
    pub short_hash: String,
    /// Author name.
    pub author: String,
    /// Author email address.
    pub email: String,
    /// ISO 8601 timestamp.
    pub timestamp: String,
    /// Full commit message body.
    pub message: String,
    /// Parent commit hashes.
    pub parents: Vec<String>,
    /// git ref names.
    pub refs: String,
}

/// A file change associated with a specific commit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitFileChange {
    /// File path.
    pub path: String,
    /// Change status (A, M, D, R, etc.).
    pub status: String,
    /// Number of added lines.
    pub additions: usize,
    /// Number of deleted lines.
    pub deletions: usize,
}

/// A single stash entry from `git stash list`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StashEntry {
    /// Reflog selector, e.g. `stash@{0}`.
    pub selector: String,
    /// Full stash commit hash.
    pub hash: String,
    /// Stash subject, e.g. `WIP on main: 9f3c1a2 feat: xyz`.
    pub message: String,
    /// Source branch parsed from the message prefix (`WIP on <b>:` / `On <b>:`).
    pub branch: String,
    /// ISO 8601 author timestamp.
    pub timestamp: String,
}

/// Result of a stash apply/pop operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StashActionResult {
    /// Whether the operation succeeded.
    pub success: bool,
    /// Human-readable message (empty on success, git stderr on conflict/failure).
    pub message: String,
}

/// Result of a commit operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitResult {
    /// Whether the commit was successful.
    pub success: bool,
    /// The resulting commit hash.
    pub hash: String,
    /// The commit message used.
    pub message: String,
}

/// Ahead/behind counts relative to a tracked upstream branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AheadBehind {
    /// Number of commits ahead of the upstream.
    pub ahead: u32,
    /// Number of commits behind the upstream.
    pub behind: u32,
}

/// A single ref (local branch / remote-tracking branch / tag) in the git log sidebar.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitRefEntry {
    /// Short display name (`main`, `origin/main`, `v1.0.15`).
    pub name: String,
    /// `local` / `remote` / `tag`.
    pub kind: String,
    /// Full object hash the ref points at.
    pub target_hash: String,
    /// Upstream tracking branch short name (e.g. `origin/main`); only set for local branches.
    #[serde(default)]
    pub upstream: Option<String>,
}

/// Git reference tree for the log panel sidebar.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GitRefTree {
    /// Checked-out branch name; `None` for detached HEAD / unborn branch.
    pub current_branch: Option<String>,
    /// Local branches sorted by name.
    pub locals: Vec<GitRefEntry>,
    /// Remote-tracking branches sorted by name.
    pub remotes: Vec<GitRefEntry>,
    /// Tags sorted by name.
    pub tags: Vec<GitRefEntry>,
}

const fn default_commit_log_limit() -> usize {
    50
}

/// Filter + pagination query for the git log panel commit list.
///
/// All string filters are optional; the backend trims them and rejects control
/// characters, and validates `revision` / `path` before handing them to git.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CommitLogQuery {
    /// Revision to walk (`None` / empty = `HEAD`).
    #[serde(default)]
    pub revision: Option<String>,
    /// Branch scope selector (`all` / `local` / `remote`); mutually exclusive with `revision`.
    #[serde(default)]
    pub ref_scope: Option<String>,
    /// Commit message substring or commit hash (4-40 hex chars).
    #[serde(default)]
    pub search: Option<String>,
    /// Author filter (`--author`).
    #[serde(default)]
    pub author: Option<String>,
    /// Lower bound timestamp (ISO 8601 / git date string).
    #[serde(default)]
    pub since: Option<String>,
    /// Upper bound timestamp.
    #[serde(default)]
    pub until: Option<String>,
    /// Repo-relative path filter.
    #[serde(default)]
    pub path: Option<String>,
    /// Number of rows to skip (default 0).
    #[serde(default)]
    pub skip: usize,
    /// Page size; clamped to `1..=MAX_LOG_PAGE_SIZE` by the backend.
    #[serde(default = "default_commit_log_limit")]
    pub limit: usize,
}

/// One page of filtered commit history + the filtered total count.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitLogPage {
    /// Commits in this page (topological order).
    pub commits: Vec<CommitEntry>,
    /// Total number of commits matching the filters.
    pub total: usize,
    /// Whether more commits exist after this page.
    pub has_more: bool,
}

/// Filter options available for the current revision range.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CommitLogFilterOptions {
    /// Unique author names, sorted.
    pub authors: Vec<String>,
    /// Current repository user name (`git config user.name`), if configured.
    #[serde(default)]
    pub current_author: Option<String>,
    /// Top-level repository directory paths for the path filter, sorted.
    #[serde(default)]
    pub paths: Vec<String>,
}
