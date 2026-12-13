/**
 * C2：非受控编辑器的文档同步契约。
 *
 * 行为清单：
 * - 按键路径不序列化整文档、不写 store 内容，只在首次变脏时置标记；
 * - 输入空闲 300ms 后回写一次快照；
 * - 卸载时立即回写（切 tab 不丢未保存内容）；
 * - 外部写入（revision 变化）把新文本推入视图，且不触发回写 / 脏翻转（无回环）。
 */
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushEditorAsync } from '@/features/editor/api/editorFlush';
import {
  DOC_SYNC_IDLE_MS,
  EXTERNAL_DOC_CHANGE,
  useEditorDocSync,
} from '@/features/editor/hooks/useEditorDocSync';
import { useEditorStore } from '@/shared/store/editorStore';
import type { FileTab } from '@/shared/types';

const KEY = 'p1';
const TAB_ID = 'tab-a';

function fileTab(content: string): FileTab {
  return {
    id: TAB_ID,
    scope: { kind: 'app' },
    title: 'a.ts',
    data: {
      kind: 'file',
      filePath: '/repo/a.ts',
      fileName: 'a.ts',
      content: { content, is_binary: false, size: content.length },
      isDirty: false,
      savedContent: content,
      contentRevision: 0,
    },
  };
}

function seed(content: string): void {
  useEditorStore.setState({
    tabs: { [KEY]: { tabs: [fileTab(content)] } },
    editorLayout: {},
  });
}

function data() {
  const tab = useEditorStore.getState().tabs[KEY]?.tabs[0];
  if (!tab || tab.data.kind !== 'file') throw new Error('file tab missing');
  return tab.data;
}

const views: EditorView[] = [];

interface HarnessProps {
  revision: number;
  snapshot: string;
  isDirty?: boolean;
}

/** 真实 EditorView + 真实 store；`rerender` 驱动外部写入（revision + 快照）。 */
function harness(initial: string) {
  seed(initial);
  const view = new EditorView({ state: EditorState.create({ doc: initial }) });
  views.push(view);
  const viewRef: React.MutableRefObject<EditorView | null> = { current: view };
  const hook = renderHook(
    ({ revision, snapshot, isDirty }: HarnessProps) =>
      useEditorDocSync({
        tabKey: KEY,
        tabId: TAB_ID,
        editorViewRef: viewRef,
        viewEpoch: 1,
        contentRevision: revision,
        snapshot,
        isDirty: isDirty ?? false,
      }),
    { initialProps: { revision: 0, snapshot: initial, isDirty: false } },
  );
  // 与 FileEditor 的装配等价：hook 产出的 updateListener 进入编辑器配置。
  view.dispatch({ effects: StateEffect.appendConfig.of(hook.result.current.docSyncExt) });
  return { hook, view, viewRef };
}

/**
 * 与 `useEditorViewSnapshot` 的卸载清理同形：**先声明的 hook 先执行 cleanup**，
 * 它会把自己的 `editorViewRef` 置空。文档回写不能依赖「cleanup 时 ref 仍然指向视图」。
 */
function useClearRefOnUnmount(ref: React.MutableRefObject<EditorView | null>) {
  useEffect(
    () => () => {
      ref.current = null;
    },
    [ref],
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  seed('const a = 1;');
});

function compositionEvent(type: 'compositionstart' | 'compositionend'): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, data: '' });
}

/** 推进 gate 的 microtask → RAF 检查链（真实 `EditorView` 时序）。 */
async function settleCompositionEnd(view: EditorView): Promise<void> {
  act(() => {
    view.contentDOM.dispatchEvent(compositionEvent('compositionend'));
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
}

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.useRealTimers();
});

