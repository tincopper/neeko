import { EditorState, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setCommentTranslations } from '../commentTranslations';
import { COMMENT_TRANSLATION_MEASURE_KEY, commentTranslationView, toEntry } from '../commentView';
import { createBelowWidgetForTest, PendingWidget } from '../commentWidgets';

/**
 * 光标稳定性与 DOM 结构回归（jsdom，真实 EditorView + commentTranslationView）。
 *
 * jsdom 没有排版，`Range.getClientRects()` 恒为空 → `coordsAtPos` 对所有文本行都返回 null，
 * 光标/空行用例会「假绿」。这里只注入**测量几何** stub（按 `.cm-content` 直接子节点的顺序
 * 分配纵向 Y 带），DOM 树本身由 CodeMirror 真实构建，所以「劈行」「幽灵空行」断言 100% 真实。
 */

const LINE_HEIGHT = 20;
const WIDGET_CHROME = 12;
const CHAR_WIDTH = 7;

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const ZERO_RECT = makeRect(0, 0, 0, 0);

function directChildOfContent(el: Element | null): Element | null {
  let cur = el;
  while (cur && cur.parentElement) {
    if (cur.parentElement.classList.contains('cm-content')) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function elementBandHeight(el: Element): number {
  if (el.classList.contains('cm-comment-translation--below')) {
    const lines = el.querySelectorAll('.cm-comment-translation__line').length;
    return Math.max(1, lines) * LINE_HEIGHT + WIDGET_CHROME;
  }
  return LINE_HEIGHT;
}

function layoutBand(direct: Element): { top: number; height: number } {
  const content = direct.parentElement;
  if (!content) return { top: 0, height: 0 };
  let top = 0;
  for (const child of Array.from(content.children)) {
    const height = elementBandHeight(child);
    if (child === direct) return { top, height };
    top += height;
  }
  return { top, height: 0 };
}

function rangeRectOf(range: Range): DOMRect {
  const node = range.startContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : (node as Node).parentElement;
  if (!el) return ZERO_RECT;
  const direct = directChildOfContent(el);
  if (!direct) return ZERO_RECT;
  const { top, height } = layoutBand(direct);
  let start = 0;
  let end = 0;
  if (node.nodeType === Node.TEXT_NODE) {
    start = range.startOffset;
    end = range.endOffset;
  }
  const left = start * CHAR_WIDTH;
  const width = Math.max(0, end - start) * CHAR_WIDTH;
  return makeRect(left, top, width, height);
}

let restoreLayout: (() => void) | null = null;

beforeEach(() => {
  const originalElementRect = Element.prototype.getBoundingClientRect;
  const originalElementRects = Element.prototype.getClientRects;
  const originalRangeRects = Range.prototype.getClientRects;
  const originalRangeRect = Range.prototype.getBoundingClientRect;

  Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
    const direct = directChildOfContent(this);
    if (!direct) return makeRect(0, 0, 0, 0);
    const { top, height } = layoutBand(direct);
    return makeRect(0, top, 100, height);
  };
  Element.prototype.getClientRects = function getClientRects(this: Element) {
    return [this.getBoundingClientRect()] as unknown as DOMRectList;
  };
  Range.prototype.getClientRects = function getClientRects(this: Range) {
    return [rangeRectOf(this)] as unknown as DOMRectList;
  };
  Range.prototype.getBoundingClientRect = function getBoundingClientRect(this: Range) {
    return rangeRectOf(this);
  };

  restoreLayout = () => {
    Element.prototype.getBoundingClientRect = originalElementRect;
    Element.prototype.getClientRects = originalElementRects;
    Range.prototype.getClientRects = originalRangeRects;
    Range.prototype.getBoundingClientRect = originalRangeRect;
  };
});

afterEach(() => {
  restoreLayout?.();
  restoreLayout = null;
});

function mountView(doc: string | Text): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({ doc, extensions: [commentTranslationView()] }),
    parent,
  });
}

function destroyView(view: EditorView): void {
  const parent = view.dom.parentElement;
  view.destroy();
  parent?.remove();
}

type ChildNodeSummary = { kind: 'line' | 'widget'; text: string };

function summarizeChildren(view: EditorView): ChildNodeSummary[] {
  return Array.from(view.contentDOM.children).map((child) => {
    if (child.classList.contains('cm-comment-translation--below')) {
      return { kind: 'widget' as const, text: child.textContent ?? '' };
    }
    if (child.classList.contains('cm-line')) {
      return { kind: 'line' as const, text: child.textContent ?? '' };
    }
    return { kind: 'line' as const, text: `UNEXPECTED:${child.className}` };
  });
}

