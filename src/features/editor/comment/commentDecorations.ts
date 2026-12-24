/**
 * 译文装饰的规格层（纯函数）：条目 + 可视区 + 模式 → 装饰规格。
 *
 * 规格层可在 node 环境测试；渲染层（commentView）只负责把规格转成 DOM/Decoration。
 * 必须按可视区裁剪（区间相交而非完全包含），否则大文件全量建 widget 会卡顿与闪烁。
 */
import type { CommentDisplayMode, CommentTranslationEntry } from './commentTranslations';

export interface DecorationRange {
  from: number;
  to: number;
}

/** `blockWidgetAnchorAt` 需要的最小文档接口（便于 node 环境纯测，不依赖 CodeMirror Text）。 */
export interface LineLookupDoc {
  readonly length: number;
  lineAt(pos: number): { readonly from: number; readonly to: number };
}

/**
 * 块级译文的挂载锚点：吸附到 `entry.to` 所在行的真实行尾。
 *
 * 直接挂在 `entry.to`（`\n` 之前）且用默认 `side: 0` 会让 CodeMirror 把块 widget
 * 插到换行符前面，额外生成一个只含 `\n` 的空 `.cm-line`，并把注释行尾变成
 * `coordsAtPos` 返回 null 的奇异位置（光标消失/点击错位）。钳制到 `[0, doc.length]`
 * 后再取 `lineAt(...).to`，保证编辑映射后落到行中间也不会把源行劈开。
 */
export function blockWidgetAnchorAt(doc: LineLookupDoc, entryTo: number): number {
  const clamped = Math.max(0, Math.min(doc.length, Math.round(entryTo)));
  return doc.lineAt(clamped).to;
}

export type DecorationKind = 'block-widget' | 'inline-widget' | 'hover-anchor';

export interface CommentDecoration extends Pick<
  CommentTranslationEntry,
  'text' | 'reason' | 'failureKind' | 'groupKey' | 'pending'
> {
  kind: DecorationKind;
  /** 挂载位置（widget 的插入点 / hover 锚点）。 */
  at: number;
  from: number;
  to: number;
}

export interface BuildOptions {
  entries: readonly CommentTranslationEntry[];
  visibleRanges: readonly DecorationRange[];
  mode: CommentDisplayMode;
}

function overlaps(a: { from: number; to: number }, b: DecorationRange): boolean {
  return a.from <= b.to && a.to >= b.from;
}

function isVisible(
  entry: CommentTranslationEntry,
  visibleRanges: readonly DecorationRange[],
): boolean {
  return visibleRanges.some((range) => overlaps(entry, range));
}

const KIND_BY_MODE: Record<Exclude<CommentDisplayMode, 'off'>, DecorationKind> = {
  below: 'block-widget',
  inline: 'inline-widget',
  hover: 'hover-anchor',
};

export function buildCommentDecorations(options: BuildOptions): CommentDecoration[] {
  const { entries, visibleRanges, mode } = options;
  if (mode === 'off' || visibleRanges.length === 0) return [];

  const kind = KIND_BY_MODE[mode];
  const out: CommentDecoration[] = [];
  for (const entry of entries) {
    if (!entry.pending && !entry.text.trim() && !entry.reason) continue;
    if (!isVisible(entry, visibleRanges)) continue;

    out.push({
      kind,
      at: kind === 'hover-anchor' ? entry.from : entry.to,
      from: entry.from,
      to: entry.to,
      text: entry.text,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.failureKind ? { failureKind: entry.failureKind } : {}),
      ...(entry.groupKey === undefined ? {} : { groupKey: entry.groupKey }),
      ...(entry.pending ? { pending: true } : {}),
    });
  }

  out.sort((a, b) => a.from - b.from || a.to - b.to);
  return out;
}
