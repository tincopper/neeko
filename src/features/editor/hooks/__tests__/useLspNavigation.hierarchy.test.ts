import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HierarchyResult } from '@/features/lsp/types';
import { useSymbolNavStore } from '@/features/symbol-nav/store/symbolNavStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useLspNavigation } from '../useLspNavigation';

const h = vi.hoisted(() => ({
  implementation: { findImplementations: vi.fn(), findSuper: vi.fn(), canReverse: vi.fn() },
  definition: { goToDefinitionWithContent: vi.fn(), findReferences: vi.fn() },
  addTab: vi.fn(),
  setNavigateGoal: vi.fn(() => 1),
  clearNavigateGoal: vi.fn(),
  activateTab: vi.fn(),
  loadTarget: vi.fn(),
  editorViewRef: { current: null as EditorView | null },
}));

vi.mock('../useCmdClickGoToDefinition', () => ({
  useCmdClickGoToDefinition: () => [],
}));

vi.mock('@/features/lsp/api/definitionTarget', () => ({
  jdtClassFileDisplayName: (uri: string) => uri,
  loadDefinitionTargetContent: (...args: unknown[]) => h.loadTarget(...args),
  showNavigationFailure: vi.fn(),
}));

vi.mock('@/features/lsp/api/languageMap', () => ({
  fromFileUri: (uri: string) => uri.replace('file://', ''),
  toFileUri: (_base: string, p: string) => `file://${p}`,
}));

vi.mock('@/features/lsp', () => ({
  useLspDefinition: () => h.definition,
  useLspImplementation: () => h.implementation,
}));

// 真实键位形态：注册表 → CodeMirror key（Ctrl → Mod）。
vi.mock('@/shared/hooks/useResolvedShortcuts', () => ({
  useCodeMirrorBinding: (id: string) => {
    if (id === 'gotoImplementation') return 'Mod-Alt-b';
    if (id === 'gotoSuperMethod') return 'Mod-u';
    return null;
  },
}));

vi.mock('@/shared/store/editorStore', () => ({
  useEditorStore: {
    getState: () => ({
      tabs: {},
      setNavigateGoal: h.setNavigateGoal,
      clearNavigateGoal: h.clearNavigateGoal,
      addTab: h.addTab,
      activateTab: h.activateTab,
    }),
  },
}));

vi.mock('@/shared/store/navigationHistoryStore', () => ({
  captureCurrentNavLocation: () => null,
  recordNavigationJump: vi.fn(),
}));

vi.mock('@/shared/utils/codemirror', () => ({
  getLanguageExtension: () => Promise.resolve(null),
  preloadLanguageExtension: vi.fn(),
}));

const TAB = { filePath: '/repo/src/main.rs', workspace: WorkspaceSession.of('proj-1', null) };
const DOC = 'impl Greeter for English {\n  fn greet() {}\n}\n';

function hierarchy(targets: HierarchyResult['targets']): HierarchyResult {
  return { role: 'interface', targets, truncated: false };
}

function target(uri: string, line: number, preview = ''): HierarchyResult['targets'][number] {
  return { uri, line, character: 0, preview };
}

/** 渲染 hook → 用它的 keymap 建真实视图 → 取出绑定（key 已按注册表映射）。 */
const fallbackRun = vi.fn(() => true);

function mount(opts: { languageId?: string; fallbackFirst?: boolean } = {}): {
  run: (key: string) => boolean;
  view: EditorView;
} {
  const { result } = renderHook(() =>
    useLspNavigation({
      projectPath: '/repo',
      tabKey: 'k1',
      tab: TAB as never,
      lspLanguageIdRef: { current: opts.languageId ?? 'rust' },
      editorViewRef: h.editorViewRef,
    }),
  );
  // 同键哨兵放在**前面**：`Prec.high` 的判据 —— 同优先级下先注册者获胜，
  // 只有层级键位真的被提到高优先级，它才拿得到 `Mod-u`。
  // 用哨兵而不是 `defaultKeymap`：后者在 jsdom 下 `Mod-u` 会被 CM 归一化掉，
  // 测不到「让位」这条语义（实测）。
  const extensions = opts.fallbackFirst
    ? [keymap.of([{ key: 'Mod-u', run: fallbackRun }]), result.current.lspKeymap]
    : [result.current.lspKeymap];
  const view = new EditorView({
    state: EditorState.create({ doc: DOC, extensions }),
    parent: document.body,
  });
  // 光标落在 `fn greet` 上（真实使用位置），行/列由视图派生。
  view.dispatch({ selection: { anchor: DOC.indexOf('fn greet') + 3 } });
  h.editorViewRef.current = view;
  return {
    view,
    // 按 facet 顺序（= precedence 顺序）逐个尝试：与 CodeMirror 的键位派发同语义，
    // 因此「handler 返回 false 让位给下一个绑定」也能被断言。
    run: (key: string) => {
      const bindings = view.state.facet(keymap).flat();
      let seen = false;
      for (const binding of bindings) {
        if (binding.key !== key) continue;
        seen = true;
        if (binding.run?.(view)) return true;
      }
      if (!seen) throw new Error(`缺少键位 ${key}`);
      return false;
    },
  };
}

