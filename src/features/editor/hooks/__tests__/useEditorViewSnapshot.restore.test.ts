/**
 * 编辑器视图现场恢复状态机（任务 12-15 Step 2）：
 * - I1 有布局盒才写快照（隐藏 / 未测量 / detach 不写）；
 * - I2 恢复完成（restore === 'done'）前不写；
 * - I3 恢复走 `view.requestMeasure` 就绪屏障，未测量挂起而非 clamp 成 0；
 * - 触发：handleCreateEditor / isActive 由 false→true / reload 重置。
 *
 * 变异验证结论（任务 12-15 Step 2）：
 * 1) 去掉 `restoreRef !== 'done'` 守卫 → 4 红（含 I2 用例）；
 * 2) 去掉 `hasLayoutBox` 写守卫 → 2 红（A2 隐藏期 dispatch / 卸载）；
 * 3) 把 `targetScrollTop` 换回直接 `Math.min(snap, max)` clamp → 3 红（含 A1 负例未测量挂起）。
 * 均还原后全绿。
 *
 * T3 后续（2026-12-16）：写快照不再读 clientHeight/scrollHeight/scrollTop（会强制同步布局，
 * 每键触发整页 Layout），改为维护滚动位置缓存（scroll 事件 + 恢复回调）；I1 的
 * 「不写 0 覆盖真实位置」由缓存天然保证（隐藏视图不产生 scroll 事件），A2/A4 断言随之更新。
 */
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorInsertPortId } from '@/features/editor/api/editorInsertPort';
import {
  editorIdentityOfTab,
  getEditorView,
  subscribeEditorViewCreated,
  unregisterEditorView,
} from '@/features/editor/api/editorViews';
import type { BreakpointEntry } from '@/features/runner/types';
import { unregisterInsertPort } from '@/shared/inputs/insertPorts';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { FileTab } from '@/shared/types';
import { __resetForTest, getViewSnapshot, setViewSnapshot } from '@/shared/utils/editorViewState';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { stubLayout } from '@/testing/layout';

import { useEditorViewSnapshot } from '../useEditorViewSnapshot';

const KEY = 'p1';
const TAB_ID = 'tab-a';
const FILE_PATH = '/repo/a.ts';
const DOC = 'line one\nline two\nline three';
const SNAP_SELECTION = { ranges: [{ anchor: 7, head: 7 }], main: 0 };

const noop = () => {};
const bpSyncType = StateEffect.define<readonly BreakpointEntry[]>();
const bpSyncEffect = (entries: readonly BreakpointEntry[]) => bpSyncType.of(entries);

// CM6 的 requestMeasure 经 view.win.requestAnimationFrame 调度测量，write 阶段在
// 测量完成后执行。jsdom 无真实帧，手动 flush（与 useNavigateGoal 测试同惯用法）。
let rafCallbacks: Array<() => void> = [];
const rafStub = vi.fn((cb: FrameRequestCallback) => {
  rafCallbacks.push(() => cb(0));
  return rafCallbacks.length;
});
const rafCancelStub = vi.fn();

/** 冲刷所有已排队（含嵌套调度）的动画帧。 */
function flushRaf() {
  for (let i = 0; i < 4 && rafCallbacks.length > 0; i++) {
    const cbs = rafCallbacks;
    rafCallbacks = [];
    for (const cb of cbs) cb();
  }
}

/** 跑完一个完整测量周期：rAF → measure → write（武装微任务）→ 微任务落地。 */
async function runMeasureCycle() {
  await act(async () => {
    flushRaf();
    await flushMicrotasks();
  });
}

function fileTab(): FileTab {
  return {
    id: TAB_ID,
    workspace: WorkspaceSession.of('p1', null),
    filePath: FILE_PATH,
    fileName: 'a.ts',
    content: { content: '', is_binary: false, size: 0 },
    isDirty: false,
    savedContent: '',
    contentRevision: 0,
  };
}

function makeView(): EditorView {
  const view = new EditorView({ state: EditorState.create({ doc: DOC }) });
  document.body.appendChild(view.dom);
  return view;
}

