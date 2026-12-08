import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRemoteAuthRequest } from '@/features/connection/hooks/useRemoteAuthRequest';
import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

function remoteProject(id = 'p1', auth: AuthMethod = 'Unset'): Project {
  return {
    id: id as ProjectId,
    name: 'worker',
    path: '/srv/worker',
    environment: { type: 'Remote', host: 'box.example.com', port: 22, username: 'dev', auth },
  } as unknown as Project;
}

function seed(project: Project | null): void {
  useProjectStore.setState({
    projects: project ? [project] : [],
    activeProjectId: project?.id ?? null,
    activeProject: project,
  });
}

const saveSession = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  vi.clearAllMocks();
  saveSession.mockResolvedValue(undefined);
  seed(null);
});

describe('useRemoteAuthRequest · 判据来自 environment.auth（B2）', () => {
  it('重启后（无任何条目/副本）凭据为 Unset 时仍能给出待鉴权目标', () => {
    seed(remoteProject());
    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));

    expect(result.current.pendingAuthTarget).toEqual({
      projectId: 'p1',
      host: 'box.example.com',
      port: 22,
      username: 'dev',
    });
  });

  it('凭据已就绪（environment.auth 有值）时不再要求输入', () => {
    seed(remoteProject('p1', { Password: 'x' }));
    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));
    expect(result.current.pendingAuthTarget).toBeNull();
  });

  it('非远程项目不要求输入凭据', () => {
    seed({
      id: 'l1' as ProjectId,
      name: 'neeko',
      path: '/tmp/neeko',
      environment: { type: 'Local' },
    } as unknown as Project);
    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));
    expect(result.current.pendingAuthTarget).toBeNull();
  });

  it('取消只关闭对话框，不改凭据；requestRemoteAuth 可重新打开', () => {
    seed(remoteProject());
    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));
    expect(result.current.pendingAuthTarget).not.toBeNull();

    act(() => result.current.cancelRemoteAuth());
    expect(result.current.pendingAuthTarget).toBeNull();
    // 取消 ≠ 有凭据：环境里仍然是 Unset
    expect(useProjectStore.getState().activeProject?.environment).toMatchObject({ auth: 'Unset' });

    act(() => result.current.requestRemoteAuth());
    expect(result.current.pendingAuthTarget).not.toBeNull();
  });

  it('切换项目后取消标记不再作用于新项目（按 projectId 记账）', () => {
    seed(remoteProject('p1'));
    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));
    act(() => result.current.cancelRemoteAuth());
    expect(result.current.pendingAuthTarget).toBeNull();

    act(() => seed(remoteProject('p2')));
    expect(result.current.pendingAuthTarget?.projectId).toBe('p2');
  });
});

describe('useRemoteAuthRequest · handleRemoteAuthSuccess', () => {
  it('调命令 → 换掉 projects/activeProject → 落盘（凭据只写后端）', async () => {
    seed(remoteProject());
    const updated = remoteProject('p1', { KeyFile: '/home/dev/.ssh/id_ed25519' });
    invokeMock.mockResolvedValueOnce(updated);

    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));

    await act(async () => {
      await result.current.handleRemoteAuthSuccess({ KeyFile: '/home/dev/.ssh/id_ed25519' }, true);
    });

    expect(invokeMock).toHaveBeenCalledWith('set_remote_project_auth', {
      projectId: 'p1',
      auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
      remember: true,
    });
    expect(useProjectStore.getState().activeProject?.environment).toMatchObject({
      auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
    });
    expect(useProjectStore.getState().projects[0].environment).toMatchObject({
      auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
    });
    expect(saveSession).toHaveBeenCalledTimes(1);
    // 凭据就绪后对话框消失
    expect(result.current.pendingAuthTarget).toBeNull();
  });

  it('命令失败时不落半态：store 不变、不落盘、错误上抛', async () => {
    seed(remoteProject());
    invokeMock.mockRejectedValueOnce(new Error('backend rejected'));

    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));

    await act(async () => {
      await expect(
        result.current.handleRemoteAuthSuccess({ Password: 'x' }, false),
      ).rejects.toThrow('backend rejected');
    });

    expect(useProjectStore.getState().activeProject?.environment).toMatchObject({ auth: 'Unset' });
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('对非远程项目提交凭据是编程错误（命令不会被调用）', async () => {
    seed({
      id: 'l1' as ProjectId,
      name: 'neeko',
      path: '/tmp/neeko',
      environment: { type: 'Local' },
    } as unknown as Project);
    const { result } = renderHook(() => useRemoteAuthRequest(saveSession));

    await act(async () => {
      await expect(
        result.current.handleRemoteAuthSuccess({ Password: 'x' }, false),
      ).rejects.toThrow('remote project');
    });

    expect(invokeMock).not.toHaveBeenCalled();
  });
});
