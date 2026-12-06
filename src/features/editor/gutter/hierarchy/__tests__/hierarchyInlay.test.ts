/**
 * 行内 inlay（IDEA 的 `1 implementation` 形态）的判据。
 *
 * 重点：只画接口侧（实现侧没有可靠的名字可写）、与 gutter 同源（同一份 overlay）、
 * 点击走同一个 activate 分流。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hierarchyInlay } from '../hierarchyInlay';
import type { HierarchyOverlayEntry } from '../hierarchyOverlay';
import { setHierarchyOverlayEffect } from '../hierarchyOverlay';

const DOC = 'type DataWriter interface {\n\tWriterData(data interface{}) error\n}\n';
const onActivate = vi.fn();

function entry(role: 'interface' | 'implementation', count: number): HierarchyOverlayEntry {
  return { role, count, targets: [] };
}

function mount(): EditorView {
  return new EditorView({
    state: EditorState.create({ doc: DOC, extensions: [hierarchyInlay({ onActivate })] }),
    parent: document.body,
  });
}

function inlays(view: EditorView): HTMLElement[] {
  return [...view.dom.querySelectorAll<HTMLElement>('.cm-hierarchy-inlay')];
}

afterEach(() => {
  onActivate.mockReset();
  document.body.innerHTML = '';
});

describe('hierarchyInlay', () => {
  it('接口侧：行尾出现 "1 implementation"（单数）', () => {
    const view = mount();
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry('interface', 1)]])) });

    const nodes = inlays(view);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].textContent).toBe('1 implementation');
    view.destroy();
  });

  it('复数形态与多行', () => {
    const view = mount();
    view.dispatch({
      effects: setHierarchyOverlayEffect.of(
        new Map([
          [1, entry('interface', 3)],
          [2, entry('interface', 2)],
        ]),
      ),
    });

    expect(inlays(view).map((n) => n.textContent)).toEqual([
      '3 implementations',
      '2 implementations',
    ]);
    view.destroy();
  });

  it('实现侧不画（没有可靠的名字可写，避免行尾编一个错的名字）', () => {
    const view = mount();
    view.dispatch({
      effects: setHierarchyOverlayEffect.of(new Map([[3, entry('implementation', 1)]])),
    });
    expect(inlays(view)).toHaveLength(0);
    view.destroy();
  });

  it('点击走同一个 activate（不移动光标）', () => {
    const view = mount();
    const data = entry('interface', 2);
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, data]])) });
    view.dispatch({ selection: { anchor: 0 } });

    inlays(view)[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(onActivate).toHaveBeenCalledWith(data);
    expect(view.state.selection.main.head).toBe(0);
    view.destroy();
  });

  it('overlay 清空后 inlay 消失（编辑 / 门控关闭同语义）', () => {
    const view = mount();
    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map([[1, entry('interface', 1)]])) });
    expect(inlays(view)).toHaveLength(1);

    view.dispatch({ effects: setHierarchyOverlayEffect.of(new Map()) });
    expect(inlays(view)).toHaveLength(0);
    view.destroy();
  });
});
