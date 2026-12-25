// SaveFileDialog：closeAfterSave 闭环 —— 保存成功且带标记 → 自动关 tab；
// 取消 / 保存失败 / 未带标记 → 不关。
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { activeTabIdOf, useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { FileTabData, Tab } from '@/shared/types';
import type { Project } from '@/shared/types/project';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

const { saveNewFileMock, closeEditorTabMock, refreshWorkspaceStatusMock } = vi.hoisted(() => ({
  saveNewFileMock: vi.fn(),
  closeEditorTabMock: vi.fn(),
  refreshWorkspaceStatusMock: vi.fn(),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readDirTree: vi.fn(() => Promise.resolve({ nodes: [], truncated: false })),
  saveNewFile: saveNewFileMock,
}));
vi.mock('@/features/git/utils/gitStatus', () => ({
  refreshWorkspaceStatus: refreshWorkspaceStatusMock,
}));
vi.mock('@/features/terminal', () => ({
  // 忠实模拟真实 closeEditorTab（terminalTabCleanup）：PTY 清理 + 从 store 移除 tab。
  // 测试需观察 store 级关闭效果（源 tab 移除 / 目标 id 唯一），纯记录式 mock 不够。
  closeEditorTab: closeEditorTabMock.mockImplementation((projectId: string, tabId: string) => {
    useEditorStore.getState().closeTab(projectId, tabId);
  }),
}));

import { useSaveAsStore, type SaveAsRequest } from '../../store/saveAsStore';
import SaveFileDialog from '../SaveFileDialog';

/** 测试身份源：项目 id → WorkspaceSession（主仓形态）。 */
function mkSession(projectId: string) {
  return WorkspaceSession.of(projectId, null);
}

const activeProject = {
  id: 'p1',
  name: 'p1',
  path: '/repo',
  git_info: null,
  selected_agents: [],
  selected_ide: null,
  active_view: 'Terminal',
  collapsed: false,
} as Project;

function makeUntitledTab(id: string, overrides: Partial<FileTabData> = {}): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: mkSession('p1') },
    title: id,
    data: {
      kind: 'file',
      // 生产构造点（createUntitledFileTab）：untitled tab **尚无资源地址**。
      filePath: '',
      fileName: id,
      content: { path: '', content: 'hello', size: 5, is_binary: false },
      isDirty: true,
      isUntitled: true,
      untitledName: id,
      ...overrides,
    },
  };
}

function makeRequest(overrides: Partial<SaveAsRequest> = {}): SaveAsRequest {
  return {
    tabId: 'u1',
    tabKey: WorkspaceSession.of('p1', null).key,
    projectId: 'p1',
    content: 'hello',
    defaultDirectory: '/repo',
    defaultFilename: 'Untitled-1',
    ...overrides,
  };
}

function renderDialog(req: SaveAsRequest | null) {
  act(() => {
    useSaveAsStore.setState({ request: req });
  });
  return render(<SaveFileDialog />);
}

