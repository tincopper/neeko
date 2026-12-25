/**
 * `FileEditor` **组合冒烟测试** + `useFileEditorLsp` 的样式契约：只验证「装配接线」是否正确，
 * 不重复覆盖各 hook 的行为。
 *
 * 为什么需要它：文件编辑器的组合层（`FileViewer` / `FileEditor` / 各装配 hook）此前**零覆盖**，
 * 而这类文件最容易在「抽取 hook / 调换 hook 顺序 / 改返回值解构」时静默出错（F8 抽取即属此类，
 * 当时只能靠人工读 diff + tsc 兜住）。本用例把被抽取的 LSP 装配簇钉住：client 入参、两段式晚绑定
 * （`onOpenJdtLink` → `bind(navigateToLocation)`）、卸载解绑、交互态光标样式、以及兜底分支。
 *
 * Mock 边界：只替换「被装配的 hook 与外部功能」，被测单位（`FileEditor` + `useFileEditorLsp`）
 * 保持真实 —— 否则测试就退化成对 mock 的断言。
 */
import { undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { act, render, renderHook, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorIdentityOfTab, getEditorView } from '@/features/editor/api/editorViews';
import { useLspStore } from '@/features/lsp/store/lspStore';
import { useDebugStore } from '@/features/runner/store/debugStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { FileTab } from '@/shared/types';
import { __resetForTest, getViewSnapshot, setViewSnapshot } from '@/shared/utils/editorViewState';
import { sourceIdentityOf } from '@/shared/utils/fileRef';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';
import { stubLayout } from '@/testing/layout';

const mocks = vi.hoisted(() => ({
  /** `useEditorExtensions` 的入参（钉「层级列在行号右侧」的唯一接线）。 */
  extensionParams: null as null | { postLineNumberExt?: unknown[] },
  /** 层级激活通道的入参（钉组合根 → 激活 hook 的 `isActive` / `projectionKey` 透传）。 */
  activationParams: null as null | { isActive?: boolean; projectionKey?: string },
  /** 统一 gutter 的入参（钉「额外贡献 / 扩展」这条中性装配通道）。 */
  gutterParams: null as null | Record<string, unknown>,
  useLspClient: vi.fn(),
  useLspNavigation: vi.fn(),
  bind: vi.fn(),
  unbind: vi.fn(),
  onOpenJdtLink: vi.fn(),
  navigateToLocation: vi.fn(),
  cmdHeld: false,
  runMenu: null as { x: number; y: number } | null,
  getFileBlame: vi.fn(),
}));

// 行尾 blame 的数据入口：装配冒烟用固定返回，证明「FileEditor → useEditorExtensions →
// CodeMirror 装饰」整条链路真的接通（hook 自身行为归 useGitBlameEditor.test）。
vi.mock('@/features/git/api/gitApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/git/api/gitApi')>()),
  getFileBlame: mocks.getFileBlame,
}));

vi.mock('@/features/lsp', () => ({
  useCmdHeld: () => mocks.cmdHeld,
  // 诊断投影是模块级单例扩展；本用例只验证装配接线，stub 成空数组。
  lspDiagnosticsProjection: () => [],
  createThemedServerCompletion: () => [],
  // 编辑器内 quickfix 同理：本用例只验证"接线是否发生"，扩展本体由 lspQuickFix.test 覆盖
  lspQuickFix: () => [],
  // 层级 lens 的查询能力：装配冒烟不测其行为（归 hierarchyContribution.test）。
  useLspImplementation: () => ({
    findImplementations: async () => ({ role: 'interface', targets: [], truncated: false }),
    findSuper: async () => ({ role: 'implementation', targets: [], truncated: false }),
    findBackground: async () => ({ role: 'interface', targets: [], truncated: false }),
    canReverse: () => false,
  }),
  fromFileUri: (uri: string) => uri.replace('file://', ''),
  getLspLanguageId: () => 'go',
}));

