// @vitest-environment node
/**
 * 多光标（C3）：开启多选区、Alt+点击加光标、Alt+拖动列选择，且不与 ⌘+点击跳定义冲突。
 */
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';

import { multiCursorExtension } from '@/features/editor/multiCursor';
import {
  makeMouseClickGuardStyle,
  mouseClickGuard,
} from '@/shared/utils/codemirrorMouseClickGuard';

function stateWith() {
  return EditorState.create({ doc: 'abc', extensions: [multiCursorExtension()] });
}

describe('multiCursorExtension（C3）', () => {
  it('开启 allowMultipleSelections', () => {
    expect(stateWith().facet(EditorState.allowMultipleSelections)).toBe(true);
  });

  it('clickAddsSelectionRange 只认 Alt（⌘ 留给跳定义）', () => {
    const state = stateWith();
    // facet 的 combine 返回 handler 数组（CM 语义：任一 handler 返回 true 即接管）。
    const handlers = state.facet(EditorView.clickAddsSelectionRange);
    const accepts = (event: MouseEvent) => handlers.some((fn) => fn(event));

    const altClick = { altKey: true, metaKey: false } as MouseEvent;
    const modClick = { altKey: false, metaKey: true } as MouseEvent;
    const plainClick = { altKey: false, metaKey: false } as MouseEvent;

    expect(accepts(altClick)).toBe(true);
    expect(accepts(modClick)).toBe(false);
    expect(accepts(plainClick)).toBe(false);
  });

  it('与 mouseClickGuard 共存：矩形选择先注册、普通点击仍落到 guard', () => {
    // 装配层级护栏（真实顺序见 useEditorExtensions）：同一 `mouseSelectionStyle` facet
    // 由 CM 按注册顺序取第一个非 null。矩形选择必须先注册且对普通点击返回 null，
    // 否则 guard 的 WebKit scrollTop 修复会被整条吞掉。
    const state = EditorState.create({
      doc: 'abc',
      extensions: [multiCursorExtension(), mouseClickGuard()],
    });
    const handlers = state.facet(EditorView.mouseSelectionStyle);

    expect(handlers).toHaveLength(2);
    expect(handlers[0]).not.toBe(makeMouseClickGuardStyle);
    expect(handlers[1]).toBe(makeMouseClickGuardStyle);

    // 普通点击（非 Alt）不归矩形选择，返回 null 让后续 guard 接管。
    const plainClick = { altKey: false, button: 0 } as MouseEvent;
    expect(handlers[0]({} as EditorView, plainClick)).toBeNull();
  });

  it('多选区在装配后可用（矩形拖动的真实事件由 CM 处理）', () => {
    // rectangularSelection 不暴露 facet；本用例只证明「装配后多选区可用」。
    // 「矩形选择排在 guard 之前」由上面的 facet 顺序用例覆盖。
    const state = stateWith();
    const multi = state.update({
      selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)]),
    });
    expect(multi.state.selection.ranges.length).toBe(2);
  });
});
