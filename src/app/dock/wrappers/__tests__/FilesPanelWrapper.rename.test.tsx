import { fireEvent, render as renderRTL, screen, act } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 文件树 Rename 的**生产接线级**验收：文件资源地址迁移（稳定 tab 实例 id）。
 *
 * 背景（任务 `12-14-opened-file-rename-tab-identity`）：`FilesPanelWrapper.handleRenamePath`
 * 曾经只调后端 `renamePath` + 刷新树 / git status，**从不写 `editorStore`** —— 重命名已打开
 * 的文件后，tab 仍叫旧名、`filePath` 仍指向不存在的旧地址，后续保存写回旧路径。
 *
 * 判据（本文件的护栏）：
 * - tab **实例 id 不变**、`editorLayout` 引用不变（布局 / React key / 视图快照的身份）；
 * - `title` / `data.fileName` / `data.filePath` 同步到新地址；
 * - 内容 / 脏状态 / 保存基线 / revision 原样保留（改名不重读文件）；
 * - 后端失败、或目标 FileRef 已打开时，**一个字段都不写**，且不迁移断点。
 *
 * 因此这里不 mock `FilesPanel`，走真实 Wrapper + 真实 store + 真实右键菜单 → 内联输入。
 */

const { invokeSpy } = vi.hoisted(() => ({ invokeSpy: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeSpy,
  convertFileSrc: vi.fn((p: string) => `asset://${p}`),
}));

vi.mock('@/features/file/hooks/useFileDrop', () => ({
  setDragFile: vi.fn(),
  useFileDrop: vi.fn(),
}));

import { FilesPanelWrapper } from '@/app/dock/wrappers/FilesPanelWrapper';
import { FileActionsProvider } from '@/features/editor/FileActionsContext';
import { useFileStore } from '@/features/file/store';
import { panelView } from '@/shared/dock';
import { useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useNotificationStore } from '@/shared/store/notificationStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { DirTreeResult, FileContent, FileTabData, Project, Tab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';
import { createDirNode as dirNode, createFileNode as fileNode } from '@/testing/factories';

const ROOT_PATH = '/demo';
const PROJECT_ID = 'p1';
const PROJECT: Project = {
  id: PROJECT_ID,
  name: 'demo',
  path: ROOT_PATH,
  environment: { type: 'Local' },
} as unknown as Project;

const TAB_KEY = WorkspaceSession.of(PROJECT_ID, null).key;

/** 根预扫（DEFAULT_TREE_DEPTH = 2）内的目录树：目录名只服务右键菜单寻址 */
const ROOT: DirTreeResult = {
  nodes: [
    fileNode('main.ts', 'main.ts'),
    fileNode('taken.ts', 'taken.ts'),
    dirNode('src', 'src', [fileNode('a.ts', 'src/a.ts'), dirNode('sub', 'src/sub')]),
    dirNode('other', 'other', [fileNode('c.ts', 'other/c.ts')]),
  ],
  truncated: false,
};

/** 一个真实的 file tab：地址恒为 canonical 绝对路径，id 是 opaque 稳定实例 id */
function makeFileTab(id: string, absPath: string, dataOverrides?: Partial<FileTabData>): Tab {
  const fileName = absPath.split('/').pop() ?? absPath;
  const content: FileContent = {
    path: absPath,
    content: 'export const x = 1;',
    size: 19,
    is_binary: false,
  };
  return {
    id,
    scope: { kind: 'workspace', session: WorkspaceSession.of(PROJECT_ID, null) },
    title: fileName,
    data: {
      kind: 'file',
      filePath: absPath,
      fileName,
      content,
      isDirty: false,
      ...dataOverrides,
    },
  } as Tab;
}

function tabById(id: string): Tab {
  const tab = useEditorStore.getState().tabs[TAB_KEY]?.tabs.find((t) => t.id === id);
  if (!tab) throw new Error(`tab not found: ${id}`);
  return tab;
}

function fileData(tab: Tab): FileTabData {
  if (tab.data.kind !== 'file') throw new Error(`tab ${tab.id} is not a file tab`);
  return tab.data;
}

/** 定位树上某个文件 / 目录行（可访问名 = 行内文本） */
function findRow(name: string): HTMLElement {
  const rows = screen.getAllByRole('treeitem');
  const row = rows.find((r) => r.textContent?.replace(/\s+/g, ' ').trim() === name);
  if (!row) throw new Error(`tree row not found: ${name} (rows: ${rows.length})`);
  return row;
}