// 层级 lens 的能力探测走 IPC（`lsp_server_capabilities`）：装配冒烟里它恒不可用
// （= 门控关闭），以免把 Tauri invoke 的返回值形态牵进本用例。
vi.mock('@/features/lsp/api/lspApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/lsp/api/lspApi')>()),
  lspServerCapabilities: async () => ({ implementation: false, typeHierarchy: false }),
}));

vi.mock('../../hooks/useLspClient', () => ({ useLspClient: mocks.useLspClient }));

vi.mock('../../hooks/useLspNavigation', () => ({ useLspNavigation: mocks.useLspNavigation }));

vi.mock('../../hooks/useJdtLinkNavigation', () => ({
  useJdtLinkNavigation: () => ({ onOpenJdtLink: mocks.onOpenJdtLink, bind: mocks.bind }),
}));

// 运行入口（含 runnable 发现）与统一 gutter 与 LSP 装配无关，替换掉以免牵入任务/LSP 链路。
vi.mock('@/features/runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/runner')>()),
  useRunActions: () => ({
    handleRun: vi.fn(),
    menu: mocks.runMenu,
    menuItems: [],
    openMenu: vi.fn(),
    closeMenu: vi.fn(),
  }),
}));

vi.mock('@/features/terminal', () => ({
  useTerminalTabs: () => ({ addTab: vi.fn(() => false) }),
  // 选中 AI 派发目标枚举 / 派发的端口（本测试不触发，但模块级 import 需要符号存在）
  agentCliTabs: () => [],
  foregroundAgentChatTabs: () => [],
  foregroundAgentCliTab: () => null,
  categorizeSessionTabs: () => ({ ordered: [], agentCli: [], agentChat: [] }),
  insertToTerminalTarget: () => ({ ok: false }),
}));

// 编辑器头的注释翻译按钮会拉取所选 agent 的模型列表；本测试是装配冒烟，
// 不关心模型发现，也不 mock 整个 agent API —— 只钉住这一个 hook。
vi.mock('@/features/agent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/agent')>()),
  useAgentModels: () => ({ models: [], loading: false }),
}));

vi.mock('../../hooks/useUnifiedGutter', () => ({
  useUnifiedGutterExtension: (params: Record<string, unknown>) => {
    mocks.gutterParams = params;
    return [];
  },
}));

// 层级激活通道：真实 hook 照常执行（它只写 store / 派发 effect），只在外面捕获入参。
vi.mock('../../gutter/hierarchy/useHierarchyActivation', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../gutter/hierarchy/useHierarchyActivation')>();
  return {
    ...actual,
    useHierarchyActivation: (params: { isActive?: boolean; projectionKey?: string }) => {
      mocks.activationParams = params;
      return actual.useHierarchyActivation(params as never);
    },
  };
});

// Git 变更高亮装配：组合冒烟不测其行为（归 useGitChangeEditor.test），stub 掉以免牵入 gitApi。
vi.mock('../../hooks/useGitChangeEditor', () => ({
  useGitChangeEditor: () => [],
}));

vi.mock('../../hooks/useFileEditorCallbacks', () => ({
  useFileEditorCallbacks: () => ({
    handleInternalLinkClick: vi.fn(),
    handleOpenSearch: vi.fn(),
    handleCopySelection: vi.fn(),
    togglePreview: vi.fn(),
    setViewMode: vi.fn(),
  }),
  // callbacks 的稳定引用契约由 useFileEditorViewCallbacks.test 覆盖；这里只需可调用。
  useFileEditorViewCallbacks: (params: unknown) => params,
  usePreviewModeSwitch: () => ({ togglePreview: vi.fn(), setViewMode: vi.fn() }),
}));

// ContextMenu 只作为「菜单已被条件渲染」的探针，行为归它自己的测试。
vi.mock('@/shared/components/ContextMenu', () => ({
  default: () => <div data-testid="ctx-menu" />,
}));

import { useFileEditorLsp } from '../../hooks/useFileEditorLsp';
import { __resetEditorStateCacheForTest } from '../../utils/editorStateCache';
import FileEditor from '../FileEditor';