interface DocCase {
  name: string;
  doc: string | Text;
}

const DOC_CASES: DocCase[] = [
  { name: 'LF', doc: '// hello world\nconst a = 1;\n' },
  // 真实 CRLF 输入：CM 以 DefaultSplit 归一化为 LF 行（行文本不含 \r），锚点仍落在真实行尾。
  { name: 'CRLF', doc: '// hello world\r\nconst a = 1;\r\n' },
  { name: 'EOF 无末尾换行', doc: '// hello world' },
];

describe('commentCursorStability / 块级译文挂点与光标坐标', () => {
  it.each(DOC_CASES)(
    '$name：below 译文不劈行、无幽灵空行，光标坐标位于译文块上方/下方',
    ({ doc }) => {
      const view = mountView(doc);
      try {
        const line1 = view.state.doc.line(1);
        const hasSecondLine = view.state.doc.lines >= 2;
        const line2 = hasSecondLine ? view.state.doc.line(2) : null;
        const entryTo = line1.to;

        // pending 占位
        view.dispatch({
          effects: setCommentTranslations.of({
            mode: 'below',
            entries: [{ from: 0, to: entryTo, text: '', groupKey: 1, pending: true }],
          }),
        });
        const afterPending = summarizeChildren(view);
        const expectedPending: ChildNodeSummary[] = [
          { kind: 'line', text: line1.text },
          { kind: 'widget', text: '' },
          ...(line2 ? [{ kind: 'line' as const, text: line2.text }] : []),
          ...(hasSecondLine && view.state.doc.lines >= 3
            ? [{ kind: 'line' as const, text: '' }]
            : []),
        ];
        expect(afterPending).toEqual(expectedPending);
        expect(view.contentDOM.querySelector('.cm-comment-translation--pending')).not.toBeNull();

        // settled 多行译文
        view.dispatch({
          effects: setCommentTranslations.of({
            mode: 'below',
            entries: [toEntry(0, entryTo, '译文第一行\n译文第二行', undefined, 1)],
          }),
        });

        const afterSettled = summarizeChildren(view);
        const expectedSettled: ChildNodeSummary[] = [
          { kind: 'line', text: line1.text },
          { kind: 'widget', text: '译文第一行译文第二行' },
          ...(line2 ? [{ kind: 'line' as const, text: line2.text }] : []),
          ...(hasSecondLine && view.state.doc.lines >= 3
            ? [{ kind: 'line' as const, text: '' }]
            : []),
        ];
        expect(afterSettled).toEqual(expectedSettled);

        const widget = view.contentDOM.querySelector<HTMLElement>('.cm-comment-translation--below');
        expect(widget).not.toBeNull();
        expect(widget!.querySelector('.cm-comment-translation__body')).not.toBeNull();

        view.requestMeasure();
        const widgetRect = widget!.getBoundingClientRect();
        const beforeSide = view.coordsAtPos(entryTo, -1);
        const afterSide = view.coordsAtPos(entryTo, 1);

        expect(beforeSide).not.toBeNull();
        expect(afterSide).not.toBeNull();
        for (const coords of [beforeSide!, afterSide!]) {
          const centerY = (coords.top + coords.bottom) / 2;
          expect(centerY).toBeLessThan(widgetRect.top);
          expect(coords.bottom).toBeLessThanOrEqual(widgetRect.top + 0.5);
        }

        if (line2) {
          const downCoords = view.coordsAtPos(line2.from + 3, 1);
          expect(downCoords).not.toBeNull();
          expect(downCoords!.top).toBeGreaterThanOrEqual(widgetRect.bottom - 0.5);
        }
      } finally {
        destroyView(view);
      }
    },
  );

  it('should snap a mid-line entry.to to the line end instead of splitting the source line', () => {
    const view = mountView('// hello world\nconst a = 1;\n');
    try {
      const line1 = view.state.doc.line(1);
      const midLine = line1.from + 4;
      view.dispatch({
        effects: setCommentTranslations.of({
          mode: 'below',
          entries: [toEntry(0, midLine, '译文')],
        }),
      });

      const childSummary = summarizeChildren(view);
      expect(childSummary).toEqual([
        { kind: 'line', text: '// hello world' },
        { kind: 'widget', text: '译文' },
        { kind: 'line', text: 'const a = 1;' },
        { kind: 'line', text: '' },
      ]);

      view.requestMeasure();
      const widget = view.contentDOM.querySelector<HTMLElement>('.cm-comment-translation--below')!;
      const widgetRect = widget.getBoundingClientRect();
      expect(view.coordsAtPos(line1.to, -1)).not.toBeNull();
      expect(view.coordsAtPos(line1.to, 1)).not.toBeNull();
      expect(
        (view.coordsAtPos(line1.to, 1)!.top + view.coordsAtPos(line1.to, 1)!.bottom) / 2,
      ).toBeLessThan(widgetRect.top);
    } finally {
      destroyView(view);
    }
  });

  it('should keep selection and document bytes unchanged across pending → settled pushes', () => {
    const doc = '// hello world\nconst a = 1;\n';
    const view = mountView(doc);
    try {
      view.dispatch({ selection: { anchor: 5 } });
      const headBefore = view.state.selection.main.head;
      const docBefore = view.state.doc.toString();

      view.dispatch({
        effects: setCommentTranslations.of({
          mode: 'below',
          entries: [{ from: 0, to: 14, text: '', groupKey: 1, pending: true }],
        }),
      });
      expect(view.state.selection.main.head).toBe(headBefore);
      expect(view.state.doc.toString()).toBe(docBefore);

      view.dispatch({
        effects: setCommentTranslations.of({
          mode: 'below',
          entries: [toEntry(0, 14, '第一行\n第二行\n第三行', undefined, 1)],
        }),
      });
      expect(view.state.selection.main.head).toBe(headBefore);
      expect(view.state.doc.toString()).toBe(docBefore);
    } finally {
      destroyView(view);
    }
  });

  it('should call view.requestMeasure when translations are pushed', () => {
    const view = mountView('// hello world\nconst a = 1;\n');
    try {
      const measureSpy = vi.spyOn(view, 'requestMeasure');
      view.dispatch({
        effects: setCommentTranslations.of({
          mode: 'below',
          entries: [toEntry(0, 14, '你好')],
        }),
      });
      // 用专属 measure key 钉住「插件主动请求测量」这一事实，不依赖 CM 内部调用次数。
      const requested = measureSpy.mock.calls.some(
        ([req]) => (req as { key?: string } | undefined)?.key === COMMENT_TRANSLATION_MEASURE_KEY,
      );
      expect(requested).toBe(true);
    } finally {
      destroyView(view);
    }
  });
});