interface HarnessOptions {
  isActive?: boolean;
  consumeOnViewCreate?: () => boolean;
  tabKey?: string;
  tabId?: string;
}

function renderHarness(opts: HarnessOptions = {}) {
  const view = makeView();
  const editorViewRef: { current: EditorView | null } = { current: null };
  const lastSyncedBpKeyRef = { current: '' };
  const consumeOnViewCreate = opts.consumeOnViewCreate ?? (() => false);
  const tabKey = opts.tabKey ?? KEY;
  const tabId = opts.tabId ?? TAB_ID;

  const hook = renderHook(
    ({ isActive }: { isActive: boolean }) =>
      useEditorViewSnapshot({
        tabKey,
        tabId,
        tab: fileTab(),
        absFilePath: FILE_PATH,
        bpSyncEffect,
        lastSyncedBpKeyRef,
        setSelectionLines: noop,
        setToolbarPos: noop,
        editorViewRef,
        setEditorViewEpoch: noop,
        consumeOnViewCreate,
        isActive,
      }),
    { initialProps: { isActive: opts.isActive ?? true } },
  );

  return { view, editorViewRef, hook };
}

function attachPublisher(view: EditorView, ext: Extension) {
  view.dispatch({ effects: StateEffect.appendConfig.of(ext) });
}

let identity: string | null = null;