describe('useEditorDocSync（C2）', () => {
  it('按键不立刻写 store，只做脏翻转；空闲后回写快照', () => {
    const { view } = harness('const a = 1;');

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: '2' } });
    });

    expect(data().isDirty).toBe(true);
    expect(data().content.content).toBe('const a = 1;');

    act(() => {
      vi.advanceTimersByTime(DOC_SYNC_IDLE_MS);
    });

    expect(data().content.content).toBe('const a = 1;2');
  });

  it('连续输入只在停顿后回写一次', () => {
    const { view } = harness('x');

    for (let i = 0; i < 5; i += 1) {
      act(() => {
        view.dispatch({ changes: { from: view.state.doc.length, insert: String(i) } });
      });
      act(() => {
        vi.advanceTimersByTime(100);
      });
    }
    expect(data().content.content).toBe('x');

    act(() => {
      vi.advanceTimersByTime(DOC_SYNC_IDLE_MS);
    });
    expect(data().content.content).toBe('x01234');
  });

  it('卸载立即回写（不等防抖）', () => {
    const { hook, view } = harness('x');

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'y' } });
    });
    expect(data().content.content).toBe('x');

    act(() => {
      hook.unmount();
    });

    expect(data().content.content).toBe('xy');
  });

  it('外部写入推入视图，且不触发回写 / 脏翻转（无回环）', () => {
    const { hook, view } = harness('x');

    act(() => {
      useEditorStore.getState().updateTab(KEY, TAB_ID, {
        content: { content: 'external', is_binary: false, size: 8 },
        isDirty: false,
      });
    });
    act(() => {
      hook.rerender({ revision: 1, snapshot: 'external' });
    });
    act(() => {
      vi.advanceTimersByTime(DOC_SYNC_IDLE_MS);
    });

    expect(view.state.doc.toString()).toBe('external');
    expect(data().content.content).toBe('external');
    expect(data().isDirty).toBe(false);
  });

  it('带 EXTERNAL_DOC_CHANGE 注解的事务不触发脏翻转', () => {
    const { view } = harness('x');

    act(() => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: 'replaced' },
        annotations: EXTERNAL_DOC_CHANGE.of(true),
      });
    });

    expect(data().isDirty).toBe(false);
  });

  it('兄弟 hook 的卸载清理先置空 ref 时，仍然回写（真实 FileEditor 的顺序）', () => {
    seed('x');
    const view = new EditorView({ state: EditorState.create({ doc: 'x' }) });
    views.push(view);
    const viewRef: React.MutableRefObject<EditorView | null> = { current: view };
    const hook = renderHook(() => {
      // 与 `useEditorViewSnapshot` 同位：先声明，cleanup 先执行
      useClearRefOnUnmount(viewRef);
      return useEditorDocSync({
        tabKey: KEY,
        tabId: TAB_ID,
        editorViewRef: viewRef,
        viewEpoch: 1,
        contentRevision: 0,
        snapshot: 'x',
        isDirty: false,
      });
    });
    view.dispatch({ effects: StateEffect.appendConfig.of(hook.result.current.docSyncExt) });

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'y' } });
    });
    expect(data().content.content).toBe('x');

    act(() => {
      hook.unmount();
    });

    expect(data().content.content).toBe('xy');
  });

  it('视图卸载期间快照更新 ⇒ initialValue 跟上最新快照（重建视图不回落旧文本）', () => {
    const { hook, view, viewRef } = harness('x');

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'y' } });
    });
    act(() => {
      vi.advanceTimersByTime(DOC_SYNC_IDLE_MS);
    });
    expect(data().content.content).toBe('xy');

    // 模拟预览模式卸载 CodeMirror：视图销毁、ref 置空；store 快照继续推进
    act(() => {
      view.destroy();
      viewRef.current = null;
      hook.rerender({ revision: 0, snapshot: 'xy' });
    });

    expect(hook.result.current.initialValue).toBe('xy');
  });

  it('保存清脏后再次输入仍能翻脏（dirtyRef 必须跟随 store，而不是一次性闩锁）', () => {
    const { hook, view } = harness('x');

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'a' } });
      vi.advanceTimersByTime(DOC_SYNC_IDLE_MS);
    });
    expect(data().isDirty).toBe(true);

    // 模拟 Ctrl+S 成功：内容成为新基线、清脏（不递增 revision）
    act(() => {
      useEditorStore.getState().commitSavedContent(KEY, TAB_ID, 'xa');
    });
    act(() => {
      hook.rerender({ revision: 0, snapshot: 'xa', isDirty: false });
    });
    expect(data().isDirty).toBe(false);

    act(() => {
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'b' } });
    });

    expect(data().isDirty).toBe(true);
  });

  it('组字期间不序列化、不回写；结束后只回写一次最终文本', async () => {
    const { view } = harness('x');
    const textProto = Object.getPrototypeOf(view.state.doc) as { toString(): string };
    const serialize = vi.spyOn(textProto, 'toString');
    const sync = vi.spyOn(useEditorStore.getState(), 'syncEditorContent');
    sync.mockClear();
    const serializeBefore = serialize.mock.calls.length;

    act(() => {
      view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    });
    act(() => {
      view.dispatch({ changes: { from: 1, insert: '拼' }, userEvent: 'input.type.compose' });
    });
    act(() => {
      view.dispatch({ changes: { from: 2, insert: '音' }, userEvent: 'input.type.compose' });
    });
    // 选词停顿超过 300ms：组字未结束，不得触发回写定时器。
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(sync).not.toHaveBeenCalled();
    expect(data().content.content).toBe('x');
    expect(serialize.mock.calls.length - serializeBefore).toBe(0);

    await settleCompositionEnd(view);
    act(() => {
      vi.advanceTimersByTime(DOC_SYNC_IDLE_MS);
    });

    expect(sync).toHaveBeenCalledTimes(1);
    expect(data().content.content).toBe('x拼音');
    serialize.mockRestore();
  });

  it('组字中触发保存：等待最终提交后才回写，不落临时拼音', async () => {
    const { view } = harness('x');
    act(() => {
      view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    });
    act(() => {
      view.dispatch({ changes: { from: 1, insert: '拼' }, userEvent: 'input.type.compose' });
    });

    const flushing = flushEditorAsync(view);
    await act(async () => {
      await Promise.resolve();
    });
    expect(data().content.content).toBe('x');

    act(() => {
      view.dispatch({ changes: { from: 2, insert: '音' }, userEvent: 'input.type.compose' });
    });
    await settleCompositionEnd(view);
    await flushing;

    expect(data().content.content).toBe('x拼音');
  });

  it('组字中卸载不把临时拼音写进 store；非组字卸载仍立即回写', async () => {
    const { hook, view } = harness('x');
    act(() => {
      view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    });
    act(() => {
      view.dispatch({ changes: { from: 1, insert: '拼' }, userEvent: 'input.type.compose' });
    });
    act(() => {
      hook.unmount();
    });
    expect(data().content.content).toBe('x');
  });
});