vi.mock('../../hooks/useEditorExtensions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useEditorExtensions')>();
  return {
    ...actual,
    useEditorExtensions: (params: { postLineNumberExt?: unknown[] }) => {
      mocks.extensionParams = params;
      return actual.useEditorExtensions(params as never);
    },
  };
});

// 真实 hook 照常执行，只在外面捕获入参 —— 被测的是 `FileEditor` 有没有把 `isActive`
// 传下去（两段 prop 链之一），不是 hook 内部行为（那段由 useFileEditorLsp.test 钉）。
vi.mock('../../hooks/useFileEditorLsp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useFileEditorLsp')>();
  return {
    ...actual,
    useFileEditorLsp: (params: { isActive?: boolean }) => {
      mocks.lspParams = params;
      return actual.useFileEditorLsp(params as never);
    },
  };
});

const PROJECT_PATH = '/repo';
const FILE_PATH = `${PROJECT_PATH}/src/a.ts`;
const TAB_ID = `p1:${FILE_PATH}`;

function makeTab(overrides: Partial<FileTab> = {}): FileTab {
  return {
    id: TAB_ID,
    workspace: WorkspaceSession.of('p1', null),
    filePath: FILE_PATH,
    fileName: 'a.ts',
    content: { path: FILE_PATH, content: 'const a = 1;\n', size: 13, is_binary: false },
    isDirty: false,
    initialPreviewMode: 'source',
    ...overrides,
  };
}

function editorElement(tab: FileTab = makeTab(), isActive = true) {
  return (
    <FileEditor
      tab={tab}
      tabKey="p1"
      tabId={tab.id}
      externallyModified={false}
      theme={'dark' as never}
      fontFamily="mono"
      fontSize={13}
      projectPath={PROJECT_PATH}
      editorGitChangeHighlight={false}
      worktreePath={null}
      isActive={isActive}
      onSave={vi.fn(async () => true)}
    />
  );
}

/** 一次组合渲染（组合层需要 AppContext：`useEditorSave` 会读它）。 */
function renderEditor(tab: FileTab = makeTab(), isActive = true) {
  return render(editorElement(tab, isActive), { wrapper: createAppProviderWrapper() });
}

beforeEach(() => {
  mocks.getFileBlame.mockReset();
  mocks.getFileBlame.mockResolvedValue([]);
  mocks.cmdHeld = false;
  mocks.runMenu = null;
  mocks.activationParams = null;
  mocks.gutterParams = null;
  mocks.bind.mockReset();
  mocks.unbind.mockReset();
  mocks.bind.mockReturnValue(mocks.unbind);
  mocks.useLspClient.mockReset();
  mocks.useLspClient.mockReturnValue({
    lspLanguageIdRef: { current: 'typescript' },
    lspClientExt: [],
    linkHighlightExt: [],
  });
  mocks.useLspNavigation.mockReset();
  mocks.useLspNavigation.mockReturnValue({
    lspKeymap: [],
    cmdClickExt: [],
    navigateToLocation: mocks.navigateToLocation,
  });

  // 必须用工厂：组合层里 useEditorSave → useActiveProject 会读 `environment.type`，
  // 手搭的最小 project 对象会在那里抛错（本冒烟测试第一次运行就抓到了这条隐式依赖）。
  __resetForTest();
  __resetEditorStateCacheForTest();
  useProjectStore.setState({
    activeProjectId: 'p1',
    activeProject: createProject({ id: 'p1', path: PROJECT_PATH }),
    projects: [createProject({ id: 'p1', path: PROJECT_PATH })],
  });
  useDebugStore.setState({ session: null, breakpoints: {} });
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useLspStore.setState({ isDefinitionJumping: false } as never);
});