beforeEach(() => {
  __resetForTest();
  rafCallbacks = [];
  rafStub.mockClear();
  rafCancelStub.mockClear();
  vi.stubGlobal('requestAnimationFrame', rafStub);
  vi.stubGlobal('cancelAnimationFrame', rafCancelStub);
  useProjectStore.setState({ projects: [{ id: 'p1', path: '/repo' }] });
  identity = editorIdentityOfTab('p1', FILE_PATH);
  useEditorStore.setState({
    cursorPosition: null,
    tabs: { [KEY]: { tabs: [] } },
    editorLayout: {},
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (identity) {
    for (let i = 0; i < 10 && getEditorView(identity); i += 1) unregisterEditorView(identity);
  }
  unregisterInsertPort(editorInsertPortId(KEY, TAB_ID));
  document.body.innerHTML = '';
});

describe('useEditorViewSnapshot — 恢复状态机（I1 / I2 / I3）', () => {
  it('A1 有布局盒就恢复 scrollTop 与 selection', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 600, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness();
    stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(view, hook.result.current.viewStateExt);

    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();

    expect(view.scrollDOM.scrollTop).toBe(600);
    expect(view.state.selection.main.anchor).toBe(7);
    // 恢复完成后写入的是恢复后的状态，而不是挂载初值 0。
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')?.scrollTop).toBe(600);

    hook.unmount();
    view.destroy();
  });

  it('A1 负例：未测量挂起（不 clamp 成 0、不改写快照）；布局就绪 + 变可见后恢复', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 600, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness({ isActive: false });
    const setLayout = stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 0 });
    attachPublisher(view, hook.result.current.viewStateExt);

    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();

    expect(view.scrollDOM.scrollTop).toBe(0);
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')).toEqual({
      scrollTop: 600,
      selection: SNAP_SELECTION,
    });

    // 布局抬起来 + 变为可见 → 挂起的恢复补跑。
    setLayout({ clientHeight: 200, scrollHeight: 2000 });
    act(() => {
      hook.rerender({ isActive: true });
    });
    await runMeasureCycle();

    expect(view.scrollDOM.scrollTop).toBe(600);
    expect(view.state.selection.main.anchor).toBe(7);

    hook.unmount();
    view.destroy();
  });

  it('A2 隐藏期间（isActive:false + 布局 0）dispatch 变化不写快照', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 500, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness();
    const setLayout = stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(view, hook.result.current.viewStateExt);
    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();
    expect(view.scrollDOM.scrollTop).toBe(500);

    // 模拟 display:none：布局归零、scrollTop 读作 0，且不再是活动 tab。
    setLayout({ clientHeight: 0, scrollHeight: 0 });
    view.scrollDOM.scrollTop = 0;
    act(() => {
      hook.rerender({ isActive: false });
    });
    act(() => {
      view.dispatch({ selection: { anchor: 2 } });
    });
    await runMeasureCycle();

    expect(getViewSnapshot(KEY, TAB_ID, 'editor')).toEqual({
      scrollTop: 500,
      selection: SNAP_SELECTION,
    });

    hook.unmount();
    view.destroy();
  });

  it('A2 隐藏期间（布局 0）卸载兜底保存不把 scrollTop 覆盖成 0', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 500, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness();
    const setLayout = stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(view, hook.result.current.viewStateExt);
    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();

    setLayout({ clientHeight: 0, scrollHeight: 0 });
    view.scrollDOM.scrollTop = 0;
    act(() => {
      hook.rerender({ isActive: false });
    });
    act(() => {
      view.dispatch({ selection: { anchor: 2 } });
    });
    act(() => {
      hook.unmount();
    });

    // 缓存里保留的是最后一次真实滚动位置（隐藏不产生 scroll 事件），不是 display:none 下的 0。
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')?.scrollTop).toBe(500);

    view.destroy();
  });

  it('A4 scroll 事件更新滚动缓存；发布快照不读 clientHeight / scrollHeight / scrollTop', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 500, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness();
    stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(view, hook.result.current.viewStateExt);
    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();

    // 模拟用户滚动：设置 scrollTop 并触发 scroll 事件 → 缓存更新。
    view.scrollDOM.scrollTop = 720;
    act(() => {
      view.scrollDOM.dispatchEvent(new Event('scroll'));
    });

    // 统计发布周期的布局属性读取次数。
    let layoutReads = 0;
    for (const key of ['clientHeight', 'scrollHeight', 'scrollTop'] as const) {
      const desc = Object.getOwnPropertyDescriptor(view.scrollDOM, key);
      if (desc?.get) {
        Object.defineProperty(view.scrollDOM, key, {
          configurable: true,
          get: () => {
            layoutReads += 1;
            return desc.get!.call(view.scrollDOM);
          },
        });
      }
    }

    act(() => {
      view.dispatch({ selection: { anchor: 4 } });
    });
    await runMeasureCycle();

    expect(getViewSnapshot(KEY, TAB_ID, 'editor')).toEqual({
      scrollTop: 720,
      selection: { ranges: [{ anchor: 4, head: 4 }], main: 0 },
    });
    expect(layoutReads).toBe(0);

    hook.unmount();
    view.destroy();
  });

  it('I2 恢复完成前不写快照；恢复完成后正常写入', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 600, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness({ isActive: true });
    const setLayout = stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 0 });
    attachPublisher(view, hook.result.current.viewStateExt);

    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();

    // 布局就绪，但恢复仍挂起（尚未有触发）：此时写入必须被 I2 拦住。
    setLayout({ clientHeight: 200, scrollHeight: 2000 });
    act(() => {
      view.dispatch({ selection: { anchor: 2 } });
    });
    await runMeasureCycle();
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')).toEqual({
      scrollTop: 600,
      selection: SNAP_SELECTION,
    });

    // 补一次触发（变可见）让挂起的恢复完成。
    act(() => {
      hook.rerender({ isActive: false });
    });
    act(() => {
      hook.rerender({ isActive: true });
    });
    await runMeasureCycle();
    expect(view.scrollDOM.scrollTop).toBe(600);
    expect(view.state.selection.main.anchor).toBe(7);

    // 恢复完成（done）后再 dispatch → 正常写入（T3 合帧：下一帧发布）。
    act(() => {
      view.dispatch({ selection: { anchor: 3 } });
    });
    await runMeasureCycle();
    const snap = getViewSnapshot(KEY, TAB_ID, 'editor');
    expect(snap?.selection?.ranges[0]?.anchor).toBe(3);
    expect(snap?.scrollTop).toBe(600);

    hook.unmount();
    view.destroy();
  });

  it('A3 隐藏挂载（isActive:false + 布局 0）→ 变可见补恢复', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 600, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness({ isActive: false });
    const setLayout = stubLayout(view.scrollDOM, { clientHeight: 0, scrollHeight: 0 });
    attachPublisher(view, hook.result.current.viewStateExt);

    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();
    expect(view.scrollDOM.scrollTop).toBe(0);

    setLayout({ clientHeight: 200, scrollHeight: 2000 });
    act(() => {
      hook.rerender({ isActive: true });
    });
    await runMeasureCycle();

    expect(view.scrollDOM.scrollTop).toBe(600);
    expect(view.state.selection.main.anchor).toBe(7);

    hook.unmount();
    view.destroy();
  });

  it('R6 用户意图导航目标优先：consumeOnViewCreate 为 true 时不恢复快照', async () => {
    setViewSnapshot(KEY, TAB_ID, 'editor', { scrollTop: 600, selection: SNAP_SELECTION });
    const { view, hook } = renderHarness({ consumeOnViewCreate: () => true });
    stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(view, hook.result.current.viewStateExt);

    act(() => {
      hook.result.current.handleCreateEditor(view);
    });
    await runMeasureCycle();

    expect(view.scrollDOM.scrollTop).toBe(0);
    expect(view.state.selection.main.anchor).toBe(0);

    hook.unmount();
    view.destroy();
  });
});

