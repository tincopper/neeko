/**
 * 断点与「不可落断点」的行号槽渲染。
 *
 * 判据（都是用户在设备上反馈过的问题，逐条钉住）：
 * - 有断点的行 → 红点**顶替数字**（IDEA 的形态，用户明确要求）；
 * - 整行是注释 → 数字变淡 + `cm-bp-blocked`，**不夺走数字**（仍要看清行号）；
 * - hover **不产生任何装饰**（曾经的 ghost 会删掉数字节点 → `mouseout` → 抖动，
 *   导致「有时不能一下子打上断点」）；
 * - 装饰只落在行号格，不泄漏到其它 gutter 列（`gutterLineClass` 曾泄漏，同一行两个圆）。
 */
import { javascript } from '@codemirror/lang-javascript';
import { EditorState } from '@codemirror/state';
import { EditorView, gutter, lineNumbers } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  breakpointField,
  currentLineDecoField,
  setBreakpointsEffect,
  setHoverLineEffect,
  toggleBreakpointAt,
} from '../../hooks/useBreakpointGutter';
import { documentFileName } from '../../language/documentFile';
import { breakpointLineNumberMarkers } from '../breakpointLineNumberMarkers';

const DOC = [
  'const one = 1;', // 1 代码
  '// note', // 2 注释
  'const two = 2;', // 3 代码
  '/* block', // 4 注释
  ' * middle', // 5 注释
  ' */', // 6 注释
].join('\n');

function makeView(fileName = 'a.ts') {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc: DOC,
      extensions: [
        javascript(),
        documentFileName.of(fileName),
        breakpointLineNumberMarkers(),
        // 行号**右侧**的独立列（生产里是层级 lane）：断点装饰不得出现在这里。
        gutter({ class: 'cm-other-gutter', renderEmptyElements: true }),
        lineNumbers(),
      ],
    }),
    parent,
  });
  // gutter 元素在首个更新后才铺开。
  view.dispatch({ changes: { from: view.state.doc.length, insert: '' } });
  return { view };
}