describe('commentWidgets / 高度模型与 inline 单行化', () => {
  it('should grow BelowWidget estimatedHeight with line count and report lineBreaks', () => {
    const single = createBelowWidgetForTest('一行');
    const three = createBelowWidgetForTest('第一行\n第二行\n第三行');

    expect(single.lineBreaks).toBe(0);
    expect(three.lineBreaks).toBe(2);
    expect(single.estimatedHeight).toBeGreaterThan(0);
    expect(three.estimatedHeight).toBeGreaterThan(single.estimatedHeight);
    expect(three.estimatedHeight).toBe(3 * 18 + 12);
  });

  it('should give PendingWidget a positive estimated height for below variant', () => {
    const pending = new PendingWidget('below');
    expect(pending.estimatedHeight).toBeGreaterThan(0);
    expect(pending.lineBreaks).toBe(0);
  });

  it('should flatten newlines/whitespace in inline widget display text and keep full text in title', () => {
    const view = mountView('// hello world');
    try {
      const fullText = '第一行\n  第二行\t第三行';
      view.dispatch({
        effects: setCommentTranslations.of({
          mode: 'inline',
          entries: [toEntry(0, 14, fullText)],
        }),
      });
      const inline = view.dom.querySelector<HTMLElement>('.cm-comment-translation--inline');
      expect(inline).not.toBeNull();
      expect(inline!.textContent).toBe('→ 第一行 第二行 第三行');
      expect(inline!.textContent).not.toContain('\n');
      expect(inline!.getAttribute('title')).toBe(fullText);
    } finally {
      destroyView(view);
    }
  });

  it('should keep pending below skeleton lines inside the inner body container', () => {
    const view = mountView('// hello world\nconst a = 1;\n');
    try {
      view.dispatch({
        effects: setCommentTranslations.of({
          mode: 'below',
          entries: [{ from: 0, to: 14, text: '', groupKey: 1, pending: true }],
        }),
      });
      const pending = view.dom.querySelector<HTMLElement>('.cm-comment-translation--pending')!;
      expect(pending.classList.contains('cm-comment-translation--below')).toBe(true);
      const body = pending.querySelector<HTMLElement>('.cm-comment-translation__body');
      expect(body).not.toBeNull();
      expect(body!.parentElement).toBe(pending);
      expect(body!.querySelectorAll('.cm-comment-translation__skeleton-line')).toHaveLength(2);
    } finally {
      destroyView(view);
    }
  });
});
