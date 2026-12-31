import type { EditorStoreState, NavigateGoal } from './types';

/** 用户意图导航目标的 seq 计数器（store 单实例，模块级即可）。 */
let navigateGoalSeq = 0;

/**
 * 分配下一个导航目标 seq（取代语义的事件键）。
 *
 * ESM 的 `let` 导入是只读绑定，跨模块不能自增 —— 因此自增收敛在本模块内、以函数暴露给
 * `navigationSlice`。行为与原先 `setNavigateGoal` 内的 `++navigateGoalSeq` 逐字一致。
 */
export function nextNavigateGoalSeq(): number {
  return ++navigateGoalSeq;
}

/**
 * tab 移除路径共用的导航目标清理（私有 helper，不对外暴露）：goal 指向的 tab 被移除后
 * 永远无法兑现，且滞留 goal 会在日后重开同文件时被陈旧目标「换弹」跳转。必须在移除
 * 动作的**同一 set 更新**内展开返回（单一突变点）；仅在真实发生移除的返回分支调用，
 * 早退分支（pinned 拒关 / tab 不存在 / tab 空间缺失）自然保留 goal。
 * `tabId` 缺省时仅按 tabKey 匹配 —— 用于整项目 tab 空间移除（clearProjectTabs）。
 */
export function dropNavigateGoalFor(
  state: EditorStoreState,
  tabKey: string,
  tabId?: string,
): { navigateGoal: NavigateGoal | null } | null {
  const goal = state.navigateGoal;
  if (!goal || goal.tabKey !== tabKey) return null;
  if (tabId !== undefined && goal.tabId !== tabId) return null;
  return { navigateGoal: null };
}
