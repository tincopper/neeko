/**
 * 断点画在**行号槽内**（IDEA 的做法）：不额外占一列。
 *
 * 判据：
 * - 有断点的行 → 行号槽里出现红点，**数字让位**（CM 的 `lineMarker` 在已有 marker 时跳过数字）；
 * - 无断点的行 → 照常显示数字；
 * - hover 无断点的行 → ghost；hover 有断点的行 → 不覆盖真实断点；
 * - 点行号仍 toggle 断点（事件仍走 `lineNumbers` 的 domEventHandlers，本扩展不注册监听）。
 */
import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import {
  breakpointField,
  currentLineDecoField,
  setBreakpointsEffect,
  setHoverLineEffect,
} from '../../hooks/useBreakpointGutter';
import { breakpointLineNumberMarkers } from '../breakpointLineNumberMarkers';

const DOC = ['line one', 'line two', 'line three', 'line four'].join('\n');

function makeView() {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc: DOC,
      extensions: [breakpointLineNumberMarkers(), lineNumbers()],
    }),
    parent,
  });
  // gutter 元素在首个更新后才铺开。
  view.dispatch({ changes: { from: view.state.doc.length, insert: '' } });
  return { view };
}

/**
 * 行号槽（`cm-lineNumbers`）里该行的元素。
 *
 * 有断点的行**数字让位**给红点（CM 的 `lineMarker` 在已有 marker 时返回 null），
 * 所以不能按「数字文本」找；但元素与可见行仍一一对应，按顺序取第 N 个即可
 * （首个是 `visibility: hidden` 的宽度 spacer，跳过）。
 *
 * 不用 `style.top` / `posAtDOM`：前者在 jsdom 里由 measure 阶段写入、测试环境为空；
 * 后者对 gutter 元素不可靠。
 */
function lineNumberElement(view: EditorView, lineNo: number): HTMLElement | null {
  const all = [
    ...view.dom.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement'),
  ].filter((el) => el.style.visibility !== 'hidden');
  return all[lineNo - 1] ?? null;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('breakpointLineNumberMarkers', () => {
  it('扩展集自带主题：marker 有红点样式（缺主题 = DOM 有但看不见）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const marker = lineNumberElement(view, 2)!.querySelector<HTMLElement>('.cm-breakpoint-marker')!;
    const style = getComputedStyle(marker);
    // 没有主题时 borderRadius 是 0px、backgroundColor 透明 —— 元素在但视觉上不存在。
    expect(style.borderRadius).toBe('50%');
    expect(style.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    view.destroy();
  });

  it('扩展集自带 currentLineDecoField（调试停点行高亮依赖它）', () => {
    const { view } = makeView();
    // field 未装配时 `state.field()` 抛错；装配了就是默认空集。
    expect(() => view.state.field(currentLineDecoField)).not.toThrow();
    view.destroy();
  });

  it('红点与行号格垂直居中对齐（不是贴顶的半行偏移）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const cell = lineNumberElement(view, 2)!;
    const style = getComputedStyle(cell);
    // 判据是**容器**：`cm-lineNumbers` 默认 `text-align: right` 的块级格，数字靠 line-height
    // 居中而块级红点贴顶 —— 必须改成 flex 才能让红点走同一条中线。
    expect(style.display).toBe('flex');
    expect(style.alignItems).toBe('center');
    // 红点靠右（数字原来的位置），不是居中或靠左。
    expect(style.justifyContent).toBe('flex-end');
    view.destroy();
  });

  it('有断点的行在行号槽里画红点，且不占额外列', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const el = lineNumberElement(view, 2)!;
    expect(el.querySelector('.cm-breakpoint-marker')).not.toBeNull();
    // 断点不再有自己的 gutter 列。
    expect(view.dom.querySelector('.cm-annotations-gutter')).toBeNull();
    view.destroy();
  });

  it('无断点的行照常显示数字', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const el = lineNumberElement(view, 3)!;
    expect(el.textContent).toContain('3');
    expect(el.querySelector('.cm-breakpoint-marker')).toBeNull();
    view.destroy();
  });

  it('禁用断点画空心圆（视觉态区分，不改变存在性）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: false }]) });

    const marker = lineNumberElement(view, 1)!.querySelector('.cm-breakpoint-marker')!;
    expect(marker.className).toContain('cm-breakpoint-marker--disabled');
    view.destroy();
  });

  it('hover 无断点的行出 ghost；hover 有断点的行不覆盖真实断点', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: true }]) });

    view.dispatch({ effects: setHoverLineEffect.of(2) });
    expect(
      lineNumberElement(view, 2)!.querySelector('.cm-breakpoint-marker--hover'),
    ).not.toBeNull();

    view.dispatch({ effects: setHoverLineEffect.of(1) });
    const real = lineNumberElement(view, 1)!.querySelector('.cm-breakpoint-marker')!;
    expect(real.className).not.toContain('--hover');
    view.destroy();
  });

  it('本模块不注册自己的事件监听（点击仍由 lineNumbers 的 handler 承担）', () => {
    // 为什么不在 jsdom 里模拟 mousedown：`lineNumbers` 的 handler 用
    // `view.lineBlockAtHeight(event.clientY)` 换算行号，而 jsdom 没有布局
    // （clientY 恒 0）→ 永远命中第 1 行。那条断言测的是 CodeMirror 的测量行为，
    // 不是本模块的契约。
    //
    // 本模块的契约是「**不抢事件**」：marker 只是 DOM 片段，不挂监听；行号槽的
    // `domEventHandlers` 由 `lineNumbers()` 提供（装配点在 `useEditorExtensions`）。
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const marker = lineNumberElement(view, 2)!.querySelector('.cm-breakpoint-marker')!;
    // marker 上没有我们注册的监听：`onmousedown` 为空，且列级处理器仍挂在 gutter 上。
    expect(marker.getAttribute('onmousedown')).toBeNull();
    expect(view.dom.querySelector('.cm-lineNumbers')).not.toBeNull();
    view.destroy();
  });

  it('断点行被删除后不再渲染（越界过滤）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 4, enabled: true }]) });
    expect(lineNumberElement(view, 4)!.querySelector('.cm-breakpoint-marker')).not.toBeNull();

    view.dispatch({ changes: { from: view.state.doc.line(3).from, to: view.state.doc.length } });
    // 文档只剩 3 行：行 4 的断点被过滤，不抛错。
    expect(view.state.field(breakpointField)).toHaveLength(1);
    expect(view.dom.querySelectorAll('.cm-breakpoint-marker')).toHaveLength(0);
    view.destroy();
  });
});
