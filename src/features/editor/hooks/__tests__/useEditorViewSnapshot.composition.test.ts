/**
 * 组字期间的视图状态发布边界（症状：拼音字还没显示完、候选列表不出现）。
 *
 * 契约：组字事务**不得**触发 `saveEditorSnapshot`（读 `scrollTop` 强制布局）与
 * `setCursorPosition`（全局 store 写入 / 状态栏重渲）；settle 后一次性发布最终状态。
 */
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorCompositionGate } from '@/features/editor/api/editorComposition';
import type { BreakpointEntry } from '@/features/runner/types';
import { useEditorStore } from '@/shared/store/editorStore';
import type { FileTab } from '@/shared/types';
import { getViewSnapshot } from '@/shared/utils/editorViewState';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { stubLayout } from '@/testing/layout';

import { useEditorViewSnapshot } from '../useEditorViewSnapshot';

const KEY = 'p1';
const TAB_ID = 'tab-a';

function fileTab(): FileTab {
  return {
    id: TAB_ID,
    workspace: WorkspaceSession.of('p1', null),
    filePath: '/repo/a.ts',
    fileName: 'a.ts',
    content: { content: '', is_binary: false, size: 0 },
    isDirty: false,
    savedContent: '',
    contentRevision: 0,
  };
}

function composition(type: 'compositionstart' | 'compositionend'): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, data: '' });
}

// 写快照现要求「有布局盒 + 恢复完成（done）」。jsdom 无布局，必须造布局盒并走一次
// handleCreateEditor（无快照时它直接置 done）—— 只补夹具，不放宽生产守卫。
const bpSyncType = StateEffect.define<readonly BreakpointEntry[]>();
const bpSyncEffect = (entries: readonly BreakpointEntry[]) => bpSyncType.of(entries);

beforeEach(() => {
  vi.useFakeTimers();
  useEditorStore.setState({
    cursorPosition: null,
    tabs: {
      [KEY]: {
        tabs: [
          {
            id: TAB_ID,
            scope: { kind: 'app' },
            title: 'a.ts',
            data: {
              kind: 'file',
              filePath: '/repo/a.ts',
              fileName: 'a.ts',
              content: { content: '', is_binary: false, size: 0 },
              isDirty: false,
            },
          },
        ],
      },
    },
    editorLayout: {},
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useEditorViewSnapshot — IME 组字期间延后视图状态发布', () => {
  it('组字事务不写光标、不更新快照；settle 后各发布一次最终状态', async () => {
    const view = new EditorView({
      state: EditorState.create({ doc: '', extensions: [editorCompositionGate] }),
    });
    document.body.appendChild(view.dom);
    stubLayout(view.scrollDOM, { clientHeight: 200, scrollHeight: 2000 });
    const editorViewRef = { current: view };
    const setSelectionLines = vi.fn();
    const setToolbarPos = vi.fn();

    const hook = renderHook(() =>
      useEditorViewSnapshot({
        tabKey: KEY,
        tabId: TAB_ID,
        tab: fileTab(),
        absFilePath: '/repo/a.ts',
        bpSyncEffect,
        lastSyncedBpKeyRef: { current: '' },
        setSelectionLines,
        setToolbarPos,
        editorViewRef,
        setEditorViewEpoch: vi.fn(),
        consumeOnViewCreate: () => false,
        isActive: true,
      }),
    );
    view.dispatch({ effects: StateEffect.appendConfig.of(hook.result.current.viewStateExt) });
    // 进入 done 状态：无快照时 handleCreateEditor 直接置 done（写守卫放行）。
    act(() => {
      hook.result.current.handleCreateEditor(view);
    });

    const setCursor = vi.spyOn(useEditorStore.getState(), 'setCursorPosition');

    // 普通输入：合帧发布（T3）—— 下一帧发布一次（不再逐事务同步）。
    act(() => {
      view.dispatch({ changes: { from: 0, insert: 'a' }, selection: { anchor: 1 } });
    });
    await act(async () => {
      vi.advanceTimersByTime(32);
      await Promise.resolve();
    });
    expect(setCursor).toHaveBeenCalledTimes(1);
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')?.selection?.ranges[0]?.anchor).toBe(1);

    // 组字：事务多次推进文档，但不得读写布局 / 不得通知全局 store。
    act(() => {
      view.contentDOM.dispatchEvent(composition('compositionstart'));
    });
    act(() => {
      view.dispatch({
        changes: { from: 1, insert: '拼' },
        selection: { anchor: 2 },
        userEvent: 'input.type.compose',
      });
      view.dispatch({
        changes: { from: 2, insert: '音' },
        selection: { anchor: 3 },
        userEvent: 'input.type.compose',
      });
    });
    expect(setCursor).toHaveBeenCalledTimes(1);
    // 快照仍停在组字前（anchor 1），没有把未确认文本写进缓存。
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')?.selection?.ranges[0]?.anchor).toBe(1);

    // settle：一次性发布最终状态（doc = 'a拼音'，head = 3）。
    act(() => {
      view.contentDOM.dispatchEvent(composition('compositionend'));
    });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(32);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(setCursor).toHaveBeenCalledTimes(2);
    expect(useEditorStore.getState().cursorPosition).toEqual({ line: 1, col: 3 });
    expect(getViewSnapshot(KEY, TAB_ID, 'editor')?.selection?.ranges[0]?.anchor).toBe(3);

    hook.unmount();
    view.destroy();
  });

  it('光标位置未变时 setCursorPosition 不产生新快照（不通知订阅者）', () => {
    const before = { line: 2, col: 4 };
    useEditorStore.setState({ cursorPosition: before });
    const listener = vi.fn();
    const unsubscribe = useEditorStore.subscribe(listener);

    useEditorStore.getState().setCursorPosition({ line: 2, col: 4 });

    expect(useEditorStore.getState().cursorPosition).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
