/**
 * `implHeader` 反向策略：从光标位置向上找 `impl` 项，取 `for` **之前**的 trait 名位置。
 *
 * 为什么需要：rust-analyzer 对「实现 → 接口」的反向 `textDocument/implementation`
 * **返回请求位置自身**（实测 1.99.0），拿不到 trait 声明。可行路径是 `definition` 打在
 * `impl Greeter for English` 的 **trait 名**上 —— 精确命中 trait 声明（hover 不暴露
 * trait 名，不能当兜底）。
 *
 * 为什么用语法树而不是正则/字符串扫描：`impl` 头可以跨行、带泛型参数、带路径前缀
 * （`impl<T> std::fmt::Display for Foo<T>`）、也可以出现在函数体内部；字符串扫描在
 * 注释、字符串字面量、嵌套块上必然误判。这里只做**结构**判定（节点树），不做任何
 * 语言名分支 —— 策略由插件数据选择（红线 15），本模块是该策略的实现体。
 */
import { syntaxTree } from '@codemirror/language';

/** Lezer 语法树（`syntaxTree(state)` 的返回类型；不直接依赖 `@lezer/common`）。 */
export type SyntaxTree = ReturnType<typeof syntaxTree>;

type SyntaxNode = SyntaxTree['topNode'];

/** 源文档偏移区间（`[from, to)`）。 */
export interface OffsetRange {
  from: number;
  to: number;
}

/** 分组节点的首字符（泛型参数 / 元组 / 数组 / 块）—— 取路径末段时要跳过。 */
const GROUP_OPENERS = new Set(['<', '(', '[', '{']);

/**
 * 光标位置所在 `impl` 项的 trait 名区间；不是 trait 实现（inherent impl）或不在
 * `impl` 项内 → `null`。
 *
 * `slice` 是注入的原文读取器（生产传 `doc.sliceString`，测试传字符串切片）——只切
 * 极小的片段，不复制整份文档。
 *
 * **已知局限**：`syntaxTree(state)` 是 CodeMirror 按视口惰性解析的树。光标在超大
 * `impl` 块深处时头部可能尚未解析 → 返回 `null`（静默无入口），不会给出错误位置。
 */
export function findImplHeaderTrait(
  tree: SyntaxTree,
  pos: number,
  slice: (from: number, to: number) => string,
): OffsetRange | null {
  // side=1：位置落在 token 起点（含文档首字符）时取「从这里开始」的节点；
  // side=-1 在 pos=0 会落到文档左侧的零宽节点，向上走不到 ImplItem。
  let node: SyntaxNode | null = tree.resolveInner(pos, 1);
  while (node && node.name !== 'ImplItem') node = node.parent;
  if (!node) return null;

  // inherent impl（`impl English { … }`）没有 `for`，也就没有 trait 可跳。
  let forToken: SyntaxNode | null = null;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'for') {
      forToken = child;
      break;
    }
  }
  const trait = forToken?.prevSibling;
  if (!trait) return null;

  const segment = lastPathSegment(trait, slice);
  return segment ? { from: segment.from, to: segment.to } : null;
}

/**
 * 路径节点里**最后一个标识符段**：`std::fmt::Display` → `Display`；
 * `Greeter<T>` → `Greeter`；`&mut English` → `English`。
 *
 * 判据是结构而非名字清单：逐层取最后一个子节点，跳过尾部的**分组节点**（首字符是
 * 括号的那类）。名字清单会随语法版本漂移，而「末尾是分组」是稳定形状。
 */
function lastPathSegment(
  node: SyntaxNode,
  slice: (from: number, to: number) => string,
): SyntaxNode {
  let current = node;
  for (;;) {
    let child = current.lastChild;
    while (child && isGroupNode(child, slice)) child = child.prevSibling;
    if (!child) return current;
    current = child;
  }
}

function isGroupNode(node: SyntaxNode, slice: (from: number, to: number) => string): boolean {
  if (node.from >= node.to) return false;
  return GROUP_OPENERS.has(slice(node.from, node.from + 1));
}
