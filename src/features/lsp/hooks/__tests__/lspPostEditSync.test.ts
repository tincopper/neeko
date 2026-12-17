import { LSPPlugin } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POST_EDIT_WINDOW_MS } from '@/shared/utils/postEditScheduler';

import { lspPostEditSync } from '../lspPostEditSync';

const views: EditorView[] = [];

function makeView(): EditorView {
  const view = new EditorView({
    state: EditorState.create({ doc: 'const a = 1;', extensions: [lspPostEditSync()] }),
  });
  document.body.appendChild(view.dom);
  views.push(view);
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('lspPostEditSync — 统一停顿窗口触发 didChange', () => {
  it('文档变更停顿时长后触发一次 client.sync()', () => {
    const sync = vi.fn();
    vi.spyOn(LSPPlugin, 'get').mockReturnValue({ client: { sync } } as unknown as LSPPlugin);
    const view = makeView();

    view.dispatch({ changes: { from: 0, insert: 'x' } });
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS - 1);
    expect(sync).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('连续输入合并为一次 sync（窗口重置）', () => {
    const sync = vi.fn();
    vi.spyOn(LSPPlugin, 'get').mockReturnValue({ client: { sync } } as unknown as LSPPlugin);
    const view = makeView();

    for (let i = 0; i < 4; i++) {
      view.dispatch({ changes: { from: 0, insert: 'x' } });
      vi.advanceTimersByTime(50);
    }
    expect(sync).not.toHaveBeenCalled();

    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('没有 LSPPlugin 的视图安全 no-op（不抛）', () => {
    vi.spyOn(LSPPlugin, 'get').mockReturnValue(null);
    const view = makeView();

    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(() => vi.advanceTimersByTime(POST_EDIT_WINDOW_MS)).not.toThrow();
  });
});
