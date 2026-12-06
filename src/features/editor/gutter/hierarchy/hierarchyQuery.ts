/**
 * 单行的层级查询编排（**纯判据 + 一次编排**，不含调度/缓存/派发）。
 *
 * 抽出的理由：`queryLine` 里藏着一条容易写反、且已经被写反过一次的语义 ——
 * 「哪一侧是接口」。它既需要 LSP 种类（`SymbolKind`）又需要插件策略（能否反向），
 * 留在 300 行的调度器里，改它的人只能靠读整轮状态机来确认上下文。
 *
 * **角色判据（2026-12-05 事故后修正）**：不能用「哪次查询命中」推角色 ——
 * gopls 的 `textDocument/implementation` 是**双向**的，在实现方法上返回接口方法，
 * 于是「正向命中 = 接口侧」会把实现方法画成向下箭头。
 *
 * 现判据：只有 `Interface` 是天然的接口侧；其余（method / function / class / struct）
 * 先问反向 —— 反向命中说明这行是实现侧（`⤒`），反向无入口或为空再落回正向。
 */
import type { HierarchyResult } from '@/features/lsp';

import type { DeclarationLine } from './hierarchyPlan';
import { SYMBOL_KIND_INTERFACE } from './hierarchyPlan';

/** 先问哪一侧（纯判据，可逐条单测）。 */
export type LineQueryPlan = 'reverse-first' | 'forward-only';

/**
 * 这一行先问反向还是只问正向。
 *
 * `canReverse` 是插件策略的同步投影（`implHeader` 还要看光标是否真在 impl 头里），
 * 为假时反向通道不存在 —— 此时无论种类都只问正向。
 */
export function planLineQuery(kind: number, canReverse: boolean): LineQueryPlan {
  if (!canReverse) return 'forward-only';
  return kind === SYMBOL_KIND_INTERFACE ? 'forward-only' : 'reverse-first';
}

/** 查询通道（生产传 `useLspImplementation.findBackground`，测试传桩）。 */
export type HierarchyFetch = (
  direction: 'forward' | 'reverse',
  uri: string,
  line: number,
  character: number,
) => Promise<HierarchyResult>;

/**
 * 单行的关系结果：按 `planLineQuery` 的顺序尝试，先命中者胜；都没有 → `null`。
 *
 * 「反向命中即返回」是刻意的：反向能命中说明当前符号是**实现方**，正向在同一位置
 * 只会返回它自己（gopls 双向）或空，没有必要再发一次。
 */
export async function queryDeclaration(
  fetch: HierarchyFetch,
  uri: string,
  decl: DeclarationLine,
  canReverse: boolean,
): Promise<HierarchyResult | null> {
  const plan = planLineQuery(decl.kind, canReverse);
  if (plan === 'reverse-first') {
    const reverse = await fetch('reverse', uri, decl.line, decl.character);
    if (reverse.targets.length > 0) return reverse;
  }
  const forward = await fetch('forward', uri, decl.line, decl.character);
  if (forward.targets.length > 0) return forward;
  // 正向为空且还没试过反向（接口种类）→ 补一次：`implHeader` 的接口方法行也走这里。
  if (plan === 'forward-only' && canReverse) {
    const reverse = await fetch('reverse', uri, decl.line, decl.character);
    if (reverse.targets.length > 0) return reverse;
  }
  return null;
}
