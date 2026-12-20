import { create } from 'zustand';

import { registerConfigRecipeReplayer } from '../debug/replay';

import { createBreakpointSlice } from './debug/breakpointSlice';
import { createConfigSlice } from './debug/configSlice';
import { createConsoleSlice } from './debug/consoleSlice';
import { createEventsSlice } from './debug/eventsSlice';
import { createPanelSlice } from './debug/panelSlice';
import { createSessionSlice } from './debug/sessionSlice';
import { createStackSlice } from './debug/stackSlice';
import type { DebugStore } from './debug/types';
import { createVariableSlice } from './debug/variableSlice';

/**
 * Debug store 的**组合根**：把 8 个职责切片拼成唯一 store 实例（21 处消费方零改动）。
 *
 * 依职责切分（各自 state + 动作，互不横向 import，跨 slice 一律经 `get()`）：
 *   panel     面板可见性 / 页签
 *   console   控制台行缓冲（相邻 sys 去重 + 200 行上限）
 *   config    启动配置与入口点（含项目切换时的一次性水合）
 *   session   会话生命周期（启动 / 附加 / 停止 / 控制 / 复位 / 面板级错误）
 *   stack     调用栈、当前帧、求值上下文
 *   variable  变量树惰性展开（引用号缓存随上下文失效）
 *   breakpoint 断点集合
 *   events    DAP 事件 → 各 slice 投影（无自身 state）
 *
 * 依赖方向：`debug/types.ts`（叶子）→ `debug/shared.ts` → 各 slice → 本文件。
 * 面板可见性不在这里：它归 `shared/store/bottomPanelStore` 的项目级槽位（互斥由结构保证）。
 */
export const useDebugStore = create<DebugStore>()((...a) => ({
  ...createPanelSlice(...a),
  ...createConsoleSlice(...a),
  ...createConfigSlice(...a),
  ...createSessionSlice(...a),
  ...createStackSlice(...a),
  ...createVariableSlice(...a),
  ...createBreakpointSlice(...a),
  ...createEventsSlice(...a),
}));

// Config recipes are replayed through this store's own startWithConfig; wiring
// it at the composition root keeps the slice factory side-effect free.
registerConfigRecipeReplayer(async (recipe) => {
  await useDebugStore.getState().startWithConfig(recipe.projectId, recipe.config, {
    reset: true,
    originSource: recipe.originSource,
  });
});

export {
  EMPTY_BP_ENTRIES,
  breakpointSyncKey,
  isBreakpointEffective,
  toVisualEntries,
} from './debug/shared';
export {
  isLiveDebugSession,
  selectedSessionForProject,
  selectedSessionIdForProject,
  selectedSessionInfoForProject,
  sessionsForProject,
} from './debug/sessionSelectors';
