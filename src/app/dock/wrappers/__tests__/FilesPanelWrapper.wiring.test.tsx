import { act, fireEvent, render as renderRTL, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 生产接线级验收（Block-1 的护栏）。
 *
 * 背景：「当前激活文件」的唯一权威是 tab 空间（`editorLayout` → `tabs`），
 * 派生点是 `useLocateFileInTree`。历史上 `FilesPanelWrapper` 从
 * `useFileStore.activeFilePath` 取值 —— 那个字段**从未有任何写入者**（恒为 null），
 * 于是 chevron 之外的视觉反馈全部失效：
 *   · 头部身份恒为项目（不随打开的文件切换）
 *   · `buildFileTreeView` 的 `is_active` 盖章永不命中 → accent 高亮失效
 *   · `useDirExpansion` 的激活文件联动永不触发
 *
 * 既有面板级测试都**直接注入 `activeFilePath` prop**，绕过了这条断链，所以全绿也
 * 掩盖了缺陷（判据与消费点不同语义）。本文件因此**不 mock FilesPanel**，走真实
 * Wrapper + 真实 store + 真实 tab 空间，确保接线本身被测到。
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
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import { panelView } from '@/shared/dock';
import { useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { DirTreeResult, Project, Tab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';
import { createDirNode as dirNode, createFileNode as fileNode } from '@/testing/factories';

const ROOT_PATH = '/demo';
const PROJECT: Project = {
  id: 'p1',
  name: 'demo',
  path: ROOT_PATH,
  environment: { type: 'Local' },
} as unknown as Project;

const TAB_KEY = WorkspaceSession.of('p1', null).key;

/** 根预扫深度内的目录树：src/deep 存在但未预扫内容 */
const ROOT: DirTreeResult = {
  nodes: [dirNode('src', 'src', [dirNode('deep', 'src/deep')])],
  truncated: false,
};
const SRC: DirTreeResult = {
  nodes: [dirNode('deep', 'src/deep')],
  truncated: false,
};
const DEEP: DirTreeResult = {
  nodes: [fileNode('a.ts', 'src/deep/a.ts')],
  truncated: false,
};

/** 一个真实的 file tab（scope 必须是 workspace，文件 tab 恒为 canonical 绝对路径） */
function makeFileTab(relPath = 'src/deep/a.ts'): Tab {
  const workspace = WorkspaceSession.of('p1', null);
  const absPath = `${ROOT_PATH}/${relPath}`;
  const name = relPath.split('/').pop() ?? relPath;
  return {
    id: `${TAB_KEY}:${absPath}`,
    scope: { kind: 'workspace', session: workspace },
    title: name,
    data: {
      kind: 'file',
      filePath: absPath,
      fileName: name,
      content: {
        content: 'export const a = 1;',
        language: 'typescript',
        is_binary: false,
      } as never,
      isDirty: false,
    },
  } as Tab;
}

/** 工作区外只读文件 tab（External Libraries 打开的文件） */
function makeExternalFileTab(filePath: string): Tab {
  const workspace = WorkspaceSession.of('p1', null);
  const name = filePath.split('/').pop() ?? filePath;
  return {
    id: `${TAB_KEY}:${filePath}`,
    scope: { kind: 'workspace', session: workspace },
    title: name,
    data: {
      kind: 'file',
      filePath,
      fileName: name,
      content: {
        content: 'package fmt\n',
        language: 'go',
        is_binary: false,
      } as never,
      isDirty: false,
      readOnly: true,
      origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
    },
  } as Tab;
}

/**
 * 定位树上某个文件行。
 *
 * 用可访问名（treeitem 的 accessible name = 内部文本）而非 querySelector ——
 * 既避开头部同名文本，也符合 `testing-library/no-node-access`。
 */
function findRow(name: string): HTMLElement {
  const rows = screen.getAllByRole('treeitem');
  const row = rows.find((r) => r.textContent?.replace(/\s+/g, ' ').trim() === name);
  if (!row) throw new Error(`tree row not found: ${name} (rows: ${rows.length})`);
  return row;
}

/** 行内文件名标签（accent 色盖章点） */
function rowLabel(row: HTMLElement): HTMLElement {
  return within(row).getByText(/./);
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** 生产接线：Wrapper 依赖 FileActionsContext（dock 面板在 App 中就这么挂载） */
function renderWrapper(extra?: ReactNode) {
  const value = {
    onFileSelect: vi.fn().mockResolvedValue(true),
    onFileCloseTab: vi.fn(),
    onFileActivateTab: vi.fn(),
    onFileSave: vi.fn().mockResolvedValue(true),
    onFileSaveTab: vi.fn().mockResolvedValue(true),
  };
  const child = extra
    ? createElement('div', null, createElement(FilesPanelWrapper), extra)
    : createElement(FilesPanelWrapper);
  const view = renderRTL(createElement(FileActionsProvider, { value }, child), {
    wrapper: createAppProviderWrapper(),
  });
  return { ...view, onFileSelect: value.onFileSelect };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(1200);

  invokeSpy.mockReset();
  invokeSpy.mockImplementation((cmd: string, args?: { subPath?: string | null }) => {
    if (cmd === 'read_dir_tree') {
      const sub = args?.subPath ?? null;
      if (sub === null) return Promise.resolve(ROOT);
      if (sub === 'src') return Promise.resolve(SRC);
      if (sub === 'src/deep') return Promise.resolve(DEEP);
      return Promise.resolve({ nodes: [], truncated: false } as DirTreeResult);
    }
    return Promise.resolve(null);
  });

  useFileStore.getState().reset();
  useExternalRootsStore.getState().reset();
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useProjectStore.setState({ activeProject: PROJECT, activeProjectId: 'p1' as never, entries: {} });
  useWorkspaceStore.setState({ byProject: {} });
  // 面板可见性门控 = isViewVisible（槽前台 + 展开）：把 files 拎到左槽前台
  // （FilesPanelWrapper 本身不关心视图在哪个槽，只要「可见」）
  useDockStore.getState().moveView(panelView('files'), 'left', 0);
  useDockStore.getState().activateView(panelView('files'));
  useDockStore.getState().setSlotExpanded('left', true);
});

describe('FilesPanel 生产接线：激活文件来自 tab 空间（Block-1 护栏）', () => {
  it('打开 file tab 后：目标行获得 is_active 高亮（不再读恒为 null 的 store 字段）', async () => {
    renderWrapper();

    // 首屏根目录加载
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    // 用户在编辑器里打开 src/deep/a.ts（唯一权威 = tab 空间）
    useEditorStore.getState().addTab(makeFileTab());

    // tab 变化驱动:祖先链展开 + 加载 + 高亮
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('a.ts')).toBeInTheDocument();

    const row = findRow('a.ts');
    // aria-selected 反映高亮态（可访问性契约）
    expect(row).toHaveAttribute('aria-selected', 'true');
    // is_active 盖章命中 → 行携带 data-active（**稳定契约**）
    expect(row).toHaveAttribute('data-active', 'true');
    // 名字色与激活态无关：高亮行一徥回中性前景色（详 gitFileDecoration 的
    // statusToNameColorClass 注释 —— 曾经此处是 text-accent，而那是 12% 透明底色）
    expect(rowLabel(row)).toHaveClass('text-text-primary');
  });

  it('打开 file tab 后：头部仍显示项目名与项目路径（不跟随文件切换）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab());

    // 树行已高亮（接线生效）—— 但头部身份恒为项目
    await act(async () => {
      await flushMicrotasks();
    });
    expect(findRow('a.ts')).toHaveAttribute('data-active', 'true');
    expect(screen.getByText('demo')).toBeInTheDocument();
    expect(screen.getByText(ROOT_PATH)).toBeInTheDocument();
    expect(screen.queryByText('src/deep/a.ts')).not.toBeInTheDocument();
  });

  it('深于预扫深度的祖先目录被真正加载（联动与加载同源，无需再点一次）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeFileTab());

    // src/deep 从未预扫 → 必须由联动触发 loadDir（只改展开态会得到「展开但空白」）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useFileStore.getState().loadStates['src/deep']).toBe('loaded');
    expect(useFileStore.getState().expandedDirs.has('src/deep')).toBe(true);
  });

  it('切走 tab（无 file tab）后：data-active 退场（aria-selected 还含选中态，不作判据）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    const tab = makeFileTab();
    useEditorStore.getState().addTab(tab);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(findRow('a.ts')).toHaveAttribute('data-active', 'true');

    // 关闭该 tab → 无 file tab → locateTargetPath 为 null
    useEditorStore.getState().closeTab(TAB_KEY, tab.id);

    await act(async () => {
      await flushMicrotasks();
    });
    const rows = screen.queryAllByRole('treeitem');
    const row = rows.find((r) => r.textContent?.replace(/\s+/g, ' ').trim() === 'a.ts');
    // 行可能因祖先折叠而不渲染 —— 但那是渲染缺失，不是「高亮退场」，必须区分。
    expect(row).toBeDefined();
    // aria-selected = isActive || isSelected，选择态可能仍为 true；
    // 名字色在高亮行恒为中性色（不随激活变）。所以只看激活态本身的契约：
    // data-active 退场 = is_active 真的关掉了 —— 那才是本次接线的作用面。
    expect(row).not.toHaveAttribute('data-active');
  });

  it('点击面板外的 tab 按钮切换工作区 tab 时，也自动定位到新文件', async () => {
    const tabA = makeFileTab('src/deep/a.ts');
    const tabB = makeFileTab('src/deep/b.ts');
    invokeSpy.mockImplementation((cmd: string, args?: { subPath?: string | null }) => {
      if (cmd === 'read_dir_tree') {
        const sub = args?.subPath ?? null;
        if (sub === null) return Promise.resolve(ROOT);
        if (sub === 'src') return Promise.resolve(SRC);
        if (sub === 'src/deep') {
          return Promise.resolve({
            nodes: [fileNode('a.ts', 'src/deep/a.ts'), fileNode('b.ts', 'src/deep/b.ts')],
            truncated: false,
          });
        }
        return Promise.resolve({ nodes: [], truncated: false } as DirTreeResult);
      }
      return Promise.resolve(null);
    });

    // 面板外的按钮模拟编辑器 tab：点击时激活 tabA（同时点击冒泡到 document）
    renderWrapper(
      createElement(
        'button',
        {
          type: 'button',
          'data-testid': 'activate-tab-a',
          onClick: () => useEditorStore.getState().activateTab(TAB_KEY, tabA.id),
        },
        'A',
      ),
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    useEditorStore.getState().addTab(tabA);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(findRow('a.ts')).toHaveAttribute('data-selected', 'true');

    useEditorStore.getState().addTab(tabB);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(findRow('b.ts')).toHaveAttribute('data-selected', 'true');

    fireEvent.click(screen.getByTestId('activate-tab-a'));

    // data-selected 才是定位选中态（aria-selected 含 is_active，恒真，不作判据）。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(findRow('a.ts')).toHaveAttribute('data-selected', 'true');
  });
});