describe('useLspNavigation — 接口 ↔ 实现键位接线', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fallbackRun.mockClear();
    h.editorViewRef.current = null;
    useSymbolNavStore.getState().close();
    h.implementation.findImplementations.mockResolvedValue(hierarchy([]));
    h.implementation.findSuper.mockResolvedValue(hierarchy([]));
    h.implementation.canReverse.mockReturnValue(true);
    h.loadTarget.mockResolvedValue({
      kind: 'project-file',
      content: { path: '/repo/src/impl.rs', content: 'fn greet() {}', size: 14, is_binary: false },
    });
  });

  it('注册表键位进入编辑器 keymap（Mod-Alt-b / Mod-u）', () => {
    const { run } = mount();
    expect(run('Mod-Alt-b')).toBe(true);
    expect(run('Mod-u')).toBe(true);
  });

  it('Ctrl+Alt+B → 正向查询；单目标直接跳转（不弹候选列表）', async () => {
    h.implementation.findImplementations.mockResolvedValue(
      hierarchy([target('file:///repo/src/impl.rs', 4)]),
    );
    const { run } = mount();

    run('Mod-Alt-b');

    expect(h.implementation.findImplementations).toHaveBeenCalledWith(
      'file:///repo/src/main.rs',
      1,
      5,
    );
    await vi.waitFor(() => expect(h.addTab).toHaveBeenCalledTimes(1));
    expect(useSymbolNavStore.getState().open).toBe(false);
  });

  it('Ctrl+Alt+B → 多目标开候选列表（IDEA 式键盘导航）', async () => {
    h.implementation.findImplementations.mockResolvedValue(
      hierarchy([target('file:///repo/src/a.rs', 1), target('file:///repo/src/b.rs', 2)]),
    );
    const { run } = mount();

    run('Mod-Alt-b');

    await vi.waitFor(() => expect(useSymbolNavStore.getState().open).toBe(true));
    const state = useSymbolNavStore.getState();
    expect(state.mode).toBe('implementations');
    expect(state.items).toHaveLength(2);
    expect(h.addTab).not.toHaveBeenCalled();
  });

  it('Ctrl+Alt+B → 0 目标静默（不弹列表、不提示、不跳转）', async () => {
    h.implementation.findImplementations.mockResolvedValue(hierarchy([]));
    const { run } = mount();

    run('Mod-Alt-b');

    await vi.waitFor(() => expect(h.implementation.findImplementations).toHaveBeenCalled());
    expect(useSymbolNavStore.getState().open).toBe(false);
    expect(h.addTab).not.toHaveBeenCalled();
  });

  it('Ctrl+U → 反向查询（策略由 lsp 域按插件数据分派）', async () => {
    h.implementation.findSuper.mockResolvedValue(hierarchy([]));
    const { run } = mount();

    run('Mod-u');

    await vi.waitFor(() => expect(h.implementation.findSuper).toHaveBeenCalledTimes(1));
    expect(h.implementation.findImplementations).not.toHaveBeenCalled();
  });

  it('反向无入口时 Mod-u 让位给后续绑定（undoSelection 一类不被吞）', () => {
    h.implementation.canReverse.mockReturnValue(false);
    const { run } = mount({ languageId: 'typescript', fallbackFirst: true });

    expect(run('Mod-u')).toBe(true);

    // 键落到了哨兵（= 后面的绑定），层级查询一次都没发。
    expect(fallbackRun).toHaveBeenCalledTimes(1);
    expect(h.implementation.findSuper).not.toHaveBeenCalled();
  });

  it('反向有入口时 Mod-u 优先于先注册的同键绑定（Prec.high 的判据）', async () => {
    const { run } = mount({ languageId: 'rust', fallbackFirst: true });

    expect(run('Mod-u')).toBe(true);

    await vi.waitFor(() => expect(h.implementation.findSuper).toHaveBeenCalledTimes(1));
    expect(fallbackRun).not.toHaveBeenCalled();
  });

  it('候选列表 confirm 走 NavigateGoal 通道（复用注入的 navigateToLocation）', async () => {
    h.implementation.findImplementations.mockResolvedValue(
      hierarchy([target('file:///repo/src/a.rs', 1), target('file:///repo/src/b.rs', 2)]),
    );
    const { run } = mount();
    run('Mod-Alt-b');
    await vi.waitFor(() => expect(useSymbolNavStore.getState().open).toBe(true));

    await act(async () => {
      await useSymbolNavStore.getState().confirm();
    });

    await vi.waitFor(() => expect(h.addTab).toHaveBeenCalledTimes(1));
    expect(h.setNavigateGoal).toHaveBeenCalledWith(
      expect.objectContaining({ tabKey: 'k1', line: 2, col: 0 }),
    );
  });
});
