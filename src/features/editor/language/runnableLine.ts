/**
 * 「这一行能不能落断点」—— 断点**位置**的唯一判据。
 *
 * ## 第一性原理
 *
 * 断点是「执行到这里就停下」的请求。注释行、空行没有可执行代码，断点在那里**永远不会命中**
 * ——适配器只会回一个 `verified: false`，用户看到的是一个永远不会亮的红点。所以这类位置
 * 应该在**产生断点之前**就拒掉，而不是打上了再解释。
 *
 * ## 判据：去掉注释与空白后还有内容
 *
 * 不用文本启发式（`startsWith('//')`）—— 字符串里的 `//`、块注释中间的行、模板字符串都会错。
 * 用语言自己的解析结果：`commentNodeNames(family)` 给出的注释节点名来自
 * `language/commentSyntax` 的**数据表**（唯一事实源，`LineComment` / `Comment` / `comment`
 * 三方分裂已收表）。语言差异在数据里，本模块没有任何 `languageId` 分支（红线 15）。
 *
 * ## 一个判据，两种取树时机
 *
 * 规则本体只有一份（{@link isCommentOnlyLine}）。两个入口的**唯一差别**是树从哪来：
 *
 * | 入口 | 取树 | 为什么 |
 * | --- | --- | --- |
 * | {@link isRunnableLine} | `ensureSyntaxTree`（可触发解析，预算 20ms） | 点击时判定必须**准**：错拒一次就是「点了没反应」 |
 * | {@link commentOnlyLines} | `syntaxTree`（不解析） | 渲染提示必须**便宜**：认已解析到的部分即可 |
 *
 * 两者在「树还没覆盖到的区域」会不一致（提示缺席但点击仍会拒）—— 这是有意的取舍：
 * 提示缺席只是少一个光标提示，误判方向不会让用户以为能点却点不上。
 *
 * ## 不确定时**放行**
 *
 * 三条放行路径：未支持的语言（无注释数据）、语法树不可用（无语言挂载 / 超出解析预算）、
 * 树尚未覆盖到该行。理由：误拒一个合法断点（用户明明点在有代码的行上却毫无反应）比放过一个
 * 无效断点（适配器会标 unverified）糟糕得多。
 */
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState, Line } from '@codemirror/state';

import { commentNodeNames, detectFamily } from './commentSyntax';
import { documentFileName } from './documentFile';

/** 点击判据的解析预算（ms）。只解析到目标行为止，通常命中已解析的增量树。 */
const CLICK_PARSE_BUDGET_MS = 20;

type Tree = NonNullable<ReturnType<typeof ensureSyntaxTree>>;

interface Span {
  from: number;
  to: number;
}

/** 注释节点覆盖的区间（`[from, to)` 限界；跨行块注释会被每一行命中）。 */
function commentSpans(tree: Tree, names: readonly string[], from: number, to: number): Span[] {
  const spans: Span[] = [];
  tree.iterate({
    from,
    to,
    enter: (node) => {
      if (!names.includes(node.name)) return undefined;
      spans.push({ from: node.from, to: node.to });
      // 注释是叶子（docstring 那种字符串表达式不在 nodeNames 里），不必下钻。
      return false;
    },
  });
  return spans;
}

/** 该行去掉注释与空白后是否还有内容（`spans` 可跨行，按位置比较）。 */
function hasCode(line: Line, spans: readonly Span[]): boolean {
  if (spans.length === 0) return line.text.trim() !== '';
  const text = line.text;
  for (let offset = 0; offset < text.length; offset++) {
    const ch = text[offset];
    if (ch <= ' ') continue;
    const pos = line.from + offset;
    if (spans.some((s) => pos >= s.from && pos < s.to)) continue;
    return true;
  }
  return false;
}

/** 判据本体：该行**整行都是注释**（`spans` 由调用方按需取树后给出）。 */
function isCommentOnlyLine(line: Line, names: readonly string[], tree: Tree): boolean {
  if (line.text.trim() === '') return false; // 空行不是「注释行」，由调用方另行处理
  return !hasCode(line, commentSpans(tree, names, line.from, line.to));
}

/**
 * 点击时的判据：该行能否落断点。
 *
 * 只在**添加**方向被调用 —— 已经存在的断点必须始终可以点掉（那行后来被注释掉了也一样，
 * 否则用户无法删除它）。
 */
export function isRunnableLine(state: EditorState, lineFrom: number): boolean {
  const line = state.doc.lineAt(lineFrom);
  if (line.text.trim() === '') return false;
  const names = commentNodeNames(detectFamily(state.facet(documentFileName)));
  if (names.length === 0) return true;
  const tree = ensureSyntaxTree(state, line.to, CLICK_PARSE_BUDGET_MS);
  if (!tree) return true;
  return !isCommentOnlyLine(line, names, tree);
}

/**
 * 整篇「整行都是注释」的行号（升序）—— 供行号槽把不可落断点的位置标出来。
 *
 * 空行**不在**返回集里：它不需要视觉提示（没人指望在空行上打断点），点击仍被
 * {@link isRunnableLine} 拒掉。这让成本只与**注释数量**成正比，而不是文档行数。
 */
export function commentOnlyLines(state: EditorState): number[] {
  const names = commentNodeNames(detectFamily(state.facet(documentFileName)));
  if (names.length === 0) return [];
  const tree = syntaxTree(state);
  if (tree.length === 0) return [];
  const spans = commentSpans(tree, names, 0, tree.length);
  if (spans.length === 0) return [];

  // 行号 → 覆盖该行的注释区间。**必须先按行归并**：直接拿全篇 `spans` 去判每一行，
  // 成本是「行数 × 区间数 × 行长」—— 注释密集的大文件会退化成千万级比较。
  const spansByLine = new Map<number, Span[]>();
  for (const span of spans) {
    const first = state.doc.lineAt(span.from).number;
    const last = state.doc.lineAt(span.to).number;
    for (let lineNo = first; lineNo <= last; lineNo++) {
      const bucket = spansByLine.get(lineNo);
      if (bucket) bucket.push(span);
      else spansByLine.set(lineNo, [span]);
    }
  }
  const out: number[] = [];
  for (const [lineNo, lineSpans] of spansByLine) {
    if (!hasCode(state.doc.line(lineNo), lineSpans)) out.push(lineNo);
  }
  return out.sort((a, b) => a - b);
}
