import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useRemoteProjects } from '@/features/connection/hooks/useRemoteProjects';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ConnectionProjectInput } from '@/shared/types';
import { remoteConnectionKey } from '@/shared/utils/connectionIdentity';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

vi.mock('@/features/terminal/components/terminalCache', () => ({
  destroyTerminalsForProject: vi.fn(),
}));

const HOST = '192.168.1.1';
const CONNECTION_KEY = remoteConnectionKey({ host: HOST, port: 22, username: 'user' });

function remoteInput(overrides: Partial<ConnectionProjectInput> = {}): ConnectionProjectInput {
  return {
    environment: {
      type: 'Remote',
      host: HOST,
      port: 22,
      username: 'user',
      auth: { Password: 'secret' },
    },
    name: 'app',
    path: '/home/user/app',
    agentId: null,
    ide: null,
    avatarColor: null,
    ...overrides,
  };
}

function createdProject(id = 'created-1', path = '/home/user/app') {
  return createProject({
    id: id as ProjectId,
    name: path.split('/').pop() ?? 'app',
    path,
    environment: {
      type: 'Remote',
      host: HOST,
      port: 22,
      username: 'user',
      auth: { Password: 'secret' },
    },
  });
}

describe('useRemoteProjects', () => {
  const mockSaveSession = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.setState({ projects: [], activeProjectId: null, activeProject: null });
  });

  it('初始状态为空', () => {
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.addToEntryId).toBeNull();
    expect(useProjectStore.getState().projects).toEqual([]);
  });

  it('handleEntryAdd：后端创建项目 → 追加 store → 落盘', async () => {
    invokeMock.mockResolvedValueOnce(createdProject());
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleEntryAdd(remoteInput());
    });

    expect(invokeMock).toHaveBeenCalledWith(
      'add_connection_project',
      expect.objectContaining({ name: 'app', path: '/home/user/app' }),
    );
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['created-1']);
    expect(mockSaveSession).toHaveBeenCalled();
  });

  it('handleEntryAdd：同一连接追加第二个项目仍是一个分组（分组由环境派生）', async () => {
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    invokeMock.mockResolvedValueOnce(createdProject('p1', '/home/user/a'));
    await act(async () => {
      await result.current.handleEntryAdd(remoteInput({ name: 'a', path: '/home/user/a' }));
    });

    invokeMock.mockResolvedValueOnce(createdProject('p2', '/home/user/b'));
    await act(async () => {
      await result.current.handleEntryAdd(remoteInput({ name: 'b', path: '/home/user/b' }));
    });

    expect(useProjectStore.getState().projects).toHaveLength(2);
  });

  it('handleEntryAdd：命令失败时不写 UI 状态', async () => {
    invokeMock.mockRejectedValueOnce(new Error('unreachable'));
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    await act(async () => {
      await expect(result.current.handleEntryAdd(remoteInput())).rejects.toThrow('unreachable');
    });

    expect(useProjectStore.getState().projects).toEqual([]);
    expect(mockSaveSession).not.toHaveBeenCalled();
  });

  it('handleEntryAdd 把 rememberCredentials 透传给命令（凭据落盘策略）', async () => {
    invokeMock.mockResolvedValueOnce(createdProject());
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleEntryAdd(remoteInput({ rememberCredentials: true }));
    });

    expect(invokeMock).toHaveBeenCalledWith(
      'add_connection_project',
      expect.objectContaining({ rememberCredentials: true }),
    );
  });

  it('handleCloseProject 关闭活跃项目', () => {
    useProjectStore.setState({
      activeProjectId: 'rp1' as ProjectId,
      activeProject: { id: 'rp1' } as never,
    });

    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    act(() => {
      result.current.handleCloseProject(CONNECTION_KEY, 'rp1' as ProjectId);
    });

    expect(useProjectStore.getState().activeProjectId).toBeNull();
  });

  it('handleRemoveProject：后端删除 + 投影移除', async () => {
    useProjectStore.setState({ projects: [createdProject('rp1')] });
    invokeMock.mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleRemoveProject(CONNECTION_KEY, 'rp1' as ProjectId);
    });

    expect(invokeMock).toHaveBeenCalledWith('remove_project', { projectId: 'rp1' });
    expect(useProjectStore.getState().projects).toEqual([]);
  });

  it('handleRemoveEntry：删除该连接下的全部项目（无需确认时直接执行）', async () => {
    useProjectStore.setState({
      projects: [createdProject('p1', '/home/user/a'), createdProject('p2', '/home/user/b')],
    });
    invokeMock.mockResolvedValue(undefined);
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleRemoveEntry(CONNECTION_KEY);
    });

    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(useProjectStore.getState().projects).toEqual([]);
    expect(mockSaveSession).toHaveBeenCalled();
  });

  it('handleRemoveEntry：用户取消二次确认时什么都不删（AC7）', async () => {
    const projects = [createdProject('p1', '/home/user/a'), createdProject('p2', '/home/user/b')];
    useProjectStore.setState({ projects });
    const confirmRemoval = vi.fn().mockResolvedValue(false);
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession, confirmRemoval));

    await act(async () => {
      await result.current.handleRemoveEntry(CONNECTION_KEY);
    });

    expect(confirmRemoval).toHaveBeenCalledTimes(1);
    expect(confirmRemoval.mock.calls[0][0]).toContain('2 projects');
    expect(invokeMock).not.toHaveBeenCalled();
    expect(useProjectStore.getState().projects).toHaveLength(2);
  });

  it('handleRemoveEntry：用户确认后才执行删除（AC7）', async () => {
    useProjectStore.setState({ projects: [createdProject('p1')] });
    invokeMock.mockResolvedValue(undefined);
    const confirmRemoval = vi.fn().mockResolvedValue(true);
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession, confirmRemoval));

    await act(async () => {
      await result.current.handleRemoveEntry(CONNECTION_KEY);
    });

    expect(confirmRemoval).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith('remove_project', { projectId: 'p1' });
  });

  it('handleAddProject 打开对话框', () => {
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    act(() => {
      result.current.handleAddProject(CONNECTION_KEY);
    });

    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.addToEntryId).toBe(CONNECTION_KEY);
  });

  it('handleDialogClose 关闭对话框', () => {
    const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

    act(() => {
      result.current.handleAddProject(CONNECTION_KEY);
    });
    act(() => {
      result.current.handleDialogClose();
    });

    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.addToEntryId).toBeNull();
  });

  describe('handleDragEnd', () => {
    function seedThree() {
      useProjectStore.setState({
        projects: [
          createdProject('p1', '/a'),
          createdProject('p2', '/b'),
          createdProject('p3', '/c'),
        ],
      });
    }

    it('同一连接内正常排序', () => {
      seedThree();
      const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

      act(() => {
        result.current.handleDragEnd(CONNECTION_KEY, 'p1', 'p3');
      });

      expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['p2', 'p3', 'p1']);
    });

    it('拖拽到相同位置不做任何操作', () => {
      seedThree();
      const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

      act(() => {
        result.current.handleDragEnd(CONNECTION_KEY, 'p1', 'p1');
      });

      expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    });

    it('排序后调用 saveSession 持久化', () => {
      seedThree();
      const { result } = renderHook(() => useRemoteProjects(mockSaveSession));

      act(() => {
        result.current.handleDragEnd(CONNECTION_KEY, 'p1', 'p3');
      });

      expect(mockSaveSession).toHaveBeenCalledTimes(1);
    });
  });
});
