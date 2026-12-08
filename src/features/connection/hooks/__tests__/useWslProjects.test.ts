import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useWslProjects } from '@/features/connection/hooks/useWslProjects';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ConnectionProjectInput } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

vi.mock('@/features/terminal/components/terminalCache', () => ({
  destroyTerminalsForProject: vi.fn(),
}));

const DISTRO = 'Ubuntu';

function wslInput(overrides: Partial<ConnectionProjectInput> = {}): ConnectionProjectInput {
  return {
    environment: { type: 'Wsl', distro: DISTRO },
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
    environment: { type: 'Wsl', distro: DISTRO },
  });
}

describe('useWslProjects', () => {
  const mockSaveSession = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    useProjectStore.setState({ projects: [], activeProjectId: null, activeProject: null });
  });

  it('初始状态为空', () => {
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.addToEntryId).toBeNull();
    expect(useProjectStore.getState().projects).toEqual([]);
  });

  it('handleEntryAdd：后端创建项目 → 追加 store → 落盘', async () => {
    invokeMock.mockResolvedValueOnce(createdProject());
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleEntryAdd(wslInput());
    });

    expect(invokeMock).toHaveBeenCalledWith(
      'add_connection_project',
      expect.objectContaining({
        name: 'app',
        path: '/home/user/app',
        environment: { type: 'Wsl', distro: DISTRO },
      }),
    );
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['created-1']);
    expect(mockSaveSession).toHaveBeenCalled();
  });

  it('handleEntryAdd：同一发行版追加第二个项目仍是一个分组', async () => {
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    invokeMock.mockResolvedValueOnce(createdProject('p1', '/home/user/a'));
    await act(async () => {
      await result.current.handleEntryAdd(wslInput({ name: 'a', path: '/home/user/a' }));
    });

    invokeMock.mockResolvedValueOnce(createdProject('p2', '/home/user/b'));
    await act(async () => {
      await result.current.handleEntryAdd(wslInput({ name: 'b', path: '/home/user/b' }));
    });

    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('handleEntryAdd：命令失败时不写 UI 状态', async () => {
    invokeMock.mockRejectedValueOnce(new Error('wsl unavailable'));
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    await act(async () => {
      await expect(result.current.handleEntryAdd(wslInput())).rejects.toThrow('wsl unavailable');
    });

    expect(useProjectStore.getState().projects).toEqual([]);
    expect(mockSaveSession).not.toHaveBeenCalled();
  });

  it('handleCloseProject 关闭活跃项目', () => {
    useProjectStore.setState({
      activeProjectId: 'p1' as ProjectId,
      activeProject: { id: 'p1' } as never,
    });

    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    act(() => {
      result.current.handleCloseProject(DISTRO, 'p1' as ProjectId);
    });

    expect(useProjectStore.getState().activeProjectId).toBeNull();
  });

  it('handleRemoveProject：后端删除 + 投影移除', async () => {
    useProjectStore.setState({ projects: [createdProject('p1')] });
    invokeMock.mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleRemoveProject(DISTRO, 'p1' as ProjectId);
    });

    expect(invokeMock).toHaveBeenCalledWith('remove_project', { projectId: 'p1' });
    expect(useProjectStore.getState().projects).toEqual([]);
  });

  it('handleRemoveEntry：连带删除该发行版下的全部项目（只删该分组的）', async () => {
    useProjectStore.setState({
      projects: [
        createdProject('p1', '/home/user/a'),
        createdProject('p2', '/home/user/b'),
        createProject({
          id: 'other' as ProjectId,
          name: 'other',
          path: '/home/user/other',
          environment: { type: 'Wsl', distro: 'Debian' },
        }),
      ],
    });
    invokeMock.mockResolvedValue(undefined);
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    await act(async () => {
      await result.current.handleRemoveEntry(DISTRO);
    });

    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['other']);
  });

  it('handleAddProject 打开对话框', () => {
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    act(() => {
      result.current.handleAddProject(DISTRO);
    });

    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.addToEntryId).toBe(DISTRO);
  });

  it('handleDialogClose 关闭对话框', () => {
    const { result } = renderHook(() => useWslProjects(mockSaveSession));

    act(() => {
      result.current.handleAddProject(DISTRO);
    });
    act(() => {
      result.current.handleDialogClose();
    });

    expect(result.current.dialogOpen).toBe(false);
    expect(result.current.addToEntryId).toBeNull();
  });

  describe('handleDragEnd', () => {
    const seed = () =>
      useProjectStore.setState({
        projects: [
          createdProject('p1', '/a'),
          createdProject('p2', '/b'),
          createdProject('p3', '/c'),
        ],
      });

    it('同一分组内正常排序', () => {
      seed();
      const { result } = renderHook(() => useWslProjects(mockSaveSession));

      act(() => {
        result.current.handleDragEnd(DISTRO, 'p1', 'p3');
      });

      expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['p2', 'p3', 'p1']);
    });

    it('拖拽到相同位置不做任何操作', () => {
      seed();
      const { result } = renderHook(() => useWslProjects(mockSaveSession));

      act(() => {
        result.current.handleDragEnd(DISTRO, 'p1', 'p1');
      });

      expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
    });

    it('排序后调用 saveSession 持久化', () => {
      seed();
      const { result } = renderHook(() => useWslProjects(mockSaveSession));

      act(() => {
        result.current.handleDragEnd(DISTRO, 'p1', 'p3');
      });

      expect(mockSaveSession).toHaveBeenCalledTimes(1);
    });
  });
});