/** 行号槽（`cm-lineNumbers`）里该行的元素（首个是 `visibility: hidden` 的宽度 spacer）。 */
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
  it('扩展集自带主题：红点与注释行提示都有样式（缺主题 = 有 DOM 但看不见）', () => {
    const { view } = makeView();
    const css = [...document.head.querySelectorAll('style')]
      .map((el) => el.textContent ?? '')
      .join('\n');
    expect(css).toContain('.cm-breakpoint-marker');
    expect(css).toContain('.cm-bp-blocked');
    view.destroy();
  });

  it('扩展集自带 currentLineDecoField（调试停点行高亮依赖它）', () => {
    const { view } = makeView();
    expect(() => view.state.field(currentLineDecoField)).not.toThrow();
    view.destroy();
  });

  it('有断点的行：红点**顶替**数字', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 3, enabled: true }]) });

    const el = lineNumberElement(view, 3)!;
    expect(el.querySelector('.cm-breakpoint-marker')).not.toBeNull();
    // 顶替：数字不再渲染（CM 的 `lineMarker()` 见 `toDOM` 就返回 null）。
    expect(el.textContent).toBe('');
    view.destroy();
  });

  it('无断点的代码行照常显示数字', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 3, enabled: true }]) });

    const el = lineNumberElement(view, 1)!;
    expect(el.textContent).toBe('1');
    expect(el.querySelector('.cm-breakpoint-marker')).toBeNull();
    expect(el.classList.contains('cm-bp-blocked')).toBe(false);
    view.destroy();
  });

  it('红点与行号格垂直居中对齐（不是贴顶的半行偏移）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 3, enabled: true }]) });

    const style = getComputedStyle(lineNumberElement(view, 3)!);
    // `cm-lineNumbers` 默认 `text-align: right` 的块级格：数字靠 line-height 居中，
    // 块级红点会贴顶。flex 让两者走同一条中线。
    expect(style.display).toBe('flex');
    expect(style.alignItems).toBe('center');
    expect(style.justifyContent).toBe('flex-end');
    view.destroy();
  });

  it('禁用断点画空心圆（视觉态区分，不改变存在性）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 1, enabled: false }]) });

    const marker = lineNumberElement(view, 1)!.querySelector('.cm-breakpoint-marker')!;
    expect(marker.className).toContain('cm-breakpoint-marker--disabled');
    view.destroy();
  });

  it('整行是注释的行：标 cm-bp-blocked，且数字仍在', () => {
    const { view } = makeView();
    // 让语法树推进（注释行的判据依赖它）。
    view.dispatch({ changes: { from: view.state.doc.length, insert: '' } });

    // 一次断言整组：既钉「标了」也钉「数字没被夺走」。
    expect(
      [2, 4, 5, 6].map((lineNo) => {
        const el = lineNumberElement(view, lineNo)!;
        return [lineNo, el.classList.contains('cm-bp-blocked'), el.textContent];
      }),
    ).toEqual([
      [2, true, '2'],
      [4, true, '4'],
      [5, true, '5'],
      [6, true, '6'],
    ]);
    view.destroy();
  });

  it('行号只有一个颜色：注释行不压暗、不改色', () => {
    // 用户反馈：注释行被压暗后，行号出现了「两种颜色」。
    // 可点击性只用**光标**区分（pointer / default），不碰颜色。
    const { view } = makeView();
    view.dispatch({ changes: { from: view.state.doc.length, insert: '' } });

    const code = getComputedStyle(lineNumberElement(view, 1)!);
    const comment = getComputedStyle(lineNumberElement(view, 2)!);
    expect(comment.color).toBe(code.color);
    expect(comment.opacity).toBe(code.opacity);
    // 光标仍要区分（否则注释行看不出「点了没用」）。
    expect(comment.cursor).toBe('default');
    expect(code.cursor).toBe('pointer');
    view.destroy();
  });

  it('注释行上的历史断点仍渲染红点（否则用户删不掉它）', () => {
    // 断点先打在代码行、后来那行被注释掉：断点必须继续可见、可点掉。
    // 两个字段互不查询，所以这里钉的是「红点不因注释提示而消失」。
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const el = lineNumberElement(view, 2)!;
    expect(el.querySelector('.cm-breakpoint-marker')).not.toBeNull();
    // 有断点 ⇒ 数字让位（顶替契约不变）。
    expect(el.textContent).toBe('');
    view.destroy();
  });

  it('编辑时注释行提示跟随位置（doc 变更只 map，不等重算）', () => {
    // 注释行是「文档分析」结果，成本高 → 编辑期间只跟随位置，内容等防抖刷新。
    // 这里钉的是「跟随位置」这一半：在顶部插入一行后，提示必须落在新的行号上。
    const { view } = makeView();
    expect(lineNumberElement(view, 2)!.classList.contains('cm-bp-blocked')).toBe(true);

    view.dispatch({ changes: { from: 0, insert: 'const zero = 0;\n' } });

    // 原来的第 2 行（注释）现在是第 3 行。
    expect(lineNumberElement(view, 3)!.classList.contains('cm-bp-blocked')).toBe(true);
    expect(lineNumberElement(view, 2)!.classList.contains('cm-bp-blocked')).toBe(false);
    view.destroy();
  });

  it('注释行上的断点仍可点（cm-bp-line 压过 cm-bp-blocked 的光标）', () => {
    // 两个字段互不查询 ⇒「有断点」必须能压过「不可落断点」，否则历史断点删不掉。
    // 优先级写在 CSS 里（后写者胜），这条断言钉住那个顺序。
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const el = lineNumberElement(view, 2)!;
    expect(el.classList.contains('cm-bp-blocked')).toBe(true);
    expect(el.classList.contains('cm-bp-line')).toBe(true);
    expect(getComputedStyle(el).cursor).toBe('pointer');
    view.destroy();
  });

  it('hover 不产生任何装饰（曾经的 ghost 是抖动之源）', () => {
    const { view } = makeView();
    const before = view.state.field(breakpointField);

    view.dispatch({ effects: setHoverLineEffect.of(1) });

    const el = lineNumberElement(view, 1)!;
    expect(el.textContent).toBe('1');
    expect(el.querySelector('.cm-breakpoint-marker')).toBeNull();
    expect(el.classList.contains('cm-bp-blocked')).toBe(false);
    // hover 连断点集合都不该碰。
    expect(view.state.field(breakpointField)).toBe(before);
    view.destroy();
  });

  it('装饰只落在行号格，不泄漏到其它 gutter 列', () => {
    // 回归：`gutterLineClass` 按契约会把 elementClass 加到该行的**所有** gutter 上，
    // 于是行号右侧的层级列也长出一个圆点（2026-12-05 用户截图：同一行两个圆）。
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 3, enabled: true }]) });
    view.dispatch({ changes: { from: view.state.doc.length, insert: '' } });

    const polluted = [...view.dom.querySelectorAll('.cm-other-gutter .cm-gutterElement')].filter(
      (el) => el.querySelector('.cm-breakpoint-marker') || el.classList.contains('cm-bp-blocked'),
    );
    expect(polluted).toHaveLength(0);
    // 行号格自己仍要标出来（否则这条断言会因为「什么都没画」而假绿）。
    expect(lineNumberElement(view, 3)!.querySelector('.cm-breakpoint-marker')).not.toBeNull();
    view.destroy();
  });

  it('断点行被删除后不再渲染（越界过滤）', () => {
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 6, enabled: true }]) });
    expect(lineNumberElement(view, 6)!.querySelector('.cm-breakpoint-marker')).not.toBeNull();

    view.dispatch({ changes: { from: view.state.doc.line(5).from, to: view.state.doc.length } });
    // 文档只剩 5 行：行 6 的断点被过滤，不抛错。
    expect(view.state.field(breakpointField)).toHaveLength(1);
    expect(view.dom.querySelectorAll('.cm-breakpoint-marker')).toHaveLength(0);
    view.destroy();
  });

  it('本模块不注册自己的事件监听（点击仍由 lineNumbers 的 handler 承担）', () => {
    // 为什么不在 jsdom 里模拟 mousedown：`lineNumbers` 的 handler 用
    // `view.lineBlockAtHeight(event.clientY)` 换算行号，而 jsdom 没有布局
    // （clientY 恒 0）→ 永远命中第 1 行。那条断言测的是 CodeMirror 的测量行为，
    // 不是本模块的契约。
    const { view } = makeView();
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 3, enabled: true }]) });

    const cell = lineNumberElement(view, 3)!;
    expect(cell.getAttribute('onmousedown')).toBeNull();
    expect(view.dom.querySelector('.cm-lineNumbers')).not.toBeNull();
    view.destroy();
  });
});

