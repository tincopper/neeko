import type { DockLayoutState } from '@/shared/dock';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { emptyContext } from './context';
import type {
  BottomPanelId,
  LayoutPreferences,
  ProjectUiContext,
  UiContextSource,
  UiViewState,
} from './types';

/**
 * 投影 seam：store（多项目的快照）→ 纯 reducer / 组件（**单项目**布局状态）。
 *
 * 本文件是「当前项目的视图现场」的**唯一**读取口。禁止任何消费侧自己写
 * `s.byProject[id] ?? <当前值>` —— 那正是症状 1（切项目串台）的形态：缺键时把上一个
 * 还在用的现场当成新项目的初值。护栏测试 `__tests__/scope.test.ts` 对这条做过变异验证。
 */

/**
 * 取某个项目的视图现场。兜底链**只有两级**：
 *
 * 1. `byProject[projectId]` —— 该项目自己的真值；
 * 2. `initialContext` —— 「项目首次进入长什么样」（v6 迁移后等于旧全局布局）；
 * 3. `emptyContext()` —— `initialContext` 悬空时的形状兜底（**不是**第三级语义回退：
 *    它不读任何其它项目的值）。
 *
 * `projectId === null`（无激活项目）刻意落到 `initialContext`：此时没有任何项目现场可言，
 * 让 UI 显示「新项目会看到的样子」比显示空白更少误导。
 *
 * 入参只收上下文两字段（`UiContextSource`）：底部槽那个 facade 类型收窄后没有布局字段，
 * 而它同样要跑这条兜底链。`UiViewState` 是其超集，消费侧签名不变。
 */
export function selectContext(
  state: UiContextSource,
  projectId: ProjectId | null,
): ProjectUiContext {
  const own = projectId ? state.byProject[projectId] : null;
  return own || state.initialContext || emptyContext();
}

/**
 * 单项目布局投影 —— `DockLayoutState` 的唯一铸造点（纯 reducer 与 `DockLayout` 的输入）。
 *
 * `placements` 是跨项目偏好，逐字透传；只有 `zones` 换键读取。
 */
export function selectDockLayoutState(
  state: UiContextSource & { placements: LayoutPreferences['placements'] },
  projectId: ProjectId | null,
): DockLayoutState {
  return { placements: state.placements, zones: selectContext(state, projectId).zones };
}

/**
 * zone 运行态投影 —— `isViewVisible` / `slotVisibleView` 的输入（它们只需要 `zones`）。
 *
 * 消费侧订阅写成 `(s) => isViewVisible(selectZoneRuntime(s, activeProjectId), view)`：
 * 项目身份**必须**由消费侧另外订阅（`useProjectStore`），否则切项目而没有任何 zone 写入时
 * 图标选中态不会重算 —— 那是「图标与面板分叉」的一种形态。
 */
export function selectZoneRuntime(
  state: UiViewState,
  projectId: ProjectId | null,
): Pick<DockLayoutState, 'zones'> {
  return { zones: selectContext(state, projectId).zones };
}

/**
 * 该项目当前占用的底部面板（无项目 = `null`）。渲染闸门与状态栏高亮共用此读口。
 *
 * 与 `selectDockLayoutState` 不同，这里对 `projectId === null` **不复用**
 * `initialContext.bottomPanel`：底部槽是「当前工作现场的物理位置」，没有项目就没有
 * 可承载它的现场（而右栏那类区域在无项目时仍要显示「新项目的样子」）。
 */
export function selectBottomPanelOwner(
  state: UiContextSource,
  projectId: ProjectId | null,
): BottomPanelId | null {
  return projectId ? selectContext(state, projectId).bottomPanel : null;
}

/** 该项目的用户否决位（无项目 = 未上锁）。`openPanel` 的 no-op 判据。 */
export function selectBottomPanelLocked(
  state: UiContextSource,
  projectId: ProjectId | null,
): boolean {
  return projectId ? selectContext(state, projectId).bottomPanelLocked : false;
}
