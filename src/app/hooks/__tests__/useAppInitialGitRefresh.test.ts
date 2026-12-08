import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import { useAppInitialGitRefresh } from '../useAppInitialGitRefresh';

/**
 * 输入只有 `projectStore.projects`（没有连接条目、没有凭据门槛）。
 *
 * 历史缺陷：这里曾要求「条目命中 + `remoteAuthStore` 有凭据」，而条目重启后必然为空
 * ⇒ 整轮刷新一次都不跑，远程卡片的 git 信息永远停在空。凭据缺失由命令自身报错，
 * 不该被当成「要不要刷新」的判据。
 */
function seedProjects(projects: Project[]): void {
  useProjectStore.setState({ projects, activeProjectId: null, activeProject: null });
}

function wslProject(id: string, gitInfo: unknown = undefined): Project {
  return createProject({
    id: id as ProjectId,
    name: id,
    path: `/home/user/${id}`,
    environment: { type: 'Wsl', distro: 'Ubuntu' },
    git_info: gitInfo as never,
  });
}

function remoteProject(id: string, auth: AuthMethod = { Password: 'x' }): Project {
  return createProject({
    id: id as ProjectId,
    name: id,
    path: `/srv/${id}`,
    environment: {
      type: 'Remote',
      host: 'box.example.com',
      port: 22,
      username: 'dev',
      auth,
    },
    git_info: undefined as never,
  });
}

describe('useAppInitialGitRefresh', () => {
  beforeEach(() => {
    seedProjects([]);
  });

  it('refreshes git once for wsl and remote projects when ready', () => {
    seedProjects([wslProject('p1'), remoteProject('p2')]);
    const wslRefresh = vi.fn();
    const remoteRefresh = vi.fn();

    const { rerender } = renderHook(
      ({ initializing }) =>
        useAppInitialGitRefresh({
          initializing,
          wslActionsWrap: { handleRefreshGit: wslRefresh },
          remoteActionsWrap: { handleRefreshGit: remoteRefresh },
        }),
      { initialProps: { initializing: true } },
    );

    expect(wslRefresh).not.toHaveBeenCalled();
    rerender({ initializing: false });
    expect(wslRefresh).toHaveBeenCalledWith('Ubuntu', 'p1');
    expect(remoteRefresh).toHaveBeenCalledWith('box.example.com:22:dev', 'p2');
  });

  it('does not re-run after completion even when deps change (ref guard)', () => {
    seedProjects([wslProject('p1')]);
    const wslRefresh = vi.fn();
    const { rerender } = renderHook(
      ({ initializing }) =>
        useAppInitialGitRefresh({
          initializing,
          wslActionsWrap: { handleRefreshGit: wslRefresh },
          remoteActionsWrap: { handleRefreshGit: vi.fn() },
        }),
      { initialProps: { initializing: false } },
    );
    expect(wslRefresh).toHaveBeenCalledTimes(1);

    wslRefresh.mockClear();
    seedProjects([wslProject('p2')]);
    rerender({ initializing: false });
    expect(wslRefresh).not.toHaveBeenCalled();
  });

  it('refreshes remote projects even when credentials are unset (环境是唯一输入)', () => {
    // `Unset` = 「尚未输入凭据」。它不构成「不要刷新」的理由 —— 刷新失败会自己报错。
    seedProjects([remoteProject('p2', 'Unset')]);
    const remoteRefresh = vi.fn();
    renderHook(() =>
      useAppInitialGitRefresh({
        initializing: false,
        wslActionsWrap: { handleRefreshGit: vi.fn() },
        remoteActionsWrap: { handleRefreshGit: remoteRefresh },
      }),
    );
    expect(remoteRefresh).toHaveBeenCalledWith('box.example.com:22:dev', 'p2');
  });

  it('skips projects that already have git_info', () => {
    seedProjects([wslProject('p1', {})]);
    const wslRefresh = vi.fn();
    renderHook(() =>
      useAppInitialGitRefresh({
        initializing: false,
        wslActionsWrap: { handleRefreshGit: wslRefresh },
        remoteActionsWrap: { handleRefreshGit: vi.fn() },
      }),
    );
    expect(wslRefresh).not.toHaveBeenCalled();
  });

  it('ignores local projects', () => {
    seedProjects([
      createProject({
        id: 'local-1' as ProjectId,
        name: 'neeko',
        path: '/tmp/neeko',
        environment: { type: 'Local' },
        git_info: undefined as never,
      }),
    ]);
    const wslRefresh = vi.fn();
    const remoteRefresh = vi.fn();
    renderHook(() =>
      useAppInitialGitRefresh({
        initializing: false,
        wslActionsWrap: { handleRefreshGit: wslRefresh },
        remoteActionsWrap: { handleRefreshGit: remoteRefresh },
      }),
    );
    expect(wslRefresh).not.toHaveBeenCalled();
    expect(remoteRefresh).not.toHaveBeenCalled();
  });
});
