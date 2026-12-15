//! Shared types for file changes, git branches, commits, PRs, and worktrees.

use crate::common::git::refs::ParsedRef;
use serde::{Deserialize, Serialize};
use serde_json;
use std::path::PathBuf;

// ─── File types ───────────────────────────────────────────────────────────────

/// Status of a file change in the working tree.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum FileStatus {
    /// File was modified.
    Modified,
    /// File was added to the index.
    Added,
    /// File was deleted.
    Deleted,
    /// File was renamed.
    Renamed,
    /// File is untracked.
    Untracked,
}

/// A file change with its status and line counts.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileChange {
    /// Path relative to the repository root.
    pub path: PathBuf,
    /// Change status (modified, added, etc.).
    pub status: FileStatus,
    /// Number of added lines.
    pub additions: usize,
    /// Number of deleted lines.
    pub deletions: usize,
    /// Whether this entry is a collapsed untracked directory (not a file).
    ///
    /// G1 契约统一：`path` 一律不带尾斜杠，目录性由本字段显式表达。
    /// 前端不再用 `path.endsWith('/')` 隐式判定（曾因双数据源
    /// A=CLI 带斜杠 / B=libgit2 不带斜杠 而语义分裂，导致 untracked
    /// 目录在兜底路径下永远无法展开 —— P0）。
    ///
    /// `#[serde(default)]`：缺字段的旧 payload（G1 之前）反序列化为 `false`
    /// 文件语义，与前端 `is_dir ?? path.endsWith('/')` 回退一致（pillar 12 防御）。
    #[serde(default)]
    pub is_dir: bool,
    /// porcelain X（staged 侧）状态字符：' '/A/M/D/R/T/U（G6 契约，§3.2）。
    /// None = 未产出 XY 的旧 payload（渐进迁移，前端按单 status 回退分组）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index_status: Option<char>,
    /// porcelain Y（unstaged 侧）状态字符：' '/?/M/D/R/T/U
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_status: Option<char>,
    /// rename 原路径（X 或 Y 含 'R' 时的 `old -> new` 之 old；UI 显示 old → new）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renamed_from: Option<String>,
}

/// Diff statistics for a single file (additions/deletions only).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDiffStats {
    /// Path relative to the repository root.
    pub path: PathBuf,
    /// Number of added lines.
    pub additions: usize,
    /// Number of deleted lines.
    pub deletions: usize,
}

/// Content of a file including metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileContent {
    /// File path relative to project root.
    pub path: String,
    /// File content as UTF-8 string.
    pub content: String,
    /// File size in bytes.
    pub size: u64,
    /// Whether the file is binary.
    pub is_binary: bool,
}

/// A node in the file tree (file or directory).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileNode {
    /// File or directory name.
    pub name: String,
    /// Full path relative to project root.
    pub path: String,
    /// Whether this node is a directory.
    pub is_dir: bool,
    /// Child nodes (empty for files).
    pub children: Vec<FileNode>,
    /// 被 .gitignore 忽略（S5 退役 ignored_files 数组：灰显标记由读层原生标注，
    /// 前端不再持有平行数组；文件树 ignored 目录保留节点但不递归 children）。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ignored: bool,
}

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

// ─── PR types ─────────────────────────────────────────────────────────────────

fn extract_author_login(val: &serde_json::Value) -> String {
    val.get("login")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn deserialize_author<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    use serde::de;
    let val = serde_json::Value::deserialize(d)?;
    match val {
        serde_json::Value::String(s) => Ok(s),
        serde_json::Value::Object(_) => Ok(extract_author_login(&val)),
        _ => Err(de::Error::custom("author must be string or object")),
    }
}

fn deserialize_head_repo_owner<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let val = serde_json::Value::deserialize(d)?;
    match val {
        serde_json::Value::String(s) => Ok(s),
        serde_json::Value::Object(_) => Ok(extract_author_login(&val)),
        serde_json::Value::Null => Ok(String::new()),
        _ => Ok(String::new()),
    }
}

