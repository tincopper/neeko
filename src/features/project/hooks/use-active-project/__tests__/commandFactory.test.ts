// @vitest-environment node
import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

import { invoke } from '@/testing/tauriCore';

import { createProjectCommands } from '../commandFactory';

// ────────────────────────────────────────────────────────────────────────────
// createProjectCommands — unified (projectId: string)
// ────────────────────────────────────────────────────────────────────────────

describe('createProjectCommands (Local)', () => {
  const projectId = 'proj-123';
  const commands = createProjectCommands({ projectId, worktreePath: null });
  const mockInvoke = vi.mocked(invoke);
  // wire 载荷：地址是一个 `workspace` 值对象（`WorkspaceSession` 的 JSON 投影），
  // 与 file 域同形 —— 不再有 projectId / worktreePath 两个独立字段。
  const payload = () => ({ workspace: { projectId, worktreePath: null } });
  const wtPayload = () => ({ workspace: { projectId, worktreePath: null } });
  /** 长操作带 Console 流式透传参数（无 runId 时显式 null）。 */
  const streamPayload = () => ({ ...wtPayload(), consoleRunId: null });

  beforeEach(() => mockInvoke.mockClear());

  it('refreshGitInfo should call get_git_info', async () => {
    await commands.refreshGitInfo();
    expect(mockInvoke).toHaveBeenCalledWith('get_git_info', wtPayload());
  });

  it('getAheadBehind should call get_ahead_behind', async () => {
    await commands.getAheadBehind();
    expect(mockInvoke).toHaveBeenCalledWith('get_ahead_behind', wtPayload());
  });

  it('stageFiles should call stage_files with filePaths', async () => {
    await commands.stageFiles(['src/foo.ts', 'src/bar.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('stage_files', {
      ...wtPayload(),
      filePaths: ['src/foo.ts', 'src/bar.ts'],
    });
  });

  it('unstageFiles should call unstage_files', async () => {
    await commands.unstageFiles(['src/foo.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('unstage_files', {
      ...wtPayload(),
      filePaths: ['src/foo.ts'],
    });
  });

  it('discardFiles should call discard_files', async () => {
    await commands.discardFiles(['src/foo.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('discard_files', {
      ...wtPayload(),
      filePaths: ['src/foo.ts'],
    });
  });

  it('commitFiles should call commit_files', async () => {
    await commands.commitFiles(['src/foo.ts'], 'fix: foo');
    expect(mockInvoke).toHaveBeenCalledWith('commit_files', {
      ...streamPayload(),
      filePaths: ['src/foo.ts'],
      message: 'fix: foo',
    });
  });

  it('fetch should call fetch', async () => {
    await commands.fetch();
    expect(mockInvoke).toHaveBeenCalledWith('fetch', streamPayload());
  });

  it('pull should call pull', async () => {
    await commands.pull();
    expect(mockInvoke).toHaveBeenCalledWith('pull', streamPayload());
  });

  it('push should call push with setUpstream default false', async () => {
    await commands.push();
    expect(mockInvoke).toHaveBeenCalledWith('push', {
      ...streamPayload(),
      setUpstream: false,
    });
  });

  it('push(true) should call push with setUpstream true', async () => {
    await commands.push(true);
    expect(mockInvoke).toHaveBeenCalledWith('push', {
      ...streamPayload(),
      setUpstream: true,
    });
  });

  it('fetchWithCredentials should call fetch_with_credentials', async () => {
    await commands.fetchWithCredentials('user', 'pass');
    expect(mockInvoke).toHaveBeenCalledWith('fetch_with_credentials', {
      ...streamPayload(),
      username: 'user',
      password: 'pass',
    });
  });

  it('pullWithCredentials should call pull_with_credentials', async () => {
    await commands.pullWithCredentials('user', 'pass');
    expect(mockInvoke).toHaveBeenCalledWith('pull_with_credentials', {
      ...streamPayload(),
      username: 'user',
      password: 'pass',
    });
  });

  it('pushWithCredentials should call push_with_credentials', async () => {
    await commands.pushWithCredentials(false, 'user', 'pass');
    expect(mockInvoke).toHaveBeenCalledWith('push_with_credentials', {
      ...streamPayload(),
      setUpstream: false,
      username: 'user',
      password: 'pass',
    });
  });

  it('checkoutBranch should call checkout_branch with a structured target', async () => {
    const branch = { kind: 'remote' as const, remote: 'origin', name: 'feature/login' };
    await commands.checkoutBranch(branch);
    expect(mockInvoke).toHaveBeenCalledWith('checkout_branch', {
      ...payload(),
      branch,
    });
  });

  it('createBranch should call create_branch', async () => {
    await commands.createBranch('feature/foo', 'main');
    expect(mockInvoke).toHaveBeenCalledWith('create_branch', {
      ...payload(),
      branchName: 'feature/foo',
      startPoint: 'main',
    });
  });

  it('deleteBranch should call delete_branch', async () => {
    await commands.deleteBranch('feature/foo');
    expect(mockInvoke).toHaveBeenCalledWith('delete_branch', {
      ...payload(),
      branchName: 'feature/foo',
    });
  });

  it('deleteBranch forwards force', async () => {
    await commands.deleteBranch('feature/foo', true);
    expect(mockInvoke).toHaveBeenCalledWith('delete_branch', {
      ...payload(),
      branchName: 'feature/foo',
      force: true,
    });
  });

  it('renameBranch should call rename_branch', async () => {
    await commands.renameBranch('dev', 'develop');
    expect(mockInvoke).toHaveBeenCalledWith('rename_branch', {
      ...payload(),
      oldName: 'dev',
      newName: 'develop',
    });
  });

  it('mergeBranch should call merge_branch with branchRef', async () => {
    await commands.mergeBranch('origin/feature');
    expect(mockInvoke).toHaveBeenCalledWith('merge_branch', {
      ...payload(),
      branchRef: 'origin/feature',
    });
  });

  it('rebaseBranch should call rebase_branch with branchRef', async () => {
    await commands.rebaseBranch('dev');
    expect(mockInvoke).toHaveBeenCalledWith('rebase_branch', {
      ...payload(),
      branchRef: 'dev',
    });
  });

  it('pushBranch should call push_branch with consoleRunId', async () => {
    await commands.pushBranch('feature/foo', 'run-1');
    expect(mockInvoke).toHaveBeenCalledWith('push_branch', {
      ...payload(),
      branchName: 'feature/foo',
      consoleRunId: 'run-1',
    });
  });

  it('pushBranch defaults consoleRunId to null', async () => {
    await commands.pushBranch('feature/foo');
    expect(mockInvoke).toHaveBeenCalledWith('push_branch', {
      ...payload(),
      branchName: 'feature/foo',
      consoleRunId: null,
    });
  });

  it('pushBranchWithCredentials should call push_branch_with_credentials', async () => {
    await commands.pushBranchWithCredentials('feature/foo', 'user', 'pass', 'run-2');
    expect(mockInvoke).toHaveBeenCalledWith('push_branch_with_credentials', {
      ...payload(),
      branchName: 'feature/foo',
      username: 'user',
      password: 'pass',
      consoleRunId: 'run-2',
    });
  });

  it('getCommitLog should call get_commit_log', async () => {
    await commands.getCommitLog(10, 0);
    expect(mockInvoke).toHaveBeenCalledWith('get_commit_log', {
      ...payload(),
      count: 10,
      skip: 0,
    });
  });

  it('getGitRefTree should call get_git_ref_tree', async () => {
    await commands.getGitRefTree();
    expect(mockInvoke).toHaveBeenCalledWith('get_git_ref_tree', payload());
  });

  it('queryCommitLog should pass the query through', async () => {
    const query = {
      revision: 'main',
      search: 'fix',
      author: null,
      since: null,
      until: null,
      path: null,
      skip: 0,
      limit: 50,
    };
    await commands.queryCommitLog(query);
    expect(mockInvoke).toHaveBeenCalledWith('query_commit_log', {
      ...payload(),
      query,
    });
  });

  it('getGitLogFilterOptions should call get_git_log_filter_options', async () => {
    await commands.getGitLogFilterOptions('main');
    expect(mockInvoke).toHaveBeenCalledWith('get_git_log_filter_options', {
      ...payload(),
      revision: 'main',
    });
  });

  it('getCommitBranches should call get_commit_branches', async () => {
    await commands.getCommitBranches('abc123');
    expect(mockInvoke).toHaveBeenCalledWith('get_commit_branches', {
      ...payload(),
      commitHash: 'abc123',
    });
  });

  it('getCommitDetail should call get_commit_detail', async () => {
    await commands.getCommitDetail('abc123');
    expect(mockInvoke).toHaveBeenCalledWith('get_commit_detail', {
      ...payload(),
      commitHash: 'abc123',
    });
  });

  it('getCommitFiles should call get_commit_files', async () => {
    await commands.getCommitFiles('abc123');
    expect(mockInvoke).toHaveBeenCalledWith('get_commit_files', {
      ...payload(),
      commitHash: 'abc123',
    });
  });

  it('getCommitFileDiff should call get_commit_file_diff', async () => {
    await commands.getCommitFileDiff('abc123', 'src/foo.ts');
    expect(mockInvoke).toHaveBeenCalledWith('get_commit_file_diff', {
      ...payload(),
      commitHash: 'abc123',
      filePath: 'src/foo.ts',
      collapse: true,
    });
  });

  it('getCommitFileDiff should pass collapse=false when requested', async () => {
    await commands.getCommitFileDiff('abc123', 'src/foo.ts', false);
    expect(mockInvoke).toHaveBeenCalledWith('get_commit_file_diff', {
      ...payload(),
      commitHash: 'abc123',
      filePath: 'src/foo.ts',
      collapse: false,
    });
  });

  it('cherryPick should call cherry_pick', async () => {
    await commands.cherryPick('abc123');
    expect(mockInvoke).toHaveBeenCalledWith('cherry_pick', {
      ...payload(),
      commitHash: 'abc123',
    });
  });

  it('revert should call revert', async () => {
    await commands.revert('abc123');
    expect(mockInvoke).toHaveBeenCalledWith('revert', {
      ...payload(),
      commitHash: 'abc123',
    });
  });

  it('createTag should call create_tag', async () => {
    await commands.createTag('v1.0');
    expect(mockInvoke).toHaveBeenCalledWith('create_tag', {
      ...payload(),
      // 后端字段名是 `name`（create_tag(workspace, name, message, target)）
      name: 'v1.0',
      // ProjectCommands.createTag 的 message 可选；缺省时落空串（后端 message 必填）
      message: '',
      target: null,
    });
  });

  it('createTag passes an explicit target commit', async () => {
    await commands.createTag('v1.0', 'release', 'abc123');
    expect(mockInvoke).toHaveBeenCalledWith('create_tag', {
      ...payload(),
      name: 'v1.0',
      message: 'release',
      target: 'abc123',
    });
  });

  it('resetToCommit should call reset_to_commit with the mode', async () => {
    await commands.resetToCommit('abc123', 'hard');
    expect(mockInvoke).toHaveBeenCalledWith('reset_to_commit', {
      ...payload(),
      commitHash: 'abc123',
      mode: 'hard',
    });
  });

  it('undoCommit should call undo_commit', async () => {
    await commands.undoCommit();
    expect(mockInvoke).toHaveBeenCalledWith('undo_commit', payload());
  });

  it('getHeadHash should call get_head_hash', async () => {
    await commands.getHeadHash();
    expect(mockInvoke).toHaveBeenCalledWith('get_head_hash', payload());
  });

  it('checkoutDetached should call checkout_detached', async () => {
    await commands.checkoutDetached('abc123');
    expect(mockInvoke).toHaveBeenCalledWith('checkout_detached', {
      ...payload(),
      commitHash: 'abc123',
    });
  });

  it('generateCommitMessage should call generate_commit_message', async () => {
    await commands.generateCommitMessage('opencode', ['src/foo.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('generate_commit_message', {
      ...wtPayload(),
      agentId: 'opencode',
      filePaths: ['src/foo.ts'],
    });
  });
});

