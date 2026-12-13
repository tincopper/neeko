/**
 * 防抖重建的契约：**只在停顿后算一次**，且不因 view 销毁而抛。
 *
 * 为什么不通过 `breakpointLineNumberMarkers` 测这条：那需要等 CodeMirror 的解析器
 * 落定，测试会依赖解析调度的时序（不稳定）。判据本身由
 * `language/__tests__/runnableLine.test.ts` 直测；这里只钉「什么时候算」。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { editorCompositionGate } from '@/features/editor/api/editorComposition';

import { DEFAULT_REFRESH_DEBOUNCE_MS, debouncedRefresh, syntaxTreeGrew } from '../debouncedRefresh';

function makeView(
  shouldSchedule: Parameters<typeof debouncedRefresh>[0],
  run: () => void,
  extra: unknown[] = [],
) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc: 'a\nb',
      extensions: [...(extra as never[]), debouncedRefresh(shouldSchedule, run)],
    }),
    parent,
  });
  return view;
}

/** 一次真实文档变更（触发 updateListener）。 */
function type(view: EditorView) {
  view.dispatch({ changes: { from: view.state.doc.length, insert: 'x' } });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('debouncedRefresh', () => {
  it('停顿后才算一次（未到点不执行）', () => {
    const run = vi.fn();
    const view = makeView((u) => u.docChanged, run);
    type(view);

    vi.advanceTimersByTime(DEFAULT_REFRESH_DEBOUNCE_MS - 1);
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('连续输入合并成一次（不按按键次数放大）', () => {
    const run = vi.fn();
    const view = makeView((u) => u.docChanged, run);

    for (let i = 0; i < 5; i++) {
      type(view);
      vi.advanceTimersByTime(50);
    }
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(DEFAULT_REFRESH_DEBOUNCE_MS);
    expect(run).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('shouldSchedule 为假时不排期（解析推进之外的噪声不触发重算）', () => {
    const run = vi.fn();
    const view = makeView(() => false, run);

    type(view);
    vi.advanceTimersByTime(DEFAULT_REFRESH_DEBOUNCE_MS * 3);
    expect(run).not.toHaveBeenCalled();
    view.destroy();
  });

  it('view 在到点前销毁不抛（定时器生命周期）', () => {
    const view = makeView(
      (u) => u.docChanged,
      () => {
        throw new Error('should be swallowed');
      },
    );
    type(view);
    view.destroy();

    expect(() => vi.advanceTimersByTime(DEFAULT_REFRESH_DEBOUNCE_MS)).not.toThrow();
  });
});

describe('syntaxTreeGrew', () => {
  it('没有语言扩展时恒为假（空树不推进，不会误触发重算）', () => {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const seen: boolean[] = [];
    const view = new EditorView({
      state: EditorState.create({
        doc: 'a\nb',
        extensions: [
          EditorView.updateListener.of((update) => {
            if (update.docChanged) seen.push(syntaxTreeGrew(update));
          }),
        ],
      }),
      parent,
    });

    view.dispatch({ changes: { from: 0, insert: 'x' } });

    expect(seen).toEqual([false]);
    view.destroy();
  });

  it('组字期间不重建；settle 后仍只跑一次', async () => {
    const run = vi.fn();
    const view = makeView((u) => u.docChanged, run, [editorCompositionGate]);
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    view.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.type.compose' });

    vi.advanceTimersByTime(DEFAULT_REFRESH_DEBOUNCE_MS * 3);
    expect(run).not.toHaveBeenCalled();

    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(32);
    await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_DEBOUNCE_MS);
    expect(run).toHaveBeenCalledTimes(1);
    view.destroy();
  });
});
