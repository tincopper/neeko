/**
 * 译文 widget 的 DOM 与高度模型层（纯渲染，无 CodeMirror field/plugin 装配）。
 *
 * 从 `commentView.ts` 抽出以保持单一职责：`commentView.ts` 只管 StateField / ViewPlugin
 * 装配与装饰集构造，本文件只管「widget 长什么样、高度如何估算」。
 */
import { Decoration, WidgetType } from '@codemirror/view';

import type { CommentDecoration } from './commentDecorations';
import { markChipRetryable, retryGroupKeyOf } from './commentRetryBridge';
import type { FailureKind } from './commentTypes';

interface WidgetFields {
  text: string;
  reason?: string;
  groupKey?: number;
  failureKind?: FailureKind;
  pending?: boolean;
}

/**
 * 译文文本必须可被浏览器原生拖选/复制：`ignoreEvent` 返回 `true` 时 CM 丢弃事件、
 * 交还浏览器默认行为；只有失败重试 chip 需要返回 `false` 让 CM 派发点击重试。
 */
function shouldIgnoreWidgetEvent(event: Event): boolean {
  return retryGroupKeyOf(event) === null;
}

function sameWidgetFields(a: WidgetFields, b: WidgetFields): boolean {
  return (
    a.text === b.text &&
    a.reason === b.reason &&
    a.groupKey === b.groupKey &&
    a.failureKind === b.failureKind &&
    (a.pending ?? false) === (b.pending ?? false)
  );
}

abstract class TranslationWidget extends WidgetType {
  protected constructor(protected readonly fields: WidgetFields) {
    super();
  }

  eq(other: WidgetType): boolean {
    return (
      other.constructor === this.constructor &&
      other instanceof TranslationWidget &&
      sameWidgetFields(this.fields, other.fields)
    );
  }
}

const BELOW_LINE_HEIGHT = 18;
const BELOW_CHROME = 12;

/**
 * 译文 DOM 类名 —— 与 `editor.css` 的契约（`stylesWiring.test.ts` 逐条钉住）。
 *
 * 此前散成 12 处字面量：改一个名称要全文件搜，漏改**不报错**，只表现为「样式零成本消失」
 * （2026-10 实测过：功能全链可用、300+ 测试全绿，但译文与原文视觉上无法区分）。
 */
const CLASS_ROOT = 'cm-comment-translation';
const CLASS_BELOW = `${CLASS_ROOT}--below`;
const CLASS_INLINE = `${CLASS_ROOT}--inline`;
const CLASS_PENDING = `${CLASS_ROOT}--pending`;
const CLASS_BODY = `${CLASS_ROOT}__body`;
const CLASS_LINE = `${CLASS_ROOT}__line`;
const CLASS_REASON = `${CLASS_ROOT}__reason`;
const CLASS_HOVER_ANCHOR = `${CLASS_ROOT}__hover-anchor`;
const CLASS_HOVER_ANCHOR_PENDING = `${CLASS_ROOT}__hover-anchor--pending`;
const CLASS_SKELETON_LINE = `${CLASS_ROOT}__skeleton-line`;

/** below 变体的两层容器类名（`BelowWidget` 与 below 态 `PendingWidget` 共用）。 */
const BELOW_CONTAINER_CLASS = `${CLASS_ROOT} ${CLASS_BELOW}`;

/**
 * below 变体的两层容器（DOM 结构唯一实现）。
 *
 * 外层只承载间距：CM 的 HeightMap 量的是**外层** box，非零 margin 不计入会让高度模型失真；
 * 视觉属性（竖线 / 淡底 / 内边距）一律落在内层 `__body`。
 */
function createBelowContainer(className: string): {
  wrapper: HTMLDivElement;
  body: HTMLDivElement;
} {
  const wrapper = document.createElement('div');
  wrapper.className = className;
  const body = document.createElement('div');
  body.className = CLASS_BODY;
  wrapper.appendChild(body);
  return { wrapper, body };
}

export class BelowWidget extends TranslationWidget {
  constructor(text: string, reason?: string, groupKey?: number, failureKind?: FailureKind) {
    super({ text, reason, groupKey, failureKind });
  }

  private lineCount(): number {
    return this.fields.reason ? 1 : Math.max(1, this.fields.text.split('\n').length);
  }

  get estimatedHeight(): number {
    return this.lineCount() * BELOW_LINE_HEIGHT + BELOW_CHROME;
  }

  get lineBreaks(): number {
    return this.lineCount() - 1;
  }

  toDOM(): HTMLElement {
    const { wrapper, body } = createBelowContainer(BELOW_CONTAINER_CLASS);

    if (this.fields.reason) {
      body.appendChild(
        buildFailureChip(this.fields.reason, this.fields.groupKey, this.fields.failureKind),
      );
      return wrapper;
    }

    for (const line of this.fields.text.split('\n')) {
      const row = document.createElement('div');
      row.className = CLASS_LINE;
      row.textContent = line;
      body.appendChild(row);
    }
    return wrapper;
  }

  ignoreEvent(event: Event): boolean {
    return shouldIgnoreWidgetEvent(event);
  }
}

