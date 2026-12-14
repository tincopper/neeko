/**
 * 编辑器内的 Git blame 行尾注释（只在**光标所在行**渲染）。
 *
 * ## 为什么只有一行
 *
 * 需求已确认「只显示当前行」：每行常驻注释会把正文挤窄、并随每次推送重建节点
 * （与 quickfix 灯泡同族的抖动来源）。当前行的信息量已足够回答「这行是谁写的」。
 *
 * ## 数据通道
 *
 * `setGitBlameEffect` → `gitBlameField`（行归属快照）→ 由**光标位置**投影成
 * `gitBlameDecorationField`（0 或 1 个 widget）。扩展数组只依赖 `enabled`
 * （`createGitBlameExtensions`），数据一律走 effect —— 与 `git-change` 同一纪律：
 * 禁止把活数据接进 extensions memo（会触发 reconfigure，丢惰性安装的扩展）。
 *
 * ## 行号语义
 *
 * blame 行号是**磁盘已提交文件**的行号。宿主（`useGitBlameEditor`）只在文件干净、
 * 未处于外部修改待决状态时装配本扩展；dirty 期间整条链路卸载，因此这里不需要
 * 也不允许做「缓冲区行号 → 磁盘行号」的猜测。
 */
import { type EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';

import type { GitBlameLine } from '@/shared/types/git';
import { formatRelativeTime } from '@/shared/utils/relativeTime';

/** 行归属快照（整文件；由宿主一次拉取后派发）。 */
export const setGitBlameEffect = StateEffect.define<readonly GitBlameLine[]>();

export const gitBlameField = StateField.define<readonly GitBlameLine[]>({
  create: () => [],
  update(rows, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGitBlameEffect)) return effect.value;
    }
    return rows;
  },
});

/** 行尾注释主文案：`作者 · 相对时间`；时间不可解析时只显示作者。 */
export function blameLabel(row: GitBlameLine, now: number = Date.now()): string {
  const relative = formatRelativeTime(row.author_time, now);
  return relative ? `${row.author} · ${relative}` : row.author;
}

/** 悬浮提示：提交标题 · 作者 <邮箱> · 完整时间 · 短哈希（空字段一律省略）。 */
export function blameTooltip(row: GitBlameLine): string {
  const author = row.author_email ? `${row.author} <${row.author_email}>` : row.author;
  return [row.subject, author, row.author_time, row.short_hash]
    .filter((part) => part.length > 0)
    .join(' · ');
}

/** 行尾注释 DOM（原生 widget：CM 内不经过 React）。 */
class GitBlameWidget extends WidgetType {
  constructor(readonly row: GitBlameLine) {
    super();
  }

  eq(other: GitBlameWidget): boolean {
    // 同一行的同一提交 → 不重建 DOM（重新拉取时只有时间可能变，按字段比较即可）。
    return (
      other.row.line === this.row.line &&
      other.row.commit_hash === this.row.commit_hash &&
      other.row.author === this.row.author &&
      other.row.author_email === this.row.author_email &&
      other.row.author_time === this.row.author_time &&
      other.row.subject === this.row.subject
    );
  }

  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-git-blame-widget';
    el.textContent = blameLabel(this.row);
    el.title = blameTooltip(this.row);
    // 纯装饰：屏幕阅读器读正文即可；点击穿透给编辑器（由 `ignoreEvent` 保证）。
    el.setAttribute('aria-hidden', 'true');
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** 由「行归属」+「当前光标行」派生**唯一**的装饰：没有对应行 ⇒ 零渲染。 */
function buildBlameDecoration(state: EditorState): DecorationSet {
  let rows: readonly GitBlameLine[] = [];
  try {
    // `?? []` 不可省：`EditorState.create` 期间槽位**按配置顺序**初始化，此时读后面的
    // 字段会得到 `undefined`（不抛错）。真实装配里两者都装在同一扩展集，但初始化顺序
    // 不由本文件决定 —— 不守这一处会在启动/重配置时抛 `Cannot read ... 'length'`。
    rows = state.field(gitBlameField) ?? [];
  } catch {
    return Decoration.none;
  }
  if (rows.length === 0) return Decoration.none;

  const activeLine = state.doc.lineAt(state.selection.main.head);
  const row = rows.find((candidate) => candidate.line === activeLine.number);
  if (!row) return Decoration.none;

  return Decoration.set(
    [Decoration.widget({ widget: new GitBlameWidget(row), side: 1 }).range(activeLine.to)],
    true,
  );
}

/**
 * 光标行投影：选择 / 文档 / 归属数据变化时重算。
 *
 * 用 `EditorView.decorations.compute([...])` 而**不是** `StateField`：`compute` 会把
 * 依赖字段纳入初始化顺序，避免「装饰字段先于 `gitBlameField` 初始化、读到 `undefined`」
 * （`EditorState.create` / `reconfigure` 都可能改变槽位初始化顺序）。
 */
const blameDecorations = EditorView.decorations.compute(
  [gitBlameField, 'selection', 'doc'],
  (state) => buildBlameDecoration(state),
);

/** 单一扩展工厂：`enabled=false` 完全卸载（零残留 DOM）。 */
export function createGitBlameExtensions(enabled: boolean): Extension[] {
  if (!enabled) return [];
  return [gitBlameField, blameDecorations];
}
