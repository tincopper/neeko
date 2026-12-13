import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  editorCompositionGate,
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  onEditorCompositionSettled,
  waitForEditorComposition,
} from '../editorComposition';

const views: EditorView[] = [];

function makeView(): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc: '', extensions: [editorCompositionGate] }),
  });
  document.body.appendChild(view.dom);
  views.push(view);
  return view;
}

function compositionEvent(type: 'compositionstart' | 'compositionend'): CompositionEvent {
  return new CompositionEvent(type, { bubbles: true, data: '' });
}

/** 推进 gate 的 microtask → RAF 检查链。 */
async function settleFrame(): Promise<void> {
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

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.useRealTimers();
});

describe('editorCompositionGate', () => {
  it('组字事务期间与 compositionend 之后都不提前 settle', async () => {
    const view = makeView();
    view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    expect(isEditorCompositionActive(view)).toBe(true);

    const settled = vi.fn();
    const waiting = waitForEditorComposition(view).then(settled);
    view.dispatch({ changes: { from: 0, insert: '拼' }, userEvent: 'input.type.compose' });
    view.dispatch({ changes: { from: 1, insert: '音' }, userEvent: 'input.type.compose' });

    view.contentDOM.dispatchEvent(compositionEvent('compositionend'));
    await Promise.resolve();
    // 只有 microtask 还不够：内建 observer 的 DOM flush 与收尾事务还没被跨过。
    expect(settled).not.toHaveBeenCalled();

    await settleFrame();
    await waiting;
    expect(settled).toHaveBeenCalledTimes(1);
    expect(isEditorCompositionActive(view)).toBe(false);
    expect(view.state.doc.toString()).toBe('拼音');
  });

  it('compositionend 之后到达的收尾事务仍被等待（tail 语义）', async () => {
    const view = makeView();
    view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    view.dispatch({ changes: { from: 0, insert: '拼' }, userEvent: 'input.type.compose' });
    view.contentDOM.dispatchEvent(compositionEvent('compositionend'));

    const waiting = waitForEditorComposition(view);
    // 收尾事务（内建 observer 的 DOM flush 结果）晚一拍应用。
    view.dispatch({ changes: { from: 1, insert: '音' }, userEvent: 'input.type.compose' });

    await settleFrame();
    await expect(waiting).resolves.toBe('settled');
    expect(view.state.doc.toString()).toBe('拼音');
  });

  it('每个已登记订阅者只在一次 settle 收到一次通知', async () => {
    const view = makeView();
    const callback = vi.fn();
    const unsubscribe = onEditorCompositionSettled(view, callback);

    view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type.compose' });
    view.contentDOM.dispatchEvent(compositionEvent('compositionend'));
    await settleFrame();

    expect(callback).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('两个视图互不影响，销毁视图兑现 destroyed', async () => {
    const first = makeView();
    const second = makeView();
    first.contentDOM.dispatchEvent(compositionEvent('compositionstart'));

    const firstWait = waitForEditorComposition(first);
    await expect(waitForEditorComposition(second)).resolves.toBe('settled');
    expect(isEditorCompositionActive(second)).toBe(false);

    first.destroy();
    await expect(firstWait).resolves.toBe('destroyed');
  });

  it('非 compose 事务不被识别为组字更新', () => {
    const seen: boolean[] = [];
    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [
          editorCompositionGate,
          EditorView.updateListener.of((update) => {
            seen.push(isEditorCompositionUpdate(update));
          }),
        ],
      }),
    });
    document.body.appendChild(view.dom);
    views.push(view);

    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type' });
    view.dispatch({ changes: { from: 1, insert: 'y' }, userEvent: 'input.type.compose' });

    expect(seen).toEqual([false, true]);
  });

  it('漏发 compositionend 时等待者由兜底轮询兑现（不永久挂起）', async () => {
    const view = makeView();
    view.contentDOM.dispatchEvent(compositionEvent('compositionstart'));
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type.compose' });

    const waiting = waitForEditorComposition(view);
    // 模拟 WebView 漏发 compositionend：直接复位 CodeMirror 的组合计数。
    const internals = view as unknown as {
      inputState: { composing: number; compositionFirstChange: boolean | null };
    };
    internals.inputState.composing = -1;
    internals.inputState.compositionFirstChange = null;

    act(() => {
      vi.advanceTimersByTime(300);
    });
    await expect(waiting).resolves.toBe('settled');
    expect(isEditorCompositionActive(view)).toBe(false);
  });
});
