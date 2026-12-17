import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useHierarchyCursorStore } from '../../../store/hierarchyCursorStore';
import { hierarchyCursorProjection } from '../hierarchyCursorProjection';
import { hierarchyGlyph } from '../hierarchyLabels';
import {
  hierarchyOverlayField,
  setHierarchyOverlayEffect,
  type HierarchyOverlayEntry,
} from '../hierarchyOverlay';

const DOC = ['interface Greeter {', '  greet(): void;', '}', 'class English {', '}'].join('\n');

function entry(count: number, role: HierarchyOverlayEntry['role'] = 'interface') {
  return {
    role,
    count,
    targets: Array.from({ length: count }, (_, i) => ({
      uri: `file:///i${i}.ts`,
      line: i,
      character: 0,
      preview: '',
    })),
  } satisfies HierarchyOverlayEntry;
}

/** 每个用例用独立投影键：store 是模块单例，activators 表跨用例存活。 */
let keySeq = 0;
function nextKey(): string {
  keySeq += 1;
  return `tab-${keySeq}`;
}

interface MakeViewOptions {
  projectionKey: string;
  isActive: () => boolean;
}

function makeView({ projectionKey, isActive }: MakeViewOptions) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({
      doc: DOC,
      extensions: [hierarchyCursorProjection({ projectionKey, isActive }), hierarchyOverlayField],
    }),
    parent,
  });
}

function resetStore() {
  useHierarchyCursorStore.setState({ projectionKey: null, entry: null, activate: null });
}

/** T3：投影发布已合帧（rAF）—— 推进一帧让挂起的发布落地。 */
function flushFrame() {
  vi.advanceTimersByTime(32);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  resetStore();
});

describe('1.4 光标行提示 — 从同一份 overlay 读，零额外请求', () => {
  it('光标在声明行 → 投影出该行条目；计数与 ⤓N 逐字一致', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(3)]])) });
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    flushFrame();

    const projected = useHierarchyCursorStore.getState().entry;
    expect(projected).toMatchObject({ role: 'interface', count: 3 });
    // 状态栏文案与 gutter 图标共用 `hierarchyGlyph`（唯一实现）→ 计数不可能漂移。
    expect(hierarchyGlyph(projected!.role, projected!.count)).toBe('⤓3');
    view.destroy();
  });

  it('光标移到无关系的行 → 投影为空（状态栏项不渲染空壳）', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(1)]])) });
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toBeNull();
    view.destroy();
  });

  it('overlay 为空 → 不投影任何东西（无请求、无提示）', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toBeNull();
    view.destroy();
  });

  it('overlay 在光标不动时到达（异步查询回来）也必须投影出来', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toBeNull();

    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(2)]])) });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toMatchObject({ count: 2 });
    view.destroy();
  });

  it('反向条目投影为 ⤒（同一条 overlay，同一份结果）', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({
      effects: setHierarchyOverlayEffect.of(new Map([[2, entry(1, 'implementation')]])),
    });
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    flushFrame();
    const projected = useHierarchyCursorStore.getState().entry!;
    expect(hierarchyGlyph(projected.role, projected.count)).toBe('⤒');
    view.destroy();
  });

  it('视图销毁即清条目（不留下上一页的提示）', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(1)]])) });
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).not.toBeNull();
    view.destroy();
    expect(useHierarchyCursorStore.getState().entry).toBeNull();
  });

  it('文档编辑清空覆盖（陈旧行号的提示必须消失）', () => {
    const view = makeView({ projectionKey: nextKey(), isActive: () => true });
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(1)]])) });
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).not.toBeNull();

    view.dispatch({ changes: { from: 0, insert: '// edit\n' } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toBeNull();
    view.destroy();
  });

  it('执行器由装配层注入；点击提示与点图标走同一条分流', () => {
    const projectionKey = nextKey();
    const activate = vi.fn();
    useHierarchyCursorStore.getState().setActivate(projectionKey, activate);
    const e = entry(1);
    useHierarchyCursorStore.getState().setEntry(projectionKey, e);
    useHierarchyCursorStore.getState().activate!(e);
    expect(activate).toHaveBeenCalledWith(e);
  });
});