describe('SaveFileDialog closeAfterSave', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
    useProjectStore.setState({ activeProject });
    useWorkspaceStore.setState({ byProject: {} });
    saveNewFileMock.mockResolvedValue('notes/Untitled-1.ts');
  });

  it('保存成功且 closeAfterSave=true → 自动关闭该 tab', async () => {
    act(() => {
      useEditorStore.getState().addTab(makeUntitledTab('u1', { untitledName: 'Untitled-1' }));
    });
    renderDialog(makeRequest({ closeAfterSave: true }));

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByDisplayValue('Untitled-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    // 稳定 tab id：Save As 只迁移资源地址，不换 tab 实例身份 —— 关闭也按同一个 id 触发。
    expect(closeEditorTabMock).toHaveBeenCalledWith(WorkspaceSession.of('p1', null).key, 'u1');
    expect(saveNewFileMock).toHaveBeenCalledWith(
      { projectId: 'p1', worktreePath: null },
      '/repo',
      'Untitled-1',
      'hello',
    );
    // 关闭确认链路：保存成功 → 按同一个 id 关闭，不残留任何 tab
    expect(useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key]!.tabs).toHaveLength(
      0,
    );
    // 对话框请求已消费
    expect(useSaveAsStore.getState().request).toBeNull();
  });

  it('保存成功但未带 closeAfterSave（Ctrl+S 链路）→ 不关 tab，且地址已迁移到新路径', async () => {
    act(() => {
      useEditorStore.getState().addTab(makeUntitledTab('u1', { untitledName: 'Untitled-1' }));
    });
    renderDialog(makeRequest());

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByDisplayValue('Untitled-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useSaveAsStore.getState().request).toBeNull();
    expect(closeEditorTabMock).not.toHaveBeenCalled();
    // tab 实例身份不变（仍激活同一个 id），资源地址与标题迁到新路径
    expect(activeTabIdOf(WorkspaceSession.of('p1', null).key)).toBe('u1');
    const tab = useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key]!.tabs[0];
    expect(tab.id).toBe('u1');
    expect(tab.title).toBe('Untitled-1.ts');
    expect(tab.data).toMatchObject({
      filePath: '/repo/notes/Untitled-1.ts',
      fileName: 'Untitled-1.ts',
      isUntitled: false,
      isDirty: false,
    });
  });

  it('取消 Save As → 不关 tab，请求清除', async () => {
    renderDialog(makeRequest({ closeAfterSave: true }));

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByDisplayValue('Untitled-1');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(useSaveAsStore.getState().request).toBeNull();
    expect(closeEditorTabMock).not.toHaveBeenCalled();
    expect(saveNewFileMock).not.toHaveBeenCalled();
  });

  it('保存失败 → 不关 tab，显示错误', async () => {
    saveNewFileMock.mockRejectedValue(new Error('disk full'));
    renderDialog(makeRequest({ closeAfterSave: true }));

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByDisplayValue('Untitled-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('disk full')).toBeInTheDocument();
    expect(closeEditorTabMock).not.toHaveBeenCalled();
  });

  it('worktree 激活：canonical 根对齐 worktree（与 saveNewFile 的 Workspace 寻址一致）', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p1', '/wt');
    act(() => {
      useEditorStore.getState().addTab(makeUntitledTab('u1', { untitledName: 'Untitled-1' }));
    });
    renderDialog(makeRequest());

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByDisplayValue('Untitled-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(saveNewFileMock).toHaveBeenCalledWith(
      { projectId: 'p1', worktreePath: '/wt' },
      '/repo',
      'Untitled-1',
      'hello',
    );
    // 刷新按**Workspace**定址（不是「项目 + 现取的全局镜像」）
    expect(refreshWorkspaceStatusMock).toHaveBeenCalledWith(WorkspaceSession.of('p1', '/wt').key);
    expect(
      useEditorStore.getState().tabs[WorkspaceSession.of('p1', null).key]!.tabs[0].data,
    ).toMatchObject({ filePath: '/wt/notes/Untitled-1.ts' });
  });

  it('Save As 目标路径已在另一 tab 打开 → 关源 tab、激活既有 tab、不残留脱钩 tab', async () => {
    // 目标 FileRef 已被既有 tab 占用 → 资源迁移必然冲突；磁盘已被新内容覆盖，
    // 若仍强行迁移会残留同一 FileRef 的两条 tab，且 close/activate 落到错误身份。
    act(() => {
      useEditorStore.getState().addTab({
        id: 'file-tab:target',
        scope: { kind: 'workspace', session: mkSession('p1') },
        title: 'Untitled-1.ts',
        data: {
          kind: 'file',
          filePath: '/repo/notes/Untitled-1.ts',
          fileName: 'Untitled-1.ts',
          content: { path: '/repo/notes/Untitled-1.ts', content: 'old', size: 3, is_binary: false },
          isDirty: false,
        },
      });
      useEditorStore.getState().addTab(makeUntitledTab('u1', { untitledName: 'Untitled-1' }));
    });
    renderDialog(makeRequest());

    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByDisplayValue('Untitled-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useSaveAsStore.getState().request).toBeNull();
    // 源 untitled tab 被关闭，不残留脱钩 tab
    expect(
      useEditorStore
        .getState()
        .tabs[WorkspaceSession.of('p1', null).key]!.tabs.some((t) => t.id === 'u1'),
    ).toBe(false);
    // 既有目标 tab 被激活（非重复新 tab）
    expect(activeTabIdOf(WorkspaceSession.of('p1', null).key)).toBe('file-tab:target');
    expect(
      useEditorStore
        .getState()
        .tabs[
          WorkspaceSession.of('p1', null).key
        ]!.tabs.filter((t) => t.data.kind === 'file' && t.data.filePath === '/repo/notes/Untitled-1.ts'),
    ).toHaveLength(1);
    expect(closeEditorTabMock).toHaveBeenCalledWith(WorkspaceSession.of('p1', null).key, 'u1');
  });
});