describe('FilesPanel 生产接线：新建后自动在编辑器打开', () => {
  it('新建文件成功后以相对路径打开该文件（右键入口）', async () => {
    const { onFileSelect } = renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText('src'));
    fireEvent.click(screen.getByText('New File'));
    const input = screen.getByPlaceholderText('filename');
    fireEvent.change(input, { target: { value: 'new.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onFileSelect).toHaveBeenCalledWith('src/new.ts');
  });

  it('新建文件成功后以相对路径打开该文件（头部按钮入口）', async () => {
    const { onFileSelect } = renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('New File'));
    const input = screen.getByPlaceholderText('filename');
    fireEvent.change(input, { target: { value: 'root.ts' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onFileSelect).toHaveBeenCalledWith('root.ts');
  });

  it('新建目录不触发编辑器打开', async () => {
    const { onFileSelect } = renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('New Folder'));
    const input = screen.getByPlaceholderText('folder name');
    fireEvent.change(input, { target: { value: 'lib' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    // 创建命令发出后仍不应打开任何文件
    await act(async () => {
      await flushMicrotasks();
    });
    expect(invokeSpy).toHaveBeenCalledWith('create_directory', expect.anything());
    expect(onFileSelect).not.toHaveBeenCalled();
  });
});

describe('FilesPanel 生产接线：目录交互仍正常（确保接线改造无回归）', () => {
  it('点击目录行展开后能看到子项（基础交互）', async () => {
    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();

    fireEvent.click(screen.getByText('src'));

    await act(async () => {
      await flushMicrotasks();
    });
    const list = within(screen.getByTestId('scroll-list'));
    expect(list.getByText('deep')).toBeInTheDocument();
  });
});

describe('FilesPanel 生产接线：外部库当前文件定位', () => {
  it('打开 Go 外部 tab：自动展开 External Libraries 并选中叶子，工作区 loader 不接收外部绝对路径', async () => {
    const GO_ROOT = '/usr/local/go/src';
    const GO_FILE = `${GO_ROOT}/fmt/print.go`;
    const goWorkspaceRoot: DirTreeResult = {
      nodes: [dirNode('src', 'src', [dirNode('deep', 'src/deep')]), fileNode('main.go', 'main.go')],
      truncated: false,
    };
    const emptyListing = {
      files: [] as string[],
      dirs: [] as string[],
      archiveDirs: [] as string[],
      archiveFiles: [] as string[],
      archiveContainers: [] as string[],
      archiveHasSources: true,
      truncated: false,
    };

    invokeSpy.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'read_dir_tree') {
        const sub = (args?.subPath as string | null | undefined) ?? null;
        if (sub === null) return Promise.resolve(goWorkspaceRoot);
        if (sub === 'src') return Promise.resolve(SRC);
        if (sub === 'src/deep') return Promise.resolve(DEEP);
        return Promise.resolve({ nodes: [], truncated: false } as DirTreeResult);
      }
      if (cmd === 'lsp_external_roots') {
        return Promise.resolve({
          projectPath: ROOT_PATH,
          languageId: 'go',
          roots: [
            {
              kind: 'sdkStdlib',
              label: 'GOROOT',
              path: GO_ROOT,
              languageId: 'go',
              available: true,
            },
          ],
          entries: [],
        });
      }
      if (cmd === 'lsp_list_external_root_files') {
        const rootPath = args?.rootPath as string;
        const subpath = args?.subpath as string | undefined;
        if (rootPath !== GO_ROOT) return Promise.resolve(emptyListing);
        if (subpath === 'fmt') {
          return Promise.resolve({ ...emptyListing, files: [GO_FILE] });
        }
        return Promise.resolve({
          ...emptyListing,
          dirs: [`${GO_ROOT}/fmt`],
          files: [`${GO_ROOT}/main.go`],
        });
      }
      return Promise.resolve(null);
    });

    renderWrapper();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('src')).toBeInTheDocument();
    // 外部根快照到达后渲染 External Libraries 顶层节点
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('External Libraries')).toBeInTheDocument();

    useEditorStore.getState().addTab(makeExternalFileTab(GO_FILE));

    // 自动定位：展开 External Libraries → GOROOT → fmt → print.go 并选中
    await act(async () => {
      await flushMicrotasks();
    });
    expect(findRow('print.go')).toHaveAttribute('data-selected', 'true');
    expect(invokeSpy).toHaveBeenCalledWith(
      'lsp_list_external_root_files',
      expect.objectContaining({ rootPath: GO_ROOT, subpath: 'fmt' }),
    );

    // 工作区 loader 从未接收外部绝对路径
    const dirCalls = invokeSpy.mock.calls.filter(([cmd]) => cmd === 'read_dir_tree');
    for (const [, rawArgs] of dirCalls) {
      const sub = (rawArgs as { subPath?: string | null } | undefined)?.subPath;
      expect(sub ?? '').not.toContain('/usr/local/go');
      if (sub) expect(sub.startsWith('/')).toBe(false);
    }
  });
});
