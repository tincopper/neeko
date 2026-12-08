import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ConnectionProjectInput, GitInfo, Project } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import { useAppEntryAddRefresh } from '../useAppEntryAddRefresh';

const wslInput: ConnectionProjectInput = {
  environment: { type: 'Wsl', distro: 'Ubuntu' },
  name: 'app',
  path: '/home/user/app',
};

const remoteInput: ConnectionProjectInput = {
  environment: {
    type: 'Remote',
    host: 'build.example.com',
    port: 2222,
    username: 'dev',
    auth: { Password: 'x' },
  },
  name: 'app',
  path: '/srv/app',
};

function wslProject(id = 'p1', gitInfo: GitInfo | null = null): Project {
  return createProject({
    id: id as ProjectId,
    name: 'app',
    path: '/home/user/app',
    environment: { type: 'Wsl', distro: 'Ubuntu' },
    git_info: gitInfo,
  });
}

function remoteProject(id = 'p2', gitInfo: GitInfo | null = null): Project {
  return createProject({
    id: id as ProjectId,
    name: 'app',
    path: '/srv/app',
    environment: remoteInput.environment as Extract<Project['environment'], { type: 'Remote' }>,
    git_info: gitInfo,
  });
}

describe('useAppEntryAddRefresh', () => {
  it('刷新刚创建的 WSL 项目的 git（缺 git_info）', async () => {
    const handleWSLEntryAdd = vi.fn().mockResolvedValue(wslProject('p1'));
    const handleRefreshGit = vi.fn();
    const { result } = renderHook(() =>
      useAppEntryAddRefresh({
        handleWSLEntryAdd,
        wslActionsWrap: { handleRefreshGit },
        handleRemoteEntryAdd: vi.fn(),
        remoteActionsWrap: { handleRefreshGit: vi.fn() },
      }),
    );

    await act(async () => {
      await result.current.handleWslEntryAddRefresh(wslInput);
    });

    expect(handleWSLEntryAdd).toHaveBeenCalledWith(wslInput);
    expect(handleRefreshGit).toHaveBeenCalledWith('Ubuntu', 'p1');
  });

  it('项目已带 git_info 时不重复刷新', async () => {
    const handleRefreshGit = vi.fn();
    const { result } = renderHook(() =>
      useAppEntryAddRefresh({
        handleWSLEntryAdd: vi.fn().mockResolvedValue(wslProject('p1', {} as GitInfo)),
        wslActionsWrap: { handleRefreshGit },
        handleRemoteEntryAdd: vi.fn(),
        remoteActionsWrap: { handleRefreshGit: vi.fn() },
      }),
    );

    await act(async () => {
      await result.current.handleWslEntryAddRefresh(wslInput);
    });

    expect(handleRefreshGit).not.toHaveBeenCalled();
  });

  it('远端刷新按连接身份（host:port:username）+ 新建项目 id 发起', async () => {
    const remoteRefreshGit = vi.fn();
    const { result } = renderHook(() =>
      useAppEntryAddRefresh({
        handleWSLEntryAdd: vi.fn(),
        wslActionsWrap: { handleRefreshGit: vi.fn() },
        handleRemoteEntryAdd: vi.fn().mockResolvedValue(remoteProject('p2')),
        remoteActionsWrap: { handleRefreshGit: remoteRefreshGit },
      }),
    );

    await act(async () => {
      await result.current.handleRemoteEntryAddRefresh(remoteInput);
    });

    expect(remoteRefreshGit).toHaveBeenCalledWith('build.example.com:2222:dev', 'p2');
  });

  it('创建失败时不发起刷新，错误上抛', async () => {
    const remoteRefreshGit = vi.fn();
    const { result } = renderHook(() =>
      useAppEntryAddRefresh({
        handleWSLEntryAdd: vi.fn(),
        wslActionsWrap: { handleRefreshGit: vi.fn() },
        handleRemoteEntryAdd: vi.fn().mockRejectedValue(new Error('unreachable')),
        remoteActionsWrap: { handleRefreshGit: remoteRefreshGit },
      }),
    );

    await act(async () => {
      await expect(result.current.handleRemoteEntryAddRefresh(remoteInput)).rejects.toThrow(
        'unreachable',
      );
    });

    expect(remoteRefreshGit).not.toHaveBeenCalled();
  });
});
