import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GitBranchRef } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import { flushMicrotasks } from '@/testing/async';

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  createWorktree: vi.fn(),
}));

vi.mock('@/shared/store/notificationStore', () => ({
  notify: mocks.notify,
}));
vi.mock('@/features/git/api/gitApi', () => ({
  createWorktree: mocks.createWorktree,
}));

import { useBranchMenuActions } from '../useBranchMenuActions';

const local = (name: string): GitBranchRef => ({ kind: 'local', name });
const remote = (remoteName: string, name: string): GitBranchRef => ({
  kind: 'remote',
  remote: remoteName,
  name,
});

function makeCommands(overrides: Record<string, unknown> = {}) {
  return {
    createBranch: vi.fn().mockResolvedValue(undefined),
    renameBranch: vi.fn().mockResolvedValue(undefined),
    deleteBranch: vi.fn().mockResolvedValue(undefined),
    mergeBranch: vi.fn().mockResolvedValue(undefined),
    rebaseBranch: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ProjectCommands;
}

function setup(overrides: Record<string, unknown> = {}) {
  const commands = (overrides.commands as ProjectCommands) ?? makeCommands();
  const props = {
    commands,
    projectId: 'p1',
    onRefresh: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  const view = renderHook(() => useBranchMenuActions(props));
  return { view, props, commands };
}

beforeEach(() => {
  mocks.notify.mockReset();
  mocks.createWorktree.mockReset().mockResolvedValue(undefined);
});

describe('useBranchMenuActions', () => {
  it('returns null when commands is null', () => {
    const { view } = setup({ commands: null });
    expect(view.result.current).toBeNull();
  });

  it('submitNewBranchFrom creates branch from right-clicked ref, refreshes, returns true', async () => {
    const { view, commands, props } = setup();
    let ok = false;
    await act(async () => {
      ok = (await view.result.current?.submitNewBranchFrom(
        remote('origin', 'feature'),
        '  feat/new  ',
      )) as boolean;
    });
    expect(ok).toBe(true);
    expect(commands.createBranch).toHaveBeenCalledWith('feat/new', 'origin/feature');
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('submitNewBranchFrom with blank name returns false without calling', async () => {
    const { view, commands } = setup();
    let ok = true;
    await act(async () => {
      ok = (await view.result.current?.submitNewBranchFrom(local('dev'), '   ')) as boolean;
    });
    expect(ok).toBe(false);
    expect(commands.createBranch).not.toHaveBeenCalled();
  });

  it('submitRename renames local branch by name', async () => {
    const { view, commands, props } = setup();
    let ok = false;
    await act(async () => {
      ok = (await view.result.current?.submitRename(local('dev'), '  develop ')) as boolean;
    });
    expect(ok).toBe(true);
    expect(commands.renameBranch).toHaveBeenCalledWith('dev', 'develop');
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('submitRename failure notifies and returns false without refresh', async () => {
    const commands = makeCommands({ renameBranch: vi.fn().mockRejectedValue(new Error('taken')) });
    const { view, props } = setup({ commands });
    let ok = true;
    await act(async () => {
      ok = (await view.result.current?.submitRename(local('dev'), 'develop')) as boolean;
    });
    expect(ok).toBe(false);
    expect(mocks.notify).toHaveBeenCalledWith(expect.stringContaining('taken'), 'error');
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('onMergeBranch merges branchRefLabel and refreshes on success', async () => {
    const { view, commands, props } = setup();
    await act(async () => {
      view.result.current?.onMergeBranch(remote('origin', 'feature'));
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.mergeBranch).toHaveBeenCalledWith('origin/feature');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('onRebaseBranch rebases onto branchRefLabel; failure notifies without refresh', async () => {
    const commands = makeCommands({ rebaseBranch: vi.fn().mockRejectedValue('conflict') });
    const { view, props } = setup({ commands });
    await act(async () => {
      view.result.current?.onRebaseBranch(local('dev'));
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(commands.rebaseBranch).toHaveBeenCalledWith('dev');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.notify).toHaveBeenCalledWith('conflict', 'error');
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('submitDelete ok: deletes without force, refreshes, returns ok', async () => {
    const { view, commands, props } = setup();
    let res: unknown;
    await act(async () => {
      res = await view.result.current?.submitDelete(local('dev'), false);
    });
    expect(res).toBe('ok');
    expect(commands.deleteBranch).toHaveBeenCalledWith('dev', false);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('submitDelete maps not-fully-merged error to unmerged without notify', async () => {
    const commands = makeCommands({
      deleteBranch: vi.fn().mockRejectedValue(new Error("error: branch 'dev' is not fully merged")),
    });
    const { view, props } = setup({ commands });
    let res: unknown;
    await act(async () => {
      res = await view.result.current?.submitDelete(local('dev'), false);
    });
    expect(res).toBe('unmerged');
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('submitDelete other errors notify and return error', async () => {
    const commands = makeCommands({ deleteBranch: vi.fn().mockRejectedValue(new Error('boom')) });
    const { view } = setup({ commands });
    let res: unknown;
    await act(async () => {
      res = await view.result.current?.submitDelete(local('dev'), false);
    });
    expect(res).toBe('error');
    expect(mocks.notify).toHaveBeenCalledWith(expect.stringContaining('boom'), 'error');
  });

  it('submitDelete force path: not-fully-merged error still notifies + error', async () => {
    const commands = makeCommands({
      deleteBranch: vi.fn().mockRejectedValue(new Error('branch not fully merged')),
    });
    const { view } = setup({ commands });
    let res: unknown;
    await act(async () => {
      res = await view.result.current?.submitDelete(local('dev'), true);
    });
    expect(res).toBe('error');
    expect(commands.deleteBranch).toHaveBeenCalledWith('dev', true);
    expect(mocks.notify).toHaveBeenCalled();
  });

  it('submitCheckoutInNewWorktree calls gitApi.createWorktree(projectId, path, branchName, false) and refreshes', async () => {
    const { view, props } = setup();
    let ok = false;
    await act(async () => {
      ok = (await view.result.current?.submitCheckoutInNewWorktree(
        local('dev'),
        ' /tmp/wt-dev ',
      )) as boolean;
    });
    expect(ok).toBe(true);
    expect(mocks.createWorktree).toHaveBeenCalledWith('p1', '/tmp/wt-dev', 'dev', false);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('passes through onPullCurrent / onPushBranch from options', () => {
    const onPullCurrent = vi.fn();
    const onPushBranch = vi.fn();
    const { view } = setup({ onPullCurrent, onPushBranch });
    expect(view.result.current?.onPullCurrent).toBe(onPullCurrent);
    expect(view.result.current?.onPushBranch).toBe(onPushBranch);
  });
});