/** 真实用户路径：右键 → Rename → 改输入 → Enter */
function renameViaContextMenu(from: string, to: string) {
  fireEvent.contextMenu(findRow(from));
  fireEvent.click(screen.getByText('Rename'));
  const input = screen.getByDisplayValue(from);
  fireEvent.change(input, { target: { value: to } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function renderWrapper() {
  const value = {
    onFileSelect: vi.fn().mockResolvedValue(true),
    onFileCloseTab: vi.fn(),
    onFileActivateTab: vi.fn(),
    onFileSave: vi.fn().mockResolvedValue(true),
    onFileSaveTab: vi.fn().mockResolvedValue(true),
  };
  return renderRTL(
    createElement(FileActionsProvider, { value }, createElement(FilesPanelWrapper)),
    { wrapper: createAppProviderWrapper() },
  );
}

/** 后端 `rename_path` 的成功应答（snake_case，与 Rust `RenameOutcome` 同形） */
function renameOutcome(oldPath: string, newPath: string, wasDir = false) {
  return { old_path: oldPath, new_path: newPath, was_dir: wasDir, breakpoints_migrated: 0 };
}

type InvokeArgs = { subPath?: string | null; path?: string; newName?: string; projectId?: string };

/** 默认后端：目录树 + 断点快照；`rename_path` 由各用例按需覆盖 */
function mockBackend(overrides: { rename?: (args: InvokeArgs) => Promise<unknown> } = {}) {
  invokeSpy.mockImplementation((cmd: string, args?: InvokeArgs) => {
    if (cmd === 'read_dir_tree') {
      return Promise.resolve(
        args?.subPath ? ({ nodes: [], truncated: false } as DirTreeResult) : ROOT,
      );
    }
    if (cmd === 'dap_get_breakpoints') return Promise.resolve([]);
    if (cmd === 'dap_get_breakpoints_muted') return Promise.resolve(false);
    if (cmd === 'rename_path') {
      return overrides.rename
        ? overrides.rename(args ?? {})
        : Promise.resolve(renameOutcome('main.ts', 'app.ts'));
    }
    return Promise.resolve(null);
  });
}

function callsOf(cmd: string) {
  return invokeSpy.mock.calls.filter(([name]) => name === cmd);
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(1200);

  invokeSpy.mockReset();
  mockBackend();

  useFileStore.getState().reset();
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useNotificationStore.getState().clearAll();
  useProjectStore.setState({ activeProject: PROJECT, activeProjectId: 'p1' as never, entries: {} });
  useWorkspaceStore.setState({ byProject: {} });
  useDockStore.getState().moveView(panelView('files'), 'left', 0);
  useDockStore.getState().activateView(panelView('files'));
  useDockStore.getState().setSlotExpanded('left', true);
});

describe('文件树 Rename：file tab 资源地址迁移（当前 bug 的主回归）', () => {
  it('改名已打开的文件：title / fileName / filePath 更新，tab.id 与布局引用不变', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab('file-tab:1', `${ROOT_PATH}/main.ts`));
    const layoutBefore = useEditorStore.getState().editorLayout;

    renameViaContextMenu('main.ts', 'app.ts');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(tabById('file-tab:1').title).toBe('app.ts');

    const migrated = tabById('file-tab:1');
    // AC1：同一 tab 位置立即显示新名字
    expect(migrated.title).toBe('app.ts');
    expect(fileData(migrated).fileName).toBe('app.ts');
    // AC3：保存目标已换成新路径
    expect(fileData(migrated).filePath).toBe(`${ROOT_PATH}/app.ts`);
    // AC2：稳定 tab 实例 id 与布局引用（顺序 / 前台 / surface 归属）不变
    expect(migrated.id).toBe('file-tab:1');
    expect(useEditorStore.getState().editorLayout).toBe(layoutBefore);

    const renameCalls = callsOf('rename_path');
    expect(renameCalls).toHaveLength(1);
    expect(renameCalls[0][1]).toMatchObject({ path: 'main.ts', newName: 'app.ts' });
  });

  it('目录改名：目录下所有已打开 tab 迁移到新目录，目录外 tab 不受影响', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab('file-tab:1', `${ROOT_PATH}/src/a.ts`));
    useEditorStore.getState().addTab(makeFileTab('file-tab:2', `${ROOT_PATH}/src/sub/b.ts`));
    useEditorStore.getState().addTab(makeFileTab('file-tab:3', `${ROOT_PATH}/other/c.ts`));
    const layoutBefore = useEditorStore.getState().editorLayout;

    mockBackend({ rename: () => Promise.resolve(renameOutcome('src', 'lib', true)) });

    renameViaContextMenu('src', 'lib');

    // AC5：后代保留相对后缀（段边界迁移，不是「拼一层」）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(fileData(tabById('file-tab:1')).filePath).toBe(`${ROOT_PATH}/lib/a.ts`);
    expect(fileData(tabById('file-tab:2')).filePath).toBe(`${ROOT_PATH}/lib/sub/b.ts`);
    expect(tabById('file-tab:2').title).toBe('b.ts');
    // 目录外文件不动
    expect(fileData(tabById('file-tab:3')).filePath).toBe(`${ROOT_PATH}/other/c.ts`);
    // 稳定 id 与布局引用不变
    expect(tabById('file-tab:1').id).toBe('file-tab:1');
    expect(useEditorStore.getState().editorLayout).toBe(layoutBefore);
    expect(callsOf('rename_path')).toHaveLength(1);
  });

  it('脏 tab：内容 / 脏状态 / 保存基线 / revision / 外部修改标记在迁移后原样保留', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    useEditorStore.getState().addTab(
      makeFileTab('file-tab:1', `${ROOT_PATH}/main.ts`, {
        content: { path: `${ROOT_PATH}/main.ts`, content: 'draft', size: 5, is_binary: false },
        savedContent: 'baseline',
        contentRevision: 7,
        isDirty: true,
        externallyModified: true,
      }),
    );

    renameViaContextMenu('main.ts', 'app.ts');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(tabById('file-tab:1').title).toBe('app.ts');

    // AC4：改名不重读文件，未保存编辑与脏状态保留
    const migrated = fileData(tabById('file-tab:1'));
    expect(migrated.isDirty).toBe(true);
    expect(migrated.savedContent).toBe('baseline');
    expect(migrated.contentRevision).toBe(7);
    expect(migrated.externallyModified).toBe(true);
    expect(migrated.content.content).toBe('draft');
  });
});