describe('useEditorViewSnapshot — 跨项目切换（A5 · 快照键含 tabKey）', () => {
  it('p1 卸载 → p2 挂载（不复用 p1 快照）→ 切回 p1 重挂仍恢复位置与选区', async () => {
    setViewSnapshot('p1', TAB_ID, 'editor', { scrollTop: 600, selection: SNAP_SELECTION });

    // 项目 A 挂载 + 恢复
    const a1 = renderHarness({ tabKey: 'p1', isActive: true });
    stubLayout(a1.view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(a1.view, a1.hook.result.current.viewStateExt);
    act(() => {
      a1.hook.result.current.handleCreateEditor(a1.view);
    });
    await runMeasureCycle();
    expect(a1.view.scrollDOM.scrollTop).toBe(600);
    expect(a1.view.state.selection.main.anchor).toBe(7);

    // 切到项目 B：项目 A 整套编辑器卸载（切走前布局仍有效 → 兜底保存一次）
    act(() => {
      a1.hook.unmount();
    });
    a1.view.destroy();

    // 项目 B 挂载（不同 tabKey，同 tabId）：不得错用 A 的快照
    const b = renderHarness({ tabKey: 'p2', isActive: true });
    stubLayout(b.view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(b.view, b.hook.result.current.viewStateExt);
    act(() => {
      b.hook.result.current.handleCreateEditor(b.view);
    });
    await runMeasureCycle();
    expect(b.view.scrollDOM.scrollTop).toBe(0);
    expect(b.view.state.selection.main.anchor).toBe(0);
    act(() => {
      b.hook.unmount();
    });
    b.view.destroy();

    // 切回项目 A：同一 (tabKey, tabId) 快照仍在 → 位置与选区恢复
    const a2 = renderHarness({ tabKey: 'p1', isActive: true });
    stubLayout(a2.view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(a2.view, a2.hook.result.current.viewStateExt);
    act(() => {
      a2.hook.result.current.handleCreateEditor(a2.view);
    });
    await runMeasureCycle();
    expect(a2.view.scrollDOM.scrollTop).toBe(600);
    expect(a2.view.state.selection.main.anchor).toBe(7);
    act(() => {
      a2.hook.unmount();
    });
    a2.view.destroy();
  });
});

describe('useEditorViewSnapshot — 视图创建通知', () => {
  it('handleCreateEditor 末尾通知订阅者当前视图（供注释译文恢复等晚绑定消费者）', async () => {
    const received: EditorView[] = [];
    const unsubscribe = subscribeEditorViewCreated((view) => received.push(view));
    const { view, hook } = renderHarness();
    stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    attachPublisher(view, hook.result.current.viewStateExt);
    try {
      act(() => {
        hook.result.current.handleCreateEditor(view);
      });
      expect(received).toEqual([view]);
      await runMeasureCycle();
    } finally {
      unsubscribe();
      hook.unmount();
      view.destroy();
    }
  });
});