describe('createProjectCommands with worktreePath', () => {
  const projectId = 'proj-123';
  const worktreePath = '/tmp/wt-feature';
  const commands = createProjectCommands({ projectId, worktreePath });
  const mockInvoke = vi.mocked(invoke);

  beforeEach(() => mockInvoke.mockClear());

  it('commitFiles should pass worktreePath', async () => {
    await commands.commitFiles(['src/foo.ts'], 'feat: foo');
    expect(mockInvoke).toHaveBeenCalledWith('commit_files', {
      workspace: { projectId, worktreePath },
      filePaths: ['src/foo.ts'],
      message: 'feat: foo',
      consoleRunId: null,
    });
  });

  it('stageFiles should pass worktreePath', async () => {
    await commands.stageFiles(['src/foo.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('stage_files', {
      workspace: { projectId, worktreePath },
      filePaths: ['src/foo.ts'],
    });
  });

  it('discardFiles should pass worktreePath', async () => {
    await commands.discardFiles(['src/foo.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('discard_files', {
      workspace: { projectId, worktreePath },
      filePaths: ['src/foo.ts'],
    });
  });

  it('push should pass worktreePath', async () => {
    await commands.push(true);
    expect(mockInvoke).toHaveBeenCalledWith('push', {
      workspace: { projectId, worktreePath },
      setUpstream: true,
      consoleRunId: null,
    });
  });

  it('generateCommitMessage should pass worktreePath', async () => {
    await commands.generateCommitMessage('opencode', ['src/foo.ts']);
    expect(mockInvoke).toHaveBeenCalledWith('generate_commit_message', {
      workspace: { projectId, worktreePath },
      agentId: 'opencode',
      filePaths: ['src/foo.ts'],
    });
  });
});
