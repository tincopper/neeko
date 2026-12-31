export interface Worktree {
  path: string;
  branch: string;
  head: string;
}

export type GitBranchRef =
  | { kind: 'local'; name: string }
  | { kind: 'remote'; remote: string; name: string };

export interface GitBranchInfo {
  current_branch: string;
  branches: GitBranchRef[];
  worktrees: Worktree[];
}

export interface GitInfo {
  current_branch: string;
  branches: GitBranchRef[];
  worktrees: Worktree[];
  git_provider: string;
  /**
   * 注意：**没有** changed_files / is_clean。未提交变更属于「每个工作树」
   * （HEAD / index / workdir 三者独立），经 `GitStatusSnapshot` 按 `workspace_key` 投递，
   * 存于 `projectStore.statuses`。放进这份 per-project 结构正是 worktree 视图
   * 串主仓内容的结构成因。
   */
}

export type ParsedRefKind = 'branch' | 'remote' | 'tag' | 'stash';

export interface ParsedRef {
  kind: ParsedRefKind;
  name: string;
}

/** Git 日志面板左侧引用树条目（kind 与后端 `GitRefEntry.kind` 一致）。 */
export interface GitRefEntry {
  name: string;
  kind: 'local' | 'remote' | 'tag';
  target_hash: string;
  /** Upstream tracking branch short name (local branches only). */
  upstream?: string | null;
}

export interface GitRefTree {
  /** detached HEAD / unborn 时为 null */
  current_branch: string | null;
  locals: GitRefEntry[];
  remotes: GitRefEntry[];
  tags: GitRefEntry[];
}

export interface AheadBehind {
  ahead: number;
  behind: number;
}
