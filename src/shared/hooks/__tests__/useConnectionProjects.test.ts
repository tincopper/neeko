import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useConnectionProjects } from '@/shared/hooks/useConnectionProjects';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ConnectionProjectInput } from '@/shared/types/connection';
import type { Project } from '@/shared/types/project';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

vi.mock('@/features/terminal/components/terminalCache', () => ({
  destroyTerminalsForProject: vi.fn(),
}));

function createdProject(): Project {
  return createProject({
    id: 'created-1' as ProjectId,
    name: 'app',
    path: '/srv/app',
    environment: {
      type: 'Remote',
      host: 'build.example.com',
      port: 2222,
      username: 'dev',
      auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
    },
  });
}

const remoteInput: ConnectionProjectInput = {
  environment: {
    type: 'Remote',
    host: 'build.example.com',
    port: 2222,
    username: 'dev',
    auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
  },
  name: 'app',
  path: '/srv/app',
  agentId: null,
  ide: null,
  avatarColor: null,
};

describe('useConnectionProjects · handleEntryAdd', () => {
  const saveSession = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.setState({ projects: [], activeProjectId: null, activeProject: null });
  });

  it('先经 add_connection_project 建立项目，再追加 projectStore 并落盘', async () => {
    const project = createdProject();
    invokeMock.mockResolvedValueOnce(project);

    const { result } = renderHook(() =>
      useConnectionProjects({ environment: 'remote', saveSession }),
    );

    await act(async () => {
      await result.current.handleEntryAdd(remoteInput);
    });

    expect(invokeMock).toHaveBeenCalledWith('add_connection_project', {
      name: 'app',
      path: '/srv/app',
      environment: remoteInput.environment,
      agentId: null,
      ide: null,
      avatarColor: null,
      // 默认不记住凭据（D1）：勾选框才置 true
      rememberCredentials: false,
    });
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['created-1']);
    expect(saveSession).toHaveBeenCalledTimes(1);
  });

  it('命令失败时不落半态：store 不变、不落盘、错误上抛', async () => {
    invokeMock.mockRejectedValueOnce(new Error('remote unreachable'));

    const { result } = renderHook(() =>
      useConnectionProjects({ environment: 'remote', saveSession }),
    );

    await act(async () => {
      await expect(result.current.handleEntryAdd(remoteInput)).rejects.toThrow(
        'remote unreachable',
      );
    });

    expect(useProjectStore.getState().projects).toEqual([]);
    expect(saveSession).not.toHaveBeenCalled();
  });
});
