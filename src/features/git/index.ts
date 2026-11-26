// Types
export type {
  FileChange,
  Worktree,
  GitBranchInfo,
  GitInfo,
  CommitEntry,
  CommitDetail,
  CommitFileChange,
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
export { default as PullRequestsPanel } from './components/PullRequestsPanel';
export { PRDetailView } from './components/pr-detail';