/// A label attached to a pull request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrLabel {
    /// Label display name.
    pub name: String,
    /// Hex color code for the label.
    #[serde(default)]
    pub color: String,
}

/// A pull request list item (summary).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PRListItem {
    /// PR number.
    pub number: u64,
    /// PR title.
    pub title: String,
    /// PR state (open, closed, merged).
    pub state: String,
    /// PR author login.
    #[serde(deserialize_with = "deserialize_author")]
    pub author: String,
    /// Source branch name.
    pub head_ref_name: String,
    /// Target branch name.
    pub base_ref_name: String,
    /// ISO 8601 creation timestamp.
    pub created_at: String,
    /// Whether the PR originates from a fork.
    #[serde(default)]
    pub is_cross_repository: bool,
    /// Owner of the head repository (for cross-repo PRs).
    #[serde(default, deserialize_with = "deserialize_head_repo_owner")]
    pub head_repository_owner: String,
    /// Labels attached to the PR.
    #[serde(default)]
    pub labels: Vec<PrLabel>,
    /// Raw comment data (used internally to compute comment_count).
    #[serde(default)]
    pub comments: Vec<serde_json::Value>,
    /// Number of comments on the PR.
    #[serde(default)]
    pub comment_count: u64,
    /// PR assignees.
    #[serde(default)]
    pub assignees: Vec<serde_json::Value>,
}

/// Detailed information about a pull request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PRInfo {
    /// PR number.
    pub number: u64,
    /// PR title.
    pub title: String,
    /// PR state (open, closed, merged).
    pub state: String,
    /// PR body text.
    pub body: Option<String>,
    /// PR author login.
    #[serde(deserialize_with = "deserialize_author")]
    pub author: String,
    /// Source branch name.
    pub head_ref_name: String,
    /// Target branch name.
    pub base_ref_name: String,
    /// URL to the PR on the hosting platform.
    pub url: String,
    /// ISO 8601 creation timestamp.
    pub created_at: String,
    /// Whether the PR can be merged.
    #[serde(default)]
    pub mergeable: Option<String>,
    /// Merge state status (clean, dirty, etc.).
    #[serde(default)]
    pub merge_state_status: Option<String>,
    /// Whether the PR is a draft.
    #[serde(default)]
    pub is_draft: bool,
    /// Whether the PR originates from a fork.
    #[serde(default)]
    pub is_cross_repository: bool,
    /// Status check rollup information.
    #[serde(default)]
    pub status_check_rollup: Option<serde_json::Value>,
    /// The merge commit if the PR was merged.
    #[serde(default)]
    pub merge_commit: Option<MergeCommit>,
    /// The user who merged the PR.
    #[serde(default)]
    pub merged_by: Option<Actor>,
    /// The user who closed the PR.
    #[serde(default)]
    pub closed_by: Option<Actor>,
    /// ISO 8601 merge timestamp.
    #[serde(default)]
    pub merged_at: Option<String>,
    /// ISO 8601 close timestamp（GitHub 的 `closedAt`，与团队域「封存」无关，勿随其改名）。
    #[serde(default)]
    pub closed_at: Option<String>,
}

/// Merge commit reference with its OID.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeCommit {
    /// The merge commit OID.
    pub oid: String,
}

/// A user/actor with login and optional avatar.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    /// User login name.
    pub login: String,
    /// URL to the user's avatar image.
    #[serde(default)]
    pub avatar_url: Option<String>,
}

/// Result of a PR merge operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PRMergeResult {
    /// Whether the merge was successful.
    pub success: bool,
    /// Status or response message.
    pub message: String,
}

/// A file changed in a pull request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PRFileChange {
    /// File path.
    pub path: String,
    /// Change status (added, modified, removed, renamed).
    pub status: String,
    /// Number of added lines.
    #[serde(default)]
    pub additions: u64,
    /// Number of deleted lines.
    #[serde(default)]
    pub deletions: u64,
}

