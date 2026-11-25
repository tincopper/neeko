/**
 * 「调试会话对某个项目可见」的**唯一判定**（issue #14）。
 *
 * 每个 Debug session 都带 `projectId`：切换项目后旧项目的终态快照仍留在 store 里；
 * 若 UI 直接读未经选择校验的记录，就会出现「选 A 项目却显示 B 项目的输出」。
 * 所以任何消费会话的地方都要经过项目选择 selector。
 *
 * **为什么单独成模块**：这条门控是修 #14 得来的**不变式**，此前在三处各写一遍
 * （`useVisibleDebugSession` / `useStopLocation` / `useEditorViewSnapshot`）——
 * 漏一处就是 #14 复现。判定只允许有一个实现，散落即回到「同一规则多处解释」。
 *
 * 纯函数、零依赖：不 import React / store，故可被 selector、hook 与快照恢复共用。
 */
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { DapSessionInfo } from './types';

/** 会话是否属于该（激活）项目 —— 任一侧缺失即不可见。 */
export function isSessionVisibleFor(
  session: DapSessionInfo | null,
  projectId: ProjectId | null,
): boolean {
  return !!session && !!projectId && session.projectId === projectId;
}
