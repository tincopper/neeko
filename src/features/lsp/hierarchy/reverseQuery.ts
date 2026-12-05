/**
 * 反向查询（实现 → 接口/trait）的**决策**：查哪个方法、打在哪个位置。
 *
 * 为什么单独一层：同一条决策有两个消费者 ——
 * - `findSuper`：带 preauth 记账的**跳转**路径（`lspGoToImplementation` / `lspGoToDefinition`，
 *   项目外目标由后端授权表放行，红线 8）；
 * - `findBackground`：lens 的**后台计数**路径（通用 `lspRequest`，不记账、不预读）。
 *
 * 两处各写一份 switch 的后果不是重复几行，而是「键位跳转」与「gutter 图标」对同一行
 * 给出不同结论（gutter 有图标、按键却没目标），排查时极难归因。
 *
 * 策略取值一律来自插件数据（`LspPlugin::implementation_reverse` → `languageMap`），
 * 本模块不认识任何 `languageId`（红线 15）。
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';

import type { LspImplementationReverse } from '../api/lspApiTypes';

import { findImplHeaderTrait } from './implHeader';

/** 反向查询可能用到的方法（`implementation` 双向可用 / `implHeader` 落到 definition）。 */
export type ReverseQueryMethod = 'textDocument/implementation' | 'textDocument/definition';

/** 反向查询计划：方法 + **请求位置**（0-based，与 LSP 对齐）。 */
export interface ReverseQueryPlan {
  method: ReverseQueryMethod;
  /** `implHeader` 时是 `impl` 头部的 trait 名位置，不是用户光标。 */
  position: { line: number; character: number };
}

/**
 * 语法定位 `impl` 头部的 trait 名位置。
 *
 * 取不到（无视图 / 坐标越界 / inherent impl / 光标不在 impl 内 / 头部未解析）→ `null`，
 * 由调用方降级为「无目标」而不是猜一个位置。
 */
function locateImplHeader(
  view: EditorView | null,
  line: number,
  character: number,
): { line: number; character: number } | null {
  if (!view) return null;
  const doc = view.state.doc;
  if (line < 0 || line >= doc.lines) return null;
  const lineInfo = doc.line(line + 1);
  const pos = Math.min(lineInfo.from + Math.max(0, character), lineInfo.to);

  const range = findImplHeaderTrait(syntaxTree(view.state), pos, (from, to) =>
    doc.sliceString(from, to),
  );
  if (!range) return null;

  const targetLine = doc.lineAt(range.from);
  return { line: targetLine.number - 1, character: range.from - targetLine.from };
}

/**
 * 按插件策略产出反向查询计划；无入口（`none` / 不在 `impl` 头部）→ `null`。
 *
 * `null` 的语义是「**一次请求都不要发**」，而不是「发出去再丢弃」—— 消费侧据此
 * 不渲染入口（`canReverse` 复用同一判据）。
 */
export function planReverseQuery(
  strategy: LspImplementationReverse,
  view: EditorView | null,
  line: number,
  character: number,
): ReverseQueryPlan | null {
  switch (strategy) {
    case 'none':
      return null;
    case 'implementation':
      // gopls 双向可用：反向就是同一方法，位置即用户光标。
      return { method: 'textDocument/implementation', position: { line, character } };
    case 'implHeader': {
      const header = locateImplHeader(view, line, character);
      return header ? { method: 'textDocument/definition', position: header } : null;
    }
    default: {
      // 新增策略取值时这里编译失败（全函数分派）——禁止静默落到「无目标」。
      const exhaustive: never = strategy;
      return exhaustive;
    }
  }
}
