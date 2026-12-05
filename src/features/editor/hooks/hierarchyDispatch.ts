/**
 * 层级结果的**三态分流**（0 / 1 / N 目标）—— 纯函数，可单测。
 *
 * 为什么单独成模块：这条判据有三个入口（接口→实现、实现→接口、将来的状态栏提示），
 * 且「0 个要静默」是最容易被写错的一条（弹一个空列表 / 弹一个错误提示都比没反应更糟）。
 * 把分流与副作用（跳转 / 开列表）解耦后，判据可以被逐条钉死，副作用留给调用方注入。
 */
import type { HierarchyResult, HierarchyTarget } from '@/features/lsp';

export type HierarchyDispatchOutcome = 'silent' | 'jump' | 'list';

export interface HierarchyDispatchHandlers {
  /** 单目标直跳（`preloadedContent` 为后端预读的首目标内容，可为 null）。 */
  jump: (target: HierarchyTarget, preloadedContent: string | null) => void;
  /** 多目标开候选列表（IDEA 式键盘导航，复用 `SymbolNavPalette`）。 */
  openList: (targets: HierarchyTarget[], symbolHint: string | undefined) => void;
}

/**
 * 0 个目标 → **静默**（不打扰：用户可能只是在一个没有实现的位置按了键）；
 * 1 个 → 直跳；N 个 → 候选列表。返回实际走的分支，便于调用方与测试断言。
 */
export function dispatchHierarchyResult(
  result: HierarchyResult,
  symbolHint: string | undefined,
  handlers: HierarchyDispatchHandlers,
): HierarchyDispatchOutcome {
  if (result.targets.length === 0) return 'silent';

  if (result.targets.length === 1) {
    handlers.jump(result.targets[0], result.preloadedContent ?? null);
    return 'jump';
  }

  handlers.openList(result.targets, symbolHint);
  return 'list';
}