describe('toggleBreakpointAt 的位置判据', () => {
  /** 直接调 toggle（jsdom 没有布局，不能靠真实 mousedown 换算行号）。 */
  function toggle(view: EditorView, lineNo: number) {
    const onToggle = vi.fn();
    const handled = toggleBreakpointAt(view, view.state.doc.line(lineNo).from, onToggle);
    return { handled, onToggle };
  }

  it('代码行可以打断点', () => {
    const { view } = makeView();
    const { handled, onToggle } = toggle(view, 1);
    expect(handled).toBe(true);
    expect(onToggle).toHaveBeenCalledWith(1);
    view.destroy();
  });

  it('注释行打不上（不产生断点、不通知 store）', () => {
    const { view } = makeView();
    const outcomes = [2, 4, 5, 6].map((lineNo) => {
      const { handled, onToggle } = toggle(view, lineNo);
      return [lineNo, handled, onToggle.mock.calls.length];
    });
    expect(outcomes).toEqual([
      [2, false, 0],
      [4, false, 0],
      [5, false, 0],
      [6, false, 0],
    ]);
    expect(view.state.field(breakpointField)).toHaveLength(0);
    view.destroy();
  });

  it('已有断点的注释行仍然可以点掉（否则无法删除）', () => {
    const { view } = makeView();
    // 模拟「断点先打在代码行，后来那行被改成注释」：直接下发一条注释行上的断点。
    view.dispatch({ effects: setBreakpointsEffect.of([{ line: 2, enabled: true }]) });

    const { handled, onToggle } = toggle(view, 2);
    expect(handled).toBe(true);
    expect(onToggle).toHaveBeenCalledWith(2);
    expect(view.state.field(breakpointField)).toHaveLength(0);
    view.destroy();
  });

  it('未装配断点字段时不动手（不 panic）', () => {
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const view = new EditorView({ state: EditorState.create({ doc: 'x' }), parent });
    expect(toggleBreakpointAt(view, 0, vi.fn())).toBe(false);
    view.destroy();
  });
});
