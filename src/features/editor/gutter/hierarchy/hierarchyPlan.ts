/**
 * 层级 lens 的**纯规划层**（无 CodeMirror 状态、无 LSP 调用，可 100% 单测）。
 *
 * 关注点只有三件，都是「一轮查询要问哪些行」的前置计算：
 * 1. 文档符号 → 候选声明行（哪些符号值得问 implementation）；
 * 2. 视口裁剪 + 单轮上限（视口可能是整份大文件，不能全查）；
 * 3. 目标集合签名（编辑/滚动后判断「这轮结果还能不能用」）。
 *
 * 为什么不把这三件写在 loader 里：loader 是异步状态机，断言它「问了哪些行」要
 * mock 一整套 CodeMirror 生命周期；把判据提成纯函数后，行选择规则可以被逐条钉死，
 * loader 只剩「调度 + 丢弃 + 派发」。
 */
import type { FlatSymbol } from '@/features/symbol-nav';

/** LSP `SymbolKind` 里可能承载层级关系的种类（method/function/interface/struct/class/constructor）。 */
export const HIERARCHY_DECLARATION_KINDS: readonly number[] = [5, 6, 9, 11, 12, 23];

/** 单轮候选行上限：视口整屏时也会到几十行，兜住请求数（远超视口的行不查）。 */
export const MAX_HIERARCHY_LENS_LINES = 40;

/** 一条待查声明（0-based，与 LSP 坐标对齐）。 */
export interface DeclarationLine {
  line: number;
  character: number;
  /** LSP `SymbolKind`（角色判据：Interface 才是「接口侧」，其余先试反向）。 */
  kind: number;
}

/** LSP `SymbolKind.Interface`：唯一的「天然接口侧」种类。 */
export const SYMBOL_KIND_INTERFACE = 11;

/**
 * 声明行的**名字列**：优先在行文本里找符号名，找不到才回退到符号自带的位置。
 *
 * 为什么必须重算：Go（gopls）返回的是 `SymbolInformation`，其 `location.range.start`
 * 是**声明关键字**而不是名字 —— `func (f *file) WriterData` 的 start 是 `func`（char 0），
 * 拿它去问 `textDocument/implementation` 会得到 `pos 0 is not in range`（实测 gopls 0.23）。
 * Rust（rust-analyzer）返回 `DocumentSymbol` 且带 `selectionRange`，本来就是名字，
 * 这里 indexOf 命中的仍是同一列 —— 对两种形态都成立。
 *
 * 名字取**最后一段**：`(*file).WriterData` → `WriterData`，`Foo.bar` → `bar`；
 * 泛型尾部（`Box<T>`）剥掉再找。找不到（mangled / 跨行签名）回退原位置，绝不猜。
 */
export function declarationNameColumn(
  lineText: string,
  symbolName: string,
  fallback: number,
): number {
  const lastSegment = symbolName.slice(symbolName.lastIndexOf('.') + 1);
  const name = lastSegment.replace(/<.*$/, '');
  if (!name) return fallback;
  const at = lineText.indexOf(name, Math.max(0, fallback));
  return at >= 0 ? at : fallback;
}

/**
 * 文档符号 → 候选声明行（按行号升序、同行只保留首个）。
 *
 * 同行去重是必须的：`flattenDocumentSymbols` 会展开嵌套符号，同一行可能出现
 * 多个（如 `class A { m() {} }` 单行写法）；同一位置问两次等于请求翻倍。
 */
export function declarationLines(
  symbols: readonly FlatSymbol[],
  /** 行文本读取器（1-based）；缺省 = 不做名字校正，直接用符号位置。 */
  lineTextOf?: (line: number) => string | null,
): DeclarationLine[] {
  const byLine = new Map<number, DeclarationLine>();
  for (const symbol of symbols) {
    if (!HIERARCHY_DECLARATION_KINDS.includes(symbol.kind)) continue;
    if (symbol.line < 0) continue;
    if (byLine.has(symbol.line)) continue;
    const lineText = lineTextOf?.(symbol.line + 1) ?? null;
    const character =
      lineText === null
        ? symbol.character
        : declarationNameColumn(lineText, symbol.name, symbol.character);
    byLine.set(symbol.line, { line: symbol.line, character, kind: symbol.kind });
  }
  return [...byLine.values()].sort((a, b) => a.line - b.line);
}

/**
 * 只保留落在视口行区间（1-based 闭区间）内的声明，并按行号截断到单轮上限。
 *
 * 截断取**升序前 N 条**（从上往下）：视口顶部是用户正在看的位置，宁可少画底部
 * 几行，也不要在滚动过程中随机丢弃视线内的图标。
 */
export function linesInViewport(
  declarations: readonly DeclarationLine[],
  fromLine: number,
  toLine: number,
  max = MAX_HIERARCHY_LENS_LINES,
): DeclarationLine[] {
  const out: DeclarationLine[] = [];
  for (const decl of declarations) {
    if (decl.line + 1 < fromLine || decl.line + 1 > toLine) continue;
    out.push(decl);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * 目标集合签名：`line:character` 顺序拼接。
 *
 * 用途是「这轮结果还能不能用」的**唯一判据**：异步返回时文档版本没变但用户滚走了
 * （或行被折叠），目标集合就变了 —— 结果按行号写回 overlay 会画到看不见的行上，
 * 必须丢弃等下一轮。顺序参与签名：同一集合不同顺序代表不同的查询上下文。
 */
export function planSignature(declarations: readonly DeclarationLine[]): string {
  return declarations.map((d) => `${d.line}:${d.character}`).join(',');
}

/**
 * 有并发上限的 map：结果与输入同序，单条失败落 `null`（不打断整批）。
 *
 * 为什么手写而不是 `Promise.all`：视口内 40 行 × 2 次服务器往返，`Promise.all`
 * 会在一次事件循环里把全部请求推给 LSP；RA 冷启动期这是压垮服务器的最后一根稻草。
 * 上限由调用方声明（lens 用 4）。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<Array<R | null>> {
  const results: Array<R | null> = new Array(items.length).fill(null);
  if (items.length === 0 || limit <= 0) return results;

  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]);
      } catch {
        results[index] = null;
      }
    }
  });
  await Promise.all(workers);
  return results;
}