/// A commit within a pull request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PRCommit {
    /// Full commit hash.
    pub hash: String,
    /// Abbreviated commit hash.
    pub short_hash: String,
    /// Commit message.
    pub message: String,
    /// Author login.
    #[serde(deserialize_with = "deserialize_author")]
    pub author: String,
    /// ISO 8601 timestamp.
    pub timestamp: String,
}

// ─── PR Comment types ───────────────────────────────────────────────────────

/// A review comment on a specific line of a PR file diff.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PRReviewComment {
    /// Comment ID.
    pub id: String,
    /// Author login.
    pub author: String,
    /// Author avatar URL.
    #[serde(default)]
    pub author_avatar: Option<String>,
    /// Comment body text.
    pub body: String,
    /// File path the comment refers to.
    pub path: String,
    /// Line number the comment is on.
    pub line: u64,
    /// Side of the diff (LEFT or RIGHT).
    pub side: String,
    /// Commit ID the comment is associated with.
    pub commit_id: String,
    /// ISO 8601 creation timestamp.
    pub created_at: String,
    /// ISO 8601 last update timestamp.
    #[serde(default)]
    pub updated_at: Option<String>,
}

/// A general comment on a pull request (not attached to a specific line).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PRComment {
    /// Comment ID.
    pub id: String,
    /// Author login.
    pub author: String,
    /// Author avatar URL.
    #[serde(default)]
    pub author_avatar: Option<String>,
    /// Comment body text.
    pub body: String,
    /// ISO 8601 creation timestamp.
    pub created_at: String,
    /// ISO 8601 last update timestamp.
    #[serde(default)]
    pub updated_at: Option<String>,
    /// Reactions (emoji) on this comment.
    #[serde(default)]
    pub reactions: Option<Vec<CommentReaction>>,
}

/// An emoji reaction to a comment.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentReaction {
    /// Emoji character.
    pub emoji: String,
    /// Number of users who reacted.
    pub count: u32,
    /// Whether the current user reacted.
    pub user_reacted: bool,
}

// ─── Watcher types ────────────────────────────────────────────────────────────

/// Incremental status diff from the last `git status` poll.
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct GitStatusDiff {
    /// Project ID this diff belongs to.
    pub project_id: String,
    /// Newly added files.
    pub added: Vec<GitStatusFile>,
    /// Paths of removed files.
    pub removed: Vec<String>,
    /// Files whose status changed.
    pub modified: Vec<GitStatusFile>,
}

/// Status information for a single file from `git status --porcelain`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct GitStatusFile {
    /// File path relative to repository root.
    pub path: String,
    /// Status string (Modified, Added, Deleted, Untracked, Renamed).
    pub status: String,
}

#[cfg(test)]
mod pr_info_wire_contract_tests {
    use super::*;

    /// gh CLI（`pr view --json ...,closedAt`）返回的键是 `closedAt`，前端 `git.ts` 消费的也是
    /// `closedAt`。这条 wire 契约曾被团队域「closed → sealed」术语迁移误伤（改名导致反序列化
    /// 静默丢值、前端 UI 静默失效），此处钉死双端形状。
    #[test]
    fn pr_info_keeps_the_gh_closed_at_wire_name_on_both_sides() {
        let gh_payload = serde_json::json!({
            "number": 1,
            "title": "t",
            "state": "closed",
            "body": null,
            "author": { "login": "octocat" },
            "headRefName": "feat",
            "baseRefName": "main",
            "url": "https://example.test/pr/1",
            "createdAt": "2026-01-01T00:00:00Z",
            "closedAt": "2026-01-02T00:00:00Z",
        });
        let info: PRInfo = serde_json::from_value(gh_payload).expect("gh payload deserializes");
        assert_eq!(info.closed_at.as_deref(), Some("2026-01-02T00:00:00Z"));

        let wire = serde_json::to_value(&info).expect("serializes");
        assert!(
            wire.get("closedAt").is_some(),
            "wire key must stay `closedAt`"
        );
        assert!(wire.get("sealedAt").is_none());
    }
}