describe('文件树 Rename：失败与冲突时零写入', () => {
  it('后端 rename 失败：tab 完全不变，且不重新读取断点', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab('file-tab:1', `${ROOT_PATH}/main.ts`));
    const tabsBefore = useEditorStore.getState().tabs;
    const layoutBefore = useEditorStore.getState().editorLayout;

    mockBackend({
      rename: () => Promise.reject(new Error('A file or folder with that name already exists.')),
    });

    renameViaContextMenu('main.ts', 'app.ts');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useNotificationStore.getState().notifications[0]?.title).toBe('Rename');

    // AC8：后端失败 ⇒ 资源地址 / 标题 / 布局一字未动
    expect(useEditorStore.getState().tabs).toBe(tabsBefore);
    expect(useEditorStore.getState().editorLayout).toBe(layoutBefore);
    expect(tabById('file-tab:1').title).toBe('main.ts');
    expect(fileData(tabById('file-tab:1')).filePath).toBe(`${ROOT_PATH}/main.ts`);
    // 断点 projection 只在成功后才重读
    expect(callsOf('dap_get_breakpoints')).toHaveLength(0);
  });

  it('目标 FileRef 已打开：不调用后端 rename_path，两条 tab 都保持原样', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab('file-tab:1', `${ROOT_PATH}/main.ts`));
    useEditorStore.getState().addTab(makeFileTab('file-tab:2', `${ROOT_PATH}/taken.ts`));
    const tabsBefore = useEditorStore.getState().tabs;

    renameViaContextMenu('main.ts', 'taken.ts');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useNotificationStore.getState().notifications[0]?.message).toContain('already open');

    // AC7：身份预检在 IPC 之前拦住（不是「先改名再回滚」）
    expect(callsOf('rename_path')).toHaveLength(0);
    expect(useEditorStore.getState().tabs).toBe(tabsBefore);
    expect(tabById('file-tab:1').title).toBe('main.ts');
    expect(tabById('file-tab:2').title).toBe('taken.ts');
  });

  it('文件没有打开的 tab：改名成功且不报错（没有 tab 需要更新不是失败）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    // 该 Workspace 没有 tab 空间（用户从未打开任何文件）。
    renameViaContextMenu('main.ts', 'app.ts');

    // 走到断点重读 = 已越过迁移步骤（迁移失败会抛错、断点永不重读）。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(callsOf('dap_get_breakpoints')).toHaveLength(1);

    // 回归（2026-12-14 实测）：这里曾弹「the editor tabs could not be updated」假失败，
    // 把一次完全成功的改名报成需要用户「Reopen it」。
    expect(useNotificationStore.getState().notifications).toHaveLength(0);
    expect(callsOf('rename_path')).toHaveLength(1);
    expect(useEditorStore.getState().tabs).toEqual({});
  });

  it('磁盘改名成功但新地址已被另一条 tab 占用：仍报错（真冲突不得静默）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    // 只打开「目标地址」这条 tab，源文件没有 tab —— 预检（目标已打开）拦不到它，
    // 于是磁盘改名成功、迁移时才发现新地址撞上已有 tab。这是唯一真实的冲突形态。
    useEditorStore.getState().addTab(makeFileTab('file-tab:2', `${ROOT_PATH}/app.ts`));
    const tabsBefore = useEditorStore.getState().tabs;

    renameViaContextMenu('main.ts', 'app.ts');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(useNotificationStore.getState().notifications[0]?.message).toContain(
      'already open in the editor',
    );
    // 冲突时迁移整体拒绝：已有 tab 一字未动（不是半迁移）
    expect(useEditorStore.getState().tabs).toBe(tabsBefore);
    expect(callsOf('dap_get_breakpoints')).toHaveLength(0);
  });

  it('成功后经唯一入口重读断点 projection（dap_get_breakpoints 恰好一次）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('main.ts')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab('file-tab:1', `${ROOT_PATH}/main.ts`));

    renameViaContextMenu('main.ts', 'app.ts');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(callsOf('dap_get_breakpoints')).toHaveLength(1);
    // 项目身份与 rename 命令同源（后端断点迁移用的就是 workspace.project_id）
    expect(callsOf('dap_get_breakpoints')[0][1]).toMatchObject({ projectId: PROJECT_ID });
  });
});
