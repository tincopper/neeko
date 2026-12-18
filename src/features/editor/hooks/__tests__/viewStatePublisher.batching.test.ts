/**
 * 视图状态发布合帧（T3）：
 * - 同一帧内的多条事务只发布一次；
 * - 发布值等值时零 store 写 / 零 setState（`setSelectionLines` / `setToolbarPos` 不重复触发）；
 * - 隐藏 tab（getIsActive=false）不发布（不读布局、不写 store、不 setState）。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorCompositionGate } from '@/features/editor/api/editorComposition';
import { useEditorStore } from '@/shared/store/editorStore';
import { stubLayout } from '@/testing/layout';

import { SELECTION_TOOLBAR_GAP_PX, useViewStatePublisher } from '../viewStatePublisher';

const views: EditorView[] = [];

function setup(opts: { active?: () => boolean } = {}) {
  const saveSnapshot = vi.fn();
  const setSelectionLines = vi.fn();
  const setToolbarPos = vi.fn();
  const hook = renderHook(() =>
    useViewStatePublisher({
      saveSnapshot,
      setSelectionLines,
      setToolbarPos,
      getIsActive: opts.active ?? (() => true),
    }),
  );
  const view = new EditorView({
    state: EditorState.create({
      doc: 'hello world\nsecond line',
      extensions: [editorCompositionGate, hook.result.current],
    }),
  });
  document.body.appendChild(view.dom);
  stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
  vi.spyOn(view, 'coordsAtPos').mockReturnValue({
    top: 10,
    bottom: 20,
    left: 5,
    right: 50,
    x: 5,
    y: 10,
    toJSON: () => {},
  } as DOMRect);
  views.push(view);
  return { view, saveSnapshot, setSelectionLines, setToolbarPos, hook };
}

/** 推进一个动画帧（假定时器下 rAF 周期 16ms）。 */
function nextFrame() {
  vi.advanceTimersByTime(32);
}

beforeEach(() => {
  vi.useFakeTimers();
  useEditorStore.setState({ cursorPosition: null });
});

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('useViewStatePublisher — rAF 合帧', () => {
  it('同一帧内多条事务只发布一次（快照 / 光标 / 选区各一次）', () => {
    const { view, saveSnapshot, setSelectionLines } = setup();
    const cursorWrites = vi.fn();
    const unsubscribe = useEditorStore.subscribe(cursorWrites);

    // 同一帧内连发 3 条事务（选区变化）
    view.dispatch({ selection: { anchor: 1, head: 3 } });
    view.dispatch({ selection: { anchor: 2, head: 4 } });
    view.dispatch({ changes: { from: 0, insert: 'x' }, selection: { anchor: 3 } });

    // 未到帧尾：尚未发布
    expect(saveSnapshot).not.toHaveBeenCalled();
    expect(cursorWrites).not.toHaveBeenCalled();

    nextFrame();
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
    expect(cursorWrites).toHaveBeenCalledTimes(1);
    expect(setSelectionLines).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('发布值等值时不重复 setSelectionLines / setToolbarPos', () => {
    const { view, setSelectionLines, setToolbarPos } = setup();

    view.dispatch({ selection: { anchor: 1, head: 3 } });
    nextFrame();
    expect(setSelectionLines).toHaveBeenCalledTimes(1);
    expect(setToolbarPos).toHaveBeenCalledTimes(1);
    // 工具条锚点在选区下缘再落 GAP（与高亮行拉开距离，不贴边）。
    expect(setToolbarPos).toHaveBeenLastCalledWith({ top: 20 + SELECTION_TOOLBAR_GAP_PX, left: 5 });
    expect(setSelectionLines).toHaveBeenLastCalledWith({ startLine: 1, endLine: 1 });

    // 选区变了（1..3 → 1..4）但行范围与几何一致（coordsAtPos 被 stub 为常量）
    view.dispatch({ selection: { anchor: 1, head: 4 } });
    nextFrame();
    expect(setSelectionLines).toHaveBeenCalledTimes(1);
    expect(setToolbarPos).toHaveBeenCalledTimes(1);

    // 选区清空 → 发一次 null；再发一次空选区 → 不再发
    view.dispatch({ selection: { anchor: 1 } });
    nextFrame();
    expect(setSelectionLines).toHaveBeenCalledTimes(2);
    expect(setSelectionLines).toHaveBeenLastCalledWith(null);
    expect(setToolbarPos).toHaveBeenLastCalledWith(null);

    view.dispatch({ selection: { anchor: 2 } });
    nextFrame();
    expect(setSelectionLines).toHaveBeenCalledTimes(2);
  });

  it('隐藏 tab（getIsActive=false）不发布：不读快照、不写 store、不 setState', () => {
    const { view, saveSnapshot, setSelectionLines, setToolbarPos } = setup({
      active: () => false,
    });
    const cursorWrites = vi.fn();
    const unsubscribe = useEditorStore.subscribe(cursorWrites);

    view.dispatch({ selection: { anchor: 1, head: 3 }, changes: { from: 0, insert: 'x' } });
    nextFrame();

    expect(saveSnapshot).not.toHaveBeenCalled();
    expect(cursorWrites).not.toHaveBeenCalled();
    expect(setSelectionLines).not.toHaveBeenCalled();
    expect(setToolbarPos).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('从隐藏恢复为活动后，下一次事务照常合帧发布', () => {
    let active = false;
    const { view, saveSnapshot } = setup({ active: () => active });

    view.dispatch({ selection: { anchor: 1, head: 3 } });
    nextFrame();
    expect(saveSnapshot).not.toHaveBeenCalled();

    active = true;
    view.dispatch({ selection: { anchor: 2 } });
    nextFrame();
    expect(saveSnapshot).toHaveBeenCalledTimes(1);
  });
});