describe('FileEditor 组合冒烟（装配接线）', () => {
  it('非活动 tab：isActive=false 透传给层级激活通道（提示归属靠它，别删）', () => {
    renderEditor(makeTab(), false);
    expect(mocks.activationParams?.isActive).toBe(false);
  });

  it('活动 tab：isActive=true 透传给层级激活通道', () => {
    renderEditor(makeTab(), true);
    expect(mocks.activationParams?.isActive).toBe(true);
  });

  it('投影归属键 = 稳定 tab 实例 id（不叠 tabKey 前缀，也不编码路径）', () => {
    renderEditor();
    expect(mocks.activationParams?.projectionKey).toBe(TAB_ID);
  });

  it('层级列插在**行号右侧**（postLineNumberExt 是唯一接线，别删）', () => {
    renderEditor();
    // 放错侧（统一 gutter 那一侧）会与断点/运行图标挤在一起 —— 这正是它单独一个槽位的原因。
    // 本夹具把能力探测桩成「不支持」，门控关闭 → 数组为空是**正确**的；这里钉的是
    // 「槽位被传下去了」（删掉那一行装配，本用例会红）。
    expect(Array.isArray(mocks.extensionParams?.postLineNumberExt)).toBe(true);
  });

  it('层级 lens 经 extraExtensions 交给统一 gutter（装配函数不认识它）', () => {
    renderEditor();

    // 装配层只认中性扩展列表；`hierarchyLens` 这类语义字段已删除。
    // 层级 lane 是**独立列**，因此不占用统一列的贡献表。
    expect(mocks.gutterParams).not.toHaveProperty('hierarchyLens');
    expect(mocks.gutterParams).not.toHaveProperty('extraContributions');
    expect(Array.isArray(mocks.gutterParams?.extraExtensions)).toBe(true);
  });

  it('挂载编辑器并完成 LSP 装配：client 入参 + 两段式晚绑定 + 卸载解绑', () => {
    const { unmount } = renderEditor();

    // ① 真实挂载：CodeMirror 起来了（走通 useEditorExtensions / viewStateExt / gutter 装配链）
    expect(screen.getByRole('textbox')).toBeInTheDocument();

    // ② client 拿到本 tab 的路径（virtualUri 派生自 tab）
    expect(mocks.useLspClient).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: PROJECT_PATH,
        filePath: FILE_PATH,
        onOpenJdtLink: mocks.onOpenJdtLink,
      }),
    );

    // ③ 两段式晚绑定：navigateToLocation 就绪后 bind，并把 tab 上下文交出去
    expect(mocks.bind).toHaveBeenCalledWith(
      mocks.navigateToLocation,
      expect.objectContaining({
        projectPath: PROJECT_PATH,
        tabKey: 'p1',
        projectId: 'p1',
        filePath: FILE_PATH,
      }),
    );

    // ④ 卸载时执行 bind 返回的解绑（effect 返回值接线）
    expect(mocks.unbind).not.toHaveBeenCalled();
    unmount();
    expect(mocks.unbind).toHaveBeenCalledTimes(1);
  });

  it('行尾 blame 注释经真实装配链渲染在当前行', async () => {
    mocks.getFileBlame.mockResolvedValue([
      {
        line: 1,
        commit_hash: 'a'.repeat(40),
        short_hash: 'aaaaaaa',
        author: 'Alice',
        author_email: 'alice@example.com',
        author_time: new Date().toISOString(),
        subject: 'first commit',
      },
    ]);

    renderEditor();

    // 门控（干净基线）成立 → hook 拉取 → StateField → 装饰；任一环断掉这里就找不到文案。
    await act(async () => {
      await flushMicrotasks();
    });
    const widget = screen.getByText(/Alice/);
    expect(widget).toHaveAttribute('title', expect.stringContaining('first commit'));
  });

  it('代码文件即使记住的预览偏好是 preview，也照常显示 blame（源码视图仍在渲染）', async () => {
    // 回归：`useFileEditorState` 的 previewMode 默认是 'preview'（只有 JSON 默认 'source'），
    // 而代码文件是否真显示预览由 isMd/isHtml/isSvg/isJson 再判一次 —— 用 previewMode 当
    // 「当前是不是源码视图」的判据，会让所有普通代码文件的 blame 永远不启用。
    mocks.getFileBlame.mockResolvedValue([
      {
        line: 1,
        commit_hash: 'b'.repeat(40),
        short_hash: 'bbbbbbb',
        author: 'Bob',
        author_email: 'bob@example.com',
        author_time: new Date().toISOString(),
        subject: 'second commit',
      },
    ]);

    renderEditor(makeTab({ initialPreviewMode: 'preview' }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText(/Bob/)).toHaveAttribute(
      'title',
      expect.stringContaining('second commit'),
    );
  });

  it('兜底分支（二进制文件）不实例化编辑器装配', () => {
    const binary = makeTab({
      content: { path: FILE_PATH, content: '', size: 8, is_binary: true },
    });

    renderEditor(binary);

    // 二进制走 FileEditorFallback：不应出现编辑器输入区
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('运行/调试菜单打开时条件渲染 ContextMenu', () => {
    mocks.runMenu = { x: 10, y: 20 };

    renderEditor();

    expect(screen.getByTestId('ctx-menu')).toBeInTheDocument();
  });

  it('无菜单锚点时**不**渲染 ContextMenu（空壳会吞掉下层点击）', () => {
    mocks.runMenu = null;

    renderEditor();

    expect(screen.queryByTestId('ctx-menu')).not.toBeInTheDocument();
  });
});

describe('useFileEditorLsp — 交互态光标样式契约（cmd-held / lsp-jumping）', () => {
  const editorViewRef = { current: null };

  function renderLsp() {
    return renderHook(() =>
      useFileEditorLsp({
        tab: makeTab(),
        tabKey: 'p1',
        projectPath: PROJECT_PATH,
        editorViewRef: editorViewRef as never,
      }),
    );
  }

  it('默认只有基础类名', () => {
    expect(renderLsp().result.current.cmClassName).toBe('h-full overflow-hidden');
  });

  it('Cmd 按住 → cmd-held；跳转进行中 → lsp-jumping', () => {
    mocks.cmdHeld = true;
    useLspStore.setState({ isDefinitionJumping: true } as never);

    const { cmClassName } = renderLsp().result.current;

    expect(cmClassName).toContain('cmd-held');
    expect(cmClassName).toContain('lsp-jumping');
    expect(cmClassName).toContain('h-full overflow-hidden');
  });
});

// ── 视图现场跨 unmount 保真（任务 12-15 Step 4 · A4）──────────────────────────
// jsdom 无布局：靠 stubLayout 造布局盒；恢复走 view.requestMeasure 就绪屏障，手动冲刷 rAF。
let rafCallbacks: Array<() => void> = [];

function installRafStub(): void {
  rafCallbacks = [];
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(() => cb(0));
      return rafCallbacks.length;
    }),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
}

