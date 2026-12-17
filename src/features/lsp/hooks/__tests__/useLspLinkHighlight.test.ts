import type { Extension } from '@codemirror/state';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetDefinitionCachesForTests } from '../lspCache';
import { useLspLinkHighlightExtension } from '../useLspLinkHighlight';

vi.mock('@/shared/utils/platform', () => ({ IS_MACOS: true }));

const api = vi.hoisted(() => ({ lspGoToDefinition: vi.fn() }));
vi.mock('@/features/lsp/api/lspApi', () => ({
  lspGoToDefinition: api.lspGoToDefinition,
}));

/**
 * T1 事件分级回归：指针移动是非状态事件，不得写入 CodeMirror 事务总线。
 *
 * 修复前：`mousemove`（无修饰键）无条件 `clearHighlight(view)` → 每移动一次一次
 * `view.dispatch`；每次 dispatch 又让 CM `HoverPlugin.update` 把未决 hover 重试排到
 * 20ms 后 → `textDocument/hover` 请求风暴（CPU 100%）。
 */
const DOC = 'const foo = 1;\nconst bar = foo;\n';
/** 第 2 行 `foo` 的起点（line2 从 offset 15 开始，foo 在行内偏移 12）。 */
const FOO_POS = 27;

const views: EditorView[] = [];

function renderExtension(): Extension {
  const { result } = renderHook(() =>
    useLspLinkHighlightExtension('/repo', 'ts', 'file:///repo/a.ts'),
  );
  return result.current;
}

function makeView(ext: Extension): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({ doc: DOC, extensions: ext }),
    parent,
  });
  views.push(view);
  return view;
}

function fireMouse(view: EditorView, type: 'mousemove' | 'mouseleave', mod = false): void {
  view.contentDOM.dispatchEvent(
    new MouseEvent(type, {
      bubbles: type === 'mousemove',
      clientX: 10,
      clientY: 10,
      metaKey: mod,
      ctrlKey: mod,
    }),
  );
}

/** 触发一次 Cmd+hover probe 并让高亮落地（返回时已存在 `.cm-lsp-link` 装饰）。 */
async function establishHighlight(view: EditorView): Promise<void> {
  vi.spyOn(view, 'posAtCoords').mockReturnValue(FOO_POS);
  api.lspGoToDefinition.mockResolvedValue({
    lspResult: {
      uri: 'file:///repo/b.ts',
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } },
    },
    fileContent: null,
  });
  fireMouse(view, 'mousemove', true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

describe('useLspLinkHighlightExtension — 事件分级（T1）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetDefinitionCachesForTests();
    api.lspGoToDefinition.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const view of views.splice(0)) view.destroy();
    document.body.innerHTML = '';
  });

  it('无修饰键的 mousemove（当前没有高亮）不产生任何 dispatch', () => {
    const view = makeView(renderExtension());
    const dispatch = vi.spyOn(view, 'dispatch');

    fireMouse(view, 'mousemove');
    fireMouse(view, 'mousemove');
    fireMouse(view, 'mousemove');

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('没有高亮时 mouseleave 不产生 dispatch', () => {
    const view = makeView(renderExtension());
    const dispatch = vi.spyOn(view, 'dispatch');

    fireMouse(view, 'mouseleave');

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('高亮存在时：普通 mousemove 只清一次，后续移动零 dispatch', async () => {
    const view = makeView(renderExtension());
    const dispatch = vi.spyOn(view, 'dispatch');

    await establishHighlight(view);
    expect(dispatch).toHaveBeenCalledTimes(1); // applyHighlight

    fireMouse(view, 'mousemove');
    expect(dispatch).toHaveBeenCalledTimes(2); // 首次清空

    fireMouse(view, 'mousemove');
    fireMouse(view, 'mousemove');
    expect(dispatch).toHaveBeenCalledTimes(2); // 已无高亮 → 不再 dispatch
  });

  it('高亮存在时：mouseleave 只清一次；之后再 leave 零 dispatch', async () => {
    const view = makeView(renderExtension());
    const dispatch = vi.spyOn(view, 'dispatch');

    await establishHighlight(view);
    expect(dispatch).toHaveBeenCalledTimes(1);

    fireMouse(view, 'mouseleave');
    expect(dispatch).toHaveBeenCalledTimes(2);

    fireMouse(view, 'mouseleave');
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
});