/** inline 模式展示文本压平：连续换行/空白折叠为单个空格（避免 span 内未声明的 lineBreaks）。 */
export function flattenInlineText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export class InlineWidget extends TranslationWidget {
  constructor(text: string, reason?: string, groupKey?: number, failureKind?: FailureKind) {
    super({ text, reason, groupKey, failureKind });
  }

  get estimatedHeight(): number {
    return 0;
  }

  get lineBreaks(): number {
    return 0;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = `${CLASS_ROOT} ${CLASS_INLINE}`;
    if (this.fields.reason) {
      span.textContent = `⚠ ${this.fields.reason}`;
      if (this.fields.failureKind === 'transport') {
        span.title = `${this.fields.reason}（整批失败，重试请点编辑器头部的翻译按钮）`;
      } else {
        markChipRetryable(span, this.fields.groupKey);
      }
    } else {
      span.textContent = `→ ${flattenInlineText(this.fields.text)}`;
      // 完整译文保留在 title（悬停可见），展示文本只做单行预览。
      span.title = this.fields.text;
    }
    return span;
  }

  ignoreEvent(event: Event): boolean {
    // 失败 chip 必须返回 false（否则 CM 丢弃点击、重试静默失效）；
    // 正常译文返回 true，交还浏览器原生选择/复制。
    return shouldIgnoreWidgetEvent(event);
  }
}

export class PendingWidget extends WidgetType {
  constructor(
    private readonly variant: 'below' | 'inline',
    private readonly estimatedLines = variant === 'below' ? 2 : 1,
  ) {
    super();
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof PendingWidget &&
      other.variant === this.variant &&
      other.estimatedLines === this.estimatedLines
    );
  }

  get estimatedHeight(): number {
    return this.variant === 'below' ? this.estimatedLines * BELOW_LINE_HEIGHT + BELOW_CHROME : 0;
  }

  get lineBreaks(): number {
    return 0;
  }

  toDOM(): HTMLElement {
    if (this.variant === 'below') {
      const { wrapper, body } = createBelowContainer(`${BELOW_CONTAINER_CLASS} ${CLASS_PENDING}`);
      for (let i = 0; i < this.estimatedLines; i++) {
        const line = document.createElement('span');
        line.className = CLASS_SKELETON_LINE;
        body.appendChild(line);
      }
      return wrapper;
    }

    const el = document.createElement('span');
    el.className = `${CLASS_ROOT} ${CLASS_INLINE} ${CLASS_PENDING}`;
    const line = document.createElement('span');
    line.className = CLASS_SKELETON_LINE;
    el.appendChild(line);
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export class HoverAnchorWidget extends TranslationWidget {
  constructor(text: string, reason?: string, failureKind?: FailureKind, pending = false) {
    super({ text, reason, failureKind, pending });
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = this.fields.pending
      ? `${CLASS_HOVER_ANCHOR} ${CLASS_HOVER_ANCHOR_PENDING}`
      : CLASS_HOVER_ANCHOR;
    span.title = this.fields.pending
      ? '翻译中…'
      : this.fields.reason
        ? failureTitle(this.fields.reason, this.fields.failureKind)
        : this.fields.text;
    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function buildFailureChip(
  reason: string,
  groupKey: number | undefined,
  failureKind: FailureKind | undefined,
): HTMLElement {
  const chip = document.createElement('span');
  chip.className = CLASS_REASON;
  chip.textContent = `⚠ ${reason}`;

  if (failureKind === 'transport') {
    chip.title = `${reason}（整批失败，重试请点编辑器头部的翻译按钮）`;
    return chip;
  }

  chip.title = '点击只重试这一组';
  markChipRetryable(chip, groupKey);
  return chip;
}

export function failureTitle(reason: string, failureKind: FailureKind | undefined): string {
  return failureKind === 'transport' ? `翻译失败：${reason}` : `⚠ ${reason}`;
}

/**
 * 装饰规格 → CodeMirror Decoration（位置由调用方 `.range(...)` 指定）。
 *
 * 块 widget 必须 `side: 1`（WidgetAfter）：`side: 0` 会把 widget 插在行尾 `\n` 之前，
 * 生成幽灵空行并让 `coordsAtPos(line.to, ±1)` 返回 null。
 */
export function toDecoration(spec: CommentDecoration): Decoration {
  switch (spec.kind) {
    case 'block-widget':
      return Decoration.widget({
        widget: spec.pending
          ? new PendingWidget('below')
          : new BelowWidget(spec.text, spec.reason, spec.groupKey, spec.failureKind),
        block: true,
        side: 1,
      });
    case 'inline-widget':
      return Decoration.widget({
        widget: spec.pending
          ? new PendingWidget('inline')
          : new InlineWidget(spec.text, spec.reason, spec.groupKey, spec.failureKind),
        side: 1,
      });
    case 'hover-anchor':
      return Decoration.widget({
        widget: new HoverAnchorWidget(
          spec.text,
          spec.reason,
          spec.failureKind,
          spec.pending ?? false,
        ),
        side: 1,
      });
  }
}

/** @internal 测试钩子：直接构造 below widget 断言 DOM 产物。 */
export function createBelowWidgetForTest(
  text: string,
  reason?: string,
  groupKey?: number,
  failureKind?: FailureKind,
): WidgetType {
  return new BelowWidget(text, reason, groupKey, failureKind);
}
