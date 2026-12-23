/**
 * 译文渲染层（CodeMirror Decoration + WidgetType）。
 *
 * 装饰来源按种类分开：block 装饰必须由 StateField 提供（CM 禁止插件提供 block 装饰）；
 * inline / hover 由 ViewPlugin 提供，因为它们需要 view.visibleRanges 裁剪。
 * 译文只影响渲染，文档字节零改动。
 */
import { StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

import { buildCommentDecorations, type CommentDecoration } from './commentDecorations';
import { markChipRetryable, retryGroupKeyOf, retryHandlerFor } from './commentRetryBridge';
import {
  commentTranslationField,
  setCommentTranslations,
  type CommentDisplayMode,
  type CommentTranslationEntry,
  type CommentTranslationPayload,
} from './commentTranslations';
import type { FailureKind } from './commentTypes';
export { RETRY_GROUP_ATTRIBUTE, registerCommentRetryHandler } from './commentRetryBridge';
export type { RetryTargetRef } from './commentRetryBridge';

interface WidgetFields {
  text: string;
  reason?: string;
  groupKey?: number;
  failureKind?: FailureKind;
  pending?: boolean;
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

class BelowWidget extends TranslationWidget {
  constructor(text: string, reason?: string, groupKey?: number, failureKind?: FailureKind) {
    super({ text, reason, groupKey, failureKind });
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-comment-translation cm-comment-translation--below';

    if (this.fields.reason) {
      wrapper.appendChild(
        buildFailureChip(this.fields.reason, this.fields.groupKey, this.fields.failureKind),
      );
      return wrapper;
    }

    for (const line of this.fields.text.split('\n')) {
      const row = document.createElement('div');
      row.className = 'cm-comment-translation__line';
      row.textContent = line;
      wrapper.appendChild(row);
    }
    return wrapper;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class InlineWidget extends TranslationWidget {
  constructor(text: string, reason?: string, groupKey?: number, failureKind?: FailureKind) {
    super({ text, reason, groupKey, failureKind });
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-comment-translation cm-comment-translation--inline';
    if (this.fields.reason) {
      span.textContent = `⚠ ${this.fields.reason}`;
      if (this.fields.failureKind === 'transport') {
        span.title = `${this.fields.reason}（整批失败，重试请点编辑器头部的翻译按钮）`;
      } else {
        markChipRetryable(span, this.fields.groupKey);
      }
    } else {
      span.textContent = `→ ${this.fields.text}`;
    }
    return span;
  }

  ignoreEvent(): boolean {
    // 必须返回 false：否则 CM 会丢弃事件，失败 chip 的点击重试静默失效。
    return false;
  }
}

class PendingWidget extends WidgetType {
  constructor(private readonly variant: 'below' | 'inline') {
    super();
  }

  eq(other: WidgetType): boolean {
    return other instanceof PendingWidget && other.variant === this.variant;
  }

  toDOM(): HTMLElement {
    const el = document.createElement(this.variant === 'below' ? 'div' : 'span');
    el.className = `cm-comment-translation cm-comment-translation--${this.variant} cm-comment-translation--pending`;
    const lineCount = this.variant === 'below' ? 2 : 1;
    for (let i = 0; i < lineCount; i++) {
      const line = document.createElement('span');
      line.className = 'cm-comment-translation__skeleton-line';
      el.appendChild(line);
    }
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HoverAnchorWidget extends TranslationWidget {
  constructor(text: string, reason?: string, failureKind?: FailureKind, pending = false) {
    super({ text, reason, failureKind, pending });
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = this.fields.pending
      ? 'cm-comment-translation__hover-anchor cm-comment-translation__hover-anchor--pending'
      : 'cm-comment-translation__hover-anchor';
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

function toDecoration(spec: CommentDecoration): Decoration {
  switch (spec.kind) {
    case 'block-widget':
      // block widget 不能带 side；且只能由 StateField 提供（见 blockDecorationsField）。
      return Decoration.widget({
        widget: spec.pending
          ? new PendingWidget('below')
          : new BelowWidget(spec.text, spec.reason, spec.groupKey, spec.failureKind),
        block: true,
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

function rangesOf(specs: readonly CommentDecoration[]): DecorationSet {
  if (specs.length === 0) return Decoration.none;
  return Decoration.set(
    specs.map((spec) => toDecoration(spec).range(spec.at)),
    true,
  );
}

const FULL_RANGE = { from: 0, to: Number.MAX_SAFE_INTEGER } as const;

function buildBlockDecorationSet(payload: CommentTranslationPayload): DecorationSet {
  if (payload.mode !== 'below' || payload.entries.length === 0) return Decoration.none;
  const specs = buildCommentDecorations({
    entries: payload.entries,
    visibleRanges: [FULL_RANGE],
    mode: payload.mode,
  });
  return rangesOf(specs.filter((spec) => spec.kind === 'block-widget'));
}

/** below 模式的块级装饰字段（CM 禁止插件提供 block 装饰）。 */
const blockDecorationsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCommentTranslations)) return buildBlockDecorationSet(effect.value);
    }
    if (tr.docChanged) return deco.map(tr.changes);
    return deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function buildPluginDecorationSet(view: EditorView): DecorationSet {
  const payload = view.state.field(commentTranslationField, false);
  if (!payload || payload.entries.length === 0 || payload.mode === 'off') {
    return Decoration.none;
  }

  const specs = buildCommentDecorations({
    entries: payload.entries,
    visibleRanges: view.visibleRanges,
    mode: payload.mode,
  });
  return rangesOf(specs.filter((spec) => spec.kind !== 'block-widget'));
}

const commentDecorationsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildPluginDecorationSet(view);
    }

    update(update: ViewUpdate): void {
      const before = update.startState.field(commentTranslationField, false);
      const after = update.state.field(commentTranslationField, false);
      if (update.viewportChanged || update.docChanged || before !== after) {
        this.decorations = buildPluginDecorationSet(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      click(event, view) {
        const groupKey = retryGroupKeyOf(event);
        if (groupKey === null) return false;
        const handler = retryHandlerFor(view);
        if (!handler) return false;
        handler(groupKey);
        return true;
      },
    },
  },
);

const COMMENT_TRANSLATION_VIEW: Extension = [blockDecorationsField, commentDecorationsPlugin];

/** 自包含的渲染扩展（数据 field + 块装饰 field + 行内/悬停插件）。 */
export function commentTranslationView(): Extension {
  return [commentTranslationField, COMMENT_TRANSLATION_VIEW];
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

function buildFailureChip(
  reason: string,
  groupKey: number | undefined,
  failureKind: FailureKind | undefined,
): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'cm-comment-translation__reason';
  chip.textContent = `⚠ ${reason}`;

  if (failureKind === 'transport') {
    chip.title = `${reason}（整批失败，重试请点编辑器头部的翻译按钮）`;
    return chip;
  }

  chip.title = '点击只重试这一组';
  markChipRetryable(chip, groupKey);
  return chip;
}

function failureTitle(reason: string, failureKind: FailureKind | undefined): string {
  return failureKind === 'transport' ? `翻译失败：${reason}` : `⚠ ${reason}`;
}

/** 供控制器 / 测试构造条目。 */
export function toEntry(
  from: number,
  to: number,
  text: string,
  reason?: string,
  groupKey?: number,
): CommentTranslationEntry {
  return {
    from,
    to,
    text,
    ...(reason === undefined ? {} : { reason }),
    ...(groupKey === undefined ? {} : { groupKey }),
  };
}

export type { CommentDisplayMode };
