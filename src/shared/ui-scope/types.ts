import type { DockPlacement, DockSlot, DockZoneRuntime } from '@/shared/dock';

/**
 * 窗口视图状态的**领域层类型面** —— 无 React、无 zustand、不依赖任何 store。
 *
 * 依赖方向是 `store → ui-scope`（消费侧一律从这里导入形状）：因此本目录**不得** import
 * `zustand` / `react` / `shared/store/*`，否则 store 会被自己依赖回来成环。
 *
 * 三种语义（design §0）在这份形状里各占一格，不是三个 store：
 * - 偏好（`LayoutPreferences`）—— 跨项目共享；
 * - 上下文（`ProjectUiContext`）—— 属于某个项目的工作现场，按 `ProjectId` 分槽；
 * - 意图（`ProjectUiContext.bottomPanelLocked`）—— 用户显式否决，系统流程不得覆盖。
 */

/**
 * 底部固定面板槽位：Console（task-console）/ Debug / Problems / Git 日志（git-log）。
 *
 * 定义点在这里而不是 store：`ui-scope` 是叶子层，store 反向依赖它。与
 * `app/panels/registry.ts` 的 `fixedPanelRegistry[].id` 同一值域 —— 注册表项 id 的类型
 * 就是这个联合，新增固定面板必须同时出现在两处（tsc 判）。
 */
export type BottomPanelId = 'task-console' | 'debug' | 'problems' | 'git-log';

/**
 * 一个项目的工作现场。**缺键 ⇒ `emptyContext()`，不是继承当前值**
 * （`emptyContext` 是这条规则唯一的实现点）。
 */
export interface ProjectUiContext {
  /** zone 运行态：`expanded` + `activeView`（原全局单值 `dockStore.zones` 的项目级部分）。 */
  zones: Record<DockSlot, DockZoneRuntime>;
  /** 底部单槽占用；`null` = 全收起（不写 `null` 条目，与「单值即互斥」的表示一致）。 */
  bottomPanel: BottomPanelId | null;
  /**
   * 用户否决位：`true` ⇒ 命令式 `openPanel`（ensure 语义）no-op，直到 `beginFlow` 解除。
   *
   * 它与 `bottomPanel` 同槽而不是独立表：两者是同一份现场的两个字段，分开存就会出现
   * 「槽位归属已同步、否决位没同步」这类只在时序里暴露的错。
   */
  bottomPanelLocked: boolean;
}

export interface ProjectUiScope {
  byProject: Readonly<Record<string, ProjectUiContext>>;
}

/** 全局偏好（跨项目共享）：改一次处处生效，因此**不**进 `byProject`。 */
export interface LayoutPreferences {
  placements: Readonly<Record<string, DockPlacement>>;
  viewSizes: Readonly<Record<string, number>>;
  leftSlotSize: number;
}

/** 持久化快照 v7（`neeko-dock-layout`）。 */
export interface UiSnapshot extends LayoutPreferences, ProjectUiScope {
  /**
   * 「项目首次进入」的初值。`byProject[id]` 缺键时用它，**不是**用当前值。
   *
   * 平时等于 `emptyContext()`；v6 迁移后等于 v6 的全局 zones —— 于是老用户升级后
   * 每个项目首次进入看到的仍是升级前那套布局，不会因为版本变化丢掉既有现场。
   * 它属于**偏好**类事实（新项目的初始默认），所以留在全局部分，不进 `byProject`：
   * 迁移发生在 rehydrate 同步阶段（此时 `projects` 还是空数组），无从枚举项目，
   * 而塞进 `byProject` 需要编一个假 `projectId`（哨兵键 + 建型违法 + prune 交接）。
   */
  initialContext: ProjectUiContext;
}

/** 投影所需的上下文部分（底部槽读口只需要这两个字段，见 `shared/store/bottomPanelStore` 的
 * 类型收窄：facade 不暴露布局字段，selector 入参也据此收窄）。 */
export type UiContextSource = Pick<UiViewState, 'byProject' | 'initialContext'>;

/** store 中参与投影的全部字段（= 持久化快照的形状；transient 字段刻意不在内）。 */
export type UiViewState = LayoutPreferences &
  ProjectUiScope & {
    initialContext: ProjectUiContext;
  };
