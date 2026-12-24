/**
 * 译文渲染层装配（CodeMirror StateField / StateEffect / ViewPlugin）。
 *
 * widget 的 DOM 构造与高度模型在 `commentWidgets.ts`；本文件只负责装饰来源拆分、
 * 块级译文挂点（吸附真实行尾 + `side: 1`）与测量触发。
 * 装饰来源按种类分开：block 装饰必须由 StateField 提供（CM 禁止插件提供 block 装饰）；
 * inline / hover 由 ViewPlugin 提供，因为它们需要 view.visibleRanges 裁剪。
 * 译文只影响渲染，文档字节零改动。
 */
import { StateField, type Extension } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';

import {
  blockWidgetAnchorAt,
  buildCommentDecorations,
  type CommentDecoration,
  type LineLookupDoc,
} from './commentDecorations';
import { retryGroupKeyOf, retryHandlerFor } from './commentRetryBridge';
import {
  commentTranslationField,
  setCommentTranslations,
  type CommentTranslationEntry,
  type CommentTranslationPayload,
} from './commentTranslations';
import { toDecoration } from './commentWidgets';

export { RETRY_GROUP_ATTRIBUTE, registerCommentRetryHandler } from './commentRetryBridge';
export type { RetryTargetRef } from './commentRetryBridge';

/**
 * 装饰规格 → `DecorationSet`（挂载位置由 `posOf` 决定）。
 *
 * 行内 / 悬停装饰挂在规格自带的 `spec.at`；块级装饰吸附真实行尾（`blockWidgetAnchorAt`）。
 * 两条路径的「空集 → `Decoration.none`」与 `sort: true` 是同一件事，只写一遍。
 */
function decorationSetOf(
  specs: readonly CommentDecoration[],
  posOf: (spec: CommentDecoration) => number,
): DecorationSet {
  if (specs.length === 0) return Decoration.none;
  return Decoration.set(
    specs.map((spec) => toDecoration(spec).range(posOf(spec))),
    true,
  );
}

const FULL_RANGE = { from: 0, to: Number.MAX_SAFE_INTEGER } as const;

/** 译文条目变化后的测量请求 key（便于去重与测试独立断言，不依赖 CM 内部调用次数）。 */
export const COMMENT_TRANSLATION_MEASURE_KEY = 'comment-translation-entries';

function buildBlockDecorationSet(
  doc: LineLookupDoc,
  payload: CommentTranslationPayload,
): DecorationSet {
  if (payload.mode !== 'below' || payload.entries.length === 0) {
    return Decoration.none;
  }
  const specs = buildCommentDecorations({
    entries: payload.entries,
    visibleRanges: [FULL_RANGE],
    mode: payload.mode,
  }).filter((spec) => spec.kind === 'block-widget');
  return decorationSetOf(specs, (spec) => blockWidgetAnchorAt(doc, spec.to));
}

/** below 模式的块级装饰字段（CM 禁止插件提供 block 装饰）。 */
const blockDecorationsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setCommentTranslations)) {
        return buildBlockDecorationSet(tr.state.doc, effect.value);
      }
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
  return decorationSetOf(
    specs.filter((spec) => spec.kind !== 'block-widget'),
    (spec) => spec.at,
  );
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
      // 条目身份或文档变了 → 装饰与高度模型都要跟着更新。
      const entriesChanged = before !== after || update.docChanged;
      if (update.viewportChanged || entriesChanged) {
        this.decorations = buildPluginDecorationSet(update.view);
      }
      if (entriesChanged) {
        // 译文条目变化会让块 widget 高度变化；CM 的高度模型需要重新测量，
        // 否则 scroll-anchor 估算差值会让流式翻译时视口/光标跳动。
        update.view.requestMeasure({ key: COMMENT_TRANSLATION_MEASURE_KEY, read: () => null });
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
