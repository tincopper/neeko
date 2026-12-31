import { create } from 'zustand';

import { createLayoutSlice } from './editor/layoutSlice';
import { createNavigationSlice } from './editor/navigationSlice';
import { createPinnedSlice } from './editor/pinnedSlice';
import { createTabDataSlice } from './editor/tabDataSlice';
import { createTabLifecycleSlice } from './editor/tabLifecycleSlice';
import type { EditorStoreState } from './editor/types';
import { selectActiveTabId } from './editorTabSelectors';

/**
 * `editorStore` 的**组合根**：把 5 个职责切片拼成唯一 store 实例（公开面零变更）。
 *
 * 依职责切分（各自 state + 动作；跨 slice 一律经 `get()`，互不横向 import）：
 *   tabLifecycle  tab 的增 / 关 / 激活 / 空间改名
 *   tabData       tab 数据写入、内容回写 / 脏标记 / 保存提交、地址迁移、整空间清除
 *   layout        布局恢复、分屏 / 停靠 / 单值 surface 移动
 *   pinned        pinned 面板（pin / unpin / 拖拽落组 / 比例）
 *   navigation    光标位置与用户意图导航目标（seq 取代语义）
 *
 * 初始 state 在这里声明（不是任何 slice 的职责）；依赖方向：
 * `editor/types.ts`（叶子）→ `editor/layout.ts` / `editor/tabData.ts` → 各 slice → 本文件。
 */
export const useEditorStore = create<EditorStoreState>()((...a) => ({
  tabs: {},
  editorLayout: {},
  cursorPosition: null,
  navigateGoal: null,
  lastTabActivation: null,

  ...createTabLifecycleSlice(...a),
  ...createTabDataSlice(...a),
  ...createLayoutSlice(...a),
  ...createPinnedSlice(...a),
  ...createNavigationSlice(...a),
}));

/**
 * 当前单元（tab 空间键 `tabKey`）的激活 tab id；无该空间 / 无激活 tab 时为 `null`。
 *
 * **命令式薄封装**：内部即 `selectActiveTabId`（前台 = 布局激活编辑器组的激活 tab），
 * 使命令式调用点签名不变、语义变为派生。渲染期用同名 selector（`useEditorStore(s =>
 * selectActiveTabId(s, tabKey))`）。
 */
export function activeTabIdOf(tabKey: string): string | null {
  return selectActiveTabId(useEditorStore.getState(), tabKey);
}

export { registerTabCleanup, unregisterTabCleanup } from './editor/tabCleanup';
export type {
  FileTabMigrationResult,
  NavigateGoal,
  NavigateGoalInput,
  TabCleanupContext,
  TabCleanupSurface,
} from './editor/types';
