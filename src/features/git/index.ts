// Types
export type {
  FileChange,
  Worktree,
  GitBranchInfo,
  GitInfo,
  CommitEntry,
  CommitDetail,
  CommitFileChange,
  GitBlameLine,
  CommitResult,
  AheadBehind,
  DiffLine,
  DiffHunk,
  DiffResult,
  PRListItem,
  PRStatusCheck,
  PRInfo,
  PRMergeResult,
  GitStatusFile,
  GitStatusDiff,
  ConflictKind,
  ConflictSide,
  MergeRegion,
  ConflictStages,
} from './types';

// Provider capability
export {
  GITHUB_CLI_CHECKING_REASON,
  GITHUB_CLI_DOCS_URL,
  GITHUB_CLI_INSTALL_CHECK_FAILED_REASON,
  GITHUB_CLI_INSTALL_URL,
  GITHUB_CLI_LOGIN_CHECK_FAILED_REASON,
  GITHUB_CLI_LOGIN_COMMAND,
  GITHUB_CLI_NOT_INSTALLED_REASON,
  GITHUB_CLI_NOT_LOGGED_IN_REASON,
  probeGithubCli,
} from './api/githubCli';
export type { GithubCliProbe } from './api/githubCli';
export {
  GLAB_CHECKING_REASON,
  GLAB_DOCS_URL,
  GLAB_INSTALL_CHECK_FAILED_REASON,
  GLAB_INSTALL_URL,
  GLAB_LOGIN_CHECK_FAILED_REASON,
  GLAB_LOGIN_COMMAND,
  GLAB_NOT_INSTALLED_REASON,
  GLAB_NOT_LOGGED_IN_REASON,
  probeGlabCli,
} from './api/glabCli';
export type { GlabProbe } from './api/glabCli';

// Hooks
export { useBranchMenuActions } from './hooks/useBranchMenuActions';
export type {
  BranchMenuActionHandlers,
  BranchMenuController,
  UseBranchMenuActionsOptions,
} from './hooks/useBranchMenuActions';
export { useAheadBehindSync } from './hooks/useAheadBehindSync';
export { useFileChangedEvent } from './hooks/useFileChangedEvent';
export { useGitConsoleBridge } from './hooks/useGitConsoleBridge';
export { useRefreshGitInfo } from './hooks/useRefreshGitInfo';

// Components
export { default as BranchStatusBarWidget } from './components/BranchStatusBarWidget';
export { default as CommitDialog } from './components/CommitDialog';
export { default as DiffView } from './components/diff';
export { ConflictView } from './components/conflict';
export { default as GitControlPanel } from './components/GitControlPanel';
export { default as GitLogPanel } from './components/log-page/GitLogPanel';
export { default as PullRequestsPanel } from './components/PullRequestsPanel';
export { PRDetailView } from './components/pr-detail';
/**
 * PR 的子区块，供**其它域**在窄栏详情里复用（当前消费者：Tasks 面板的 PR / MR 区）。
 *
 * 只导出「自包含、无编辑动作」的两个：
 * - `FileStatsBar`：一行统计，宽度自适应（`files` 为空时自己返回 `null`）；
 * - `PRCommitList`：提交清单（纯展示，`onCommitClick` 可缺省）。
 *
 * `PRCommentList` 故意**不导出**：它带编辑 / 删除 / 反应回调，属于 PR 详情页的职责；
 * 在只读的窄栏里摆一个回不了言的评论区，等于承诺一个不存在的操作。
 */
export { default as FileStatsBar } from './components/pr-detail/FileStatsBar';
export { default as PRCommitList } from './components/pr-detail/PRCommitList';