async function flushRafAndMicrotasks(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4 && rafCallbacks.length > 0; i++) {
      const cbs = rafCallbacks;
      rafCallbacks = [];
      for (const cb of cbs) cb();
    }
    await flushMicrotasks();
  });
}

/** 当前 tab 在 editorViews 注册表里的活动视图（身份走与生产相同的派生点）。 */
function currentView(tab: FileTab): EditorView {
  const absFilePath = sourceIdentityOf(PROJECT_PATH, tab.filePath);
  const identity = editorIdentityOfTab(tab.workspace.projectId, absFilePath);
  if (!identity) throw new Error('editor identity unavailable');
  const view = getEditorView(identity);
  if (!view) throw new Error('editor view not registered');
  return view;
}

describe('FileEditor 视图现场跨卸载恢复（A4）', () => {
  beforeEach(() => {
    installRafStub();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('模拟 Agent tab 抢走 PaneContent：卸载后重挂同一 tabId，选区与 scrollTop 保持', async () => {
    const tab = makeTab();

    // 初次挂载先隐藏（布局未就绪）→ 造布局盒 → 变可见。
    const { rerender: rerenderFirst, unmount: unmountFirst } = renderEditor(tab, false);
    const firstView = currentView(tab);
    stubLayout(firstView.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    rerenderFirst(editorElement(tab, true));
    await flushRafAndMicrotasks();

    // 用户滚动 + 移动光标：updateListener 把现场写进快照。
    // 滚动位置走 scroll 事件缓存（快照发布不再读 scrollTop —— 避免强制同步布局）。
    act(() => {
      firstView.scrollDOM.scrollTop = 600;
      firstView.scrollDOM.dispatchEvent(new Event('scroll'));
      firstView.dispatch({ selection: { anchor: 3 } });
    });
    // T3：视图状态发布已合帧（rAF）→ 推进一帧让快照落地。
    await flushRafAndMicrotasks();
    expect(getViewSnapshot('p1', TAB_ID, 'editor')).toMatchObject({
      scrollTop: 600,
      selection: { ranges: [{ anchor: 3, head: 3 }], main: 0 },
    });

    // Agent tab 激活 ⇒ PaneContent 卸载整个 FileViewer。
    unmountFirst();

    // 切回 file tab：同一 tabId 重新挂载（先隐藏，布局就绪后再变可见）。
    const { rerender: rerenderSecond } = renderEditor(tab, false);
    const secondView = currentView(tab);
    expect(secondView).not.toBe(firstView);
    stubLayout(secondView.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    rerenderSecond(editorElement(tab, true));
    await flushRafAndMicrotasks();

    expect(secondView.scrollDOM.scrollTop).toBe(600);
    expect(secondView.state.selection.main.anchor).toBe(3);
  });

  it('同项目另一条隐藏 file tab（布局 0）卸载时快照不被清零', async () => {
    const tabB = makeTab({
      id: 'tab-b',
      filePath: `${PROJECT_PATH}/src/b.ts`,
      fileName: 'b.ts',
      content: {
        path: `${PROJECT_PATH}/src/b.ts`,
        content: 'const b = 2;\n',
        size: 13,
        is_binary: false,
      },
    });
    setViewSnapshot('p1', 'tab-b', 'editor', {
      scrollTop: 456,
      selection: { ranges: [{ anchor: 5, head: 5 }], main: 0 },
    });

    const { rerender, unmount } = renderEditor(tabB, false);
    const view = currentView(tabB);
    const setLayout = stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    rerender(editorElement(tabB, true));
    await flushRafAndMicrotasks();
    expect(view.scrollDOM.scrollTop).toBe(456);
    expect(view.state.selection.main.anchor).toBe(5);

    // 切到同项目另一条 tab ⇒ 本 tab display:none（布局归零），内容变化也不得写 0。
    setLayout({ clientHeight: 0, scrollHeight: 0 });
    view.scrollDOM.scrollTop = 0;
    act(() => {
      view.dispatch({ selection: { anchor: 1 } });
    });
    expect(getViewSnapshot('p1', 'tab-b', 'editor')).toEqual({
      scrollTop: 456,
      selection: { ranges: [{ anchor: 5, head: 5 }], main: 0 },
    });

    // 隐藏态卸载：不得用读到的 0 覆盖真实快照。
    act(() => {
      unmount();
    });
    expect(getViewSnapshot('p1', 'tab-b', 'editor')).toEqual({
      scrollTop: 456,
      selection: { ranges: [{ anchor: 5, head: 5 }], main: 0 },
    });
  });

  it('跨 tab 卸载重挂：编辑内容与 undo 历史保留（T4 EditorState 缓存）', () => {
    const tab = makeTab();
    const { unmount } = renderEditor(tab, true);
    const view = currentView(tab);

    act(() => {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: '// edited\n' },
        userEvent: 'input.type',
      });
    });
    expect(view.state.doc.toString()).toContain('// edited');

    act(() => {
      unmount();
    });

    const { unmount: unmountSecond } = renderEditor(tab, true);
    const secondView = currentView(tab);
    expect(secondView).not.toBe(view);
    expect(secondView.state.doc.toString()).toContain('// edited');

    act(() => {
      undo(secondView);
    });
    expect(secondView.state.doc.toString()).not.toContain('// edited');

    unmountSecond();
  });
});