describe('1.4 多编辑器串扰（Fix 4：状态按编辑器归属）', () => {
  it('非活动编辑器不发布（后台 dispatch / 隐藏 tab 不得覆盖活动提示）', () => {
    const hidden = makeView({ projectionKey: nextKey(), isActive: () => false });
    hidden.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(9)]])) });
    hidden.dispatch({ selection: { anchor: hidden.state.doc.line(1).from } });
    flushFrame();

    expect(useHierarchyCursorStore.getState().entry).toBeNull();
    hidden.destroy();
  });

  it('两个编辑器交替发布 → 状态栏只看到活动 tab 的条目', () => {
    const keyA = nextKey();
    const keyB = nextKey();
    let activeKey = keyA;
    const viewA = makeView({ projectionKey: keyA, isActive: () => activeKey === keyA });
    const viewB = makeView({ projectionKey: keyB, isActive: () => activeKey === keyB });

    viewA.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(2)]])) });
    viewA.dispatch({ selection: { anchor: viewA.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState()).toMatchObject({
      projectionKey: keyA,
      entry: { count: 2 },
    });

    // 切到 B：B 发布自己的条目；A 即使再收到 dispatch 也不得覆盖。
    activeKey = keyB;
    viewB.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[2, entry(5)]])) });
    viewB.dispatch({ selection: { anchor: viewB.state.doc.line(2).from } });
    viewA.dispatch({ selection: { anchor: viewA.state.doc.line(1).from } });
    flushFrame();

    expect(useHierarchyCursorStore.getState()).toMatchObject({
      projectionKey: keyB,
      entry: { count: 5 },
    });
    viewA.destroy();
    viewB.destroy();
  });

  it('关闭非活动 tab 不清活动条目的提示', () => {
    const keyA = nextKey();
    const keyB = nextKey();
    let activeKey = keyB;
    const viewA = makeView({ projectionKey: keyA, isActive: () => activeKey === keyA });
    const viewB = makeView({ projectionKey: keyB, isActive: () => activeKey === keyB });

    viewB.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(3)]])) });
    viewB.dispatch({ selection: { anchor: viewB.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toMatchObject({ count: 3 });

    // A 从没发布过（非活动）；关掉它不得清掉 B 的条目。
    activeKey = keyB;
    viewA.destroy();
    expect(useHierarchyCursorStore.getState()).toMatchObject({
      projectionKey: keyB,
      entry: { count: 3 },
    });
    viewB.destroy();
  });

  it('同 workspace 的两个文件 tab（不同 tab.id）也不得串扰', () => {
    // 归属键必须唯一标识**编辑器**：`tab.id`（稳定 opaque 实例身份，与文件路径无关）
    // 就是那个键，同一项目的每个文件 tab 各自一个 —— 只按 workspace tabKey 归属时，
    // 关闭隐藏 tab 仍会清掉活动编辑器的提示。
    const keyA = 'file-tab:a';
    const keyB = 'file-tab:b';
    const activeKey = keyB;
    const viewA = makeView({ projectionKey: keyA, isActive: () => activeKey === keyA });
    const viewB = makeView({ projectionKey: keyB, isActive: () => activeKey === keyB });

    viewB.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(2)]])) });
    viewB.dispatch({ selection: { anchor: viewB.state.doc.line(1).from } });
    flushFrame();

    viewA.destroy();
    expect(useHierarchyCursorStore.getState()).toMatchObject({
      projectionKey: keyB,
      entry: { count: 2 },
    });
    viewB.destroy();
  });

  it('切走后自己遗留的条目被撤回（状态栏不显示隐藏文件的提示）', () => {
    const keyA = nextKey();
    let active = true;
    const view = makeView({ projectionKey: keyA, isActive: () => active });
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry(4)]])) });
    view.dispatch({ selection: { anchor: view.state.doc.line(1).from } });
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toMatchObject({ count: 4 });

    active = false;
    view.dispatch({});
    flushFrame();
    expect(useHierarchyCursorStore.getState().entry).toBeNull();
    view.destroy();
  });
});
