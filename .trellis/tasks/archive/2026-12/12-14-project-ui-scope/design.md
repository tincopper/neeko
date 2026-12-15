# 设计：按项目隔离窗口视图状态

## 0. 第一性原理：为什么是「一份容器 + 三种语义」

视图状态有两种语义，混在一起就必然出现「切项目串台」或「关掉又弹回」：

- **偏好（preference）** —— 跨项目通用。面板落哪一栏、多宽、工具栏有哪些图标。
  改一次处处生效。→ 全局，持久化。
- **上下文（context）** —— 属于某个项目的工作现场。哪个面板在前台、哪些区域展开、
  底部槽给谁。→ 按 `projectId` 分槽。
- **意图（intent）** —— 用户显式否决。系统流程不得覆盖它，直到用户/新会话起点解除。
  → 与上下文同槽的一个布尔。

三者是**同一份快照的三个维度**，不是三个 store。分三个 store 就得到三个 prune 入口、
三份 persist schema、以及任何跨维度不变量靠「记得两边都调」来维持。所以收拢。

但收拢不能收成一个 god 对象（否则布局形状、项目现场形状、底部值域任一变化都要动同一个巨型
`set`，违反单一职责）。用 **单 store 实例 + slice 拆分**：一个持久化快照、一个 sanitize、
一个 prune，而每个 slice 只有一个改变理由。此形态在项目内**已有先例**：
`src/features/runner/store/debug/`（`DebugSliceCreator` / `panelSlice` / `consoleSlice` / …）。

## 1. 现状 seam 已经画好（这是本次代价低的根本原因）

`src/shared/dock/types.ts:109`：

```ts
/** 布局状态（`placements` + `zones` 是 dockStore 的核心切片）。 */
export interface DockLayoutState {
  placements: Readonly<Record<string, DockPlacement>>;
  zones: Readonly<Record<DockSlot, DockZoneRuntime>>;
}
```

`DockLayoutState` **本来就是一个单项目投影的形状**，而所有纯 reducer（`applyToggle` /
`applyActivate` / `applyMove` / `isZoneRenderable` / `zoneFrontView`）都吃它。
所以 per-project 化只需在 store 层加一个投影函数，纯函数层零改动。

实测消费面（非测试文件）：

| Store | 消费文件 | 直接读易变状态 | 其余 |
|---|---|---|---|
| `dockStore` | 30 | **4**（`DockLayout`、`DockZone`、`useSlotFrontTabKind`、`useBrowserPanelSession`） | 26 个只用 action / `placements` / `viewSizes` |
| `bottomPanelStore` | 13 | 全部经 `selectBottomPanelOwner` 单点读 | — |

## 2. 状态形状

```ts
// src/shared/ui-scope/types.ts  —— 领域层：无 React、无 zustand
export type BottomPanelId = 'task-console' | 'debug' | 'problems';

/** 一个项目的工作现场。缺键 ⇒ emptyContext()（不是继承当前值）。 */
export interface ProjectUiContext {
  /** zone 运行态：expanded + activeView（原 dockStore.zones 的项目级部分） */
  zones: Record<DockSlot, DockZoneRuntime>;
  /** 底部单槽占用；null = 全收起（不写 null 条目，与现状一致） */
  bottomPanel: BottomPanelId | null;
  /** 用户否决位：true ⇒ openPanel（ensure）no-op；beginFlow 解除 */
  bottomPanelLocked: boolean;
}

export interface ProjectUiScope {
  byProject: Readonly<Record<string, ProjectUiContext>>;
}

/** 全局偏好（跨项目共享） */
export interface LayoutPreferences {
  placements: Readonly<Record<string, DockPlacement>>;
  viewSizes: Readonly<Record<string, number>>;
  leftSlotSize: number;
}

/** 持久化快照 v7 */
export interface UiSnapshot extends LayoutPreferences, ProjectUiScope {
  /**
   * 「项目首次进入」的初值。缺键（`byProject[id]` 不存在）时用它，**不是**用当前值。
   *
   * 平时等于 `emptyContext()`；v6 迁移后等于 v6 的全局 zones —— 于是老用户不会因为升级
   * 看到一个「全部收起」的空布局。它是偏好类事实（新项目的初始默认），属于全局部分。
   */
  initialContext: ProjectUiContext;
}
```

`leftZoneExpandedBeforeLibrary` 保持 transient（现状即如此），不进 `byProject`。

## 3. Store 组成

```
src/shared/store/uiStateStore.ts     ← 唯一 create() + 唯一 persist()
  ├── ui-slices/layoutSlice.ts       placements / viewSizes / leftSlotSize（全局偏好）
  ├── ui-slices/zoneSlice.ts         byProject[*].zones
  └── ui-slices/bottomSlice.ts       byProject[*].bottomPanel / bottomPanelLocked
src/shared/store/dockStore.ts        ← 无状态 facade（类型收窄为 LayoutSlice & ZoneSlice）
src/shared/store/bottomPanelStore.ts ← 无状态 facade（类型收窄为 BottomSlice）
```

**为什么保留两个 facade 而不是改 43 个 import 点：**

- facade 里**没有状态**，不构成红线 17 的「影子副本」；它是「用 `pub use` re-export 提供明确
  接口」，即架构基本原则 ③ 允许的形态。
- facade 的类型是 `Pick<…>` 收窄，所以 `useBottomPanelStore((s) => s.placements)` **编译不过** ——
  单一职责在 import 边界上仍然成立，不会因为合并容器而让消费侧越界。
- 文件头必须写明「本文件不持有状态，状态在 `uiStateStore.ts`」，防止后来者以为有两个 store。

**持久化：**

```ts
persist(creator, {
  name: 'neeko-dock-layout',      // 沿用（原地升级，用户旧布局不丢）
  version: 7,
  partialize: (s) => ({
    placements: s.placements, viewSizes: s.viewSizes, leftSlotSize: s.leftSlotSize,
    byProject: s.byProject,       // 本项目新增
  }),
  migrate: (persisted, version) => (version < 7 ? migrateFromV6(persisted) : persisted),
  merge: (persisted, current) => ({ ...current, ...sanitizeUiSnapshot(persisted) }),
})
```

## 4. 读取路径（投影 seam）

```ts
// src/shared/ui-scope/types.ts
/** store 中参与投影的全部字段（= 持久化快照 + transient 之外的形状）。 */
export type UiViewState = LayoutPreferences & ProjectUiScope & { initialContext: ProjectUiContext };

// src/shared/ui-scope/scope.ts
/** 兜底链**只有两级**：先该项目真值，再 `initialContext`。禁止第三级「回退当前值」。 */
export function selectContext(state: UiViewState, projectId: ProjectId | null): ProjectUiContext {
  return (projectId && state.byProject[projectId]) || state.initialContext || emptyContext();
}

/** 交给纯 reducer / DockLayout 的单项目投影 —— 纯函数层的唯一输入 */
export function selectDockLayoutState(
  state: UiViewState,
  projectId: ProjectId | null,
): DockLayoutState {
  return { placements: state.placements, zones: selectContext(state, projectId).zones };
}

export function selectBottomPanelOwner(
  state: UiViewState,
  projectId: ProjectId | null,
): BottomPanelId | null {
  return projectId ? selectContext(state, projectId).bottomPanel : null;
}

export function selectBottomPanelLocked(state: UiViewState, projectId: ProjectId | null): boolean {
  return projectId ? selectContext(state, projectId).bottomPanelLocked : false;
}
```

```ts
export function emptyContext(): ProjectUiContext {
  return {
    zones: {
      left:  { expanded: true,  activeView: panelView('projects') },
      right: { expanded: false, activeView: null },
    },
    bottomPanel: null,
    bottomPanelLocked: false,
  };
}
```

> `emptyContext()` 是 R2「缺键 = 默认」**唯一**实现点。禁止在任何调用点写
> `state.byProject[id] ?? <当前值>` —— 那正是症状 1 的形态。护栏测试必须做变异验证
> （把实现改成回退到当前值，A4 必须红）。

消费侧改造（`DockLayout` / `DockZone` / `useSlotFrontTabKind`）：

```ts
// before
const zones = useDockStore((s) => s.zones);
// after
const activeProjectId = useProjectStore((s) => s.activeProjectId);
const layout = useUiStateStore((s) => selectDockLayoutState(s, activeProjectId));
const zones = layout.zones;
```

## 5. 写入路径与「作用域判定」

两个 slice 的项目身份来源**故意不同**，理由必须记住：

| slice | 项目身份来源 | 理由 |
|---|---|---|
| `zoneSlice`（`activateView` / `toggleView` / `setSlotExpanded` / `moveView`） | **解析当前 `activeProjectId`**（store 内部读 `useProjectStore.getState()`） | 全部调用点都作用于当前 UI（`DockBarButton`、键盘快捷键、`useDockBarOpenTab`、`useActivateSession` 在 `activateUnit` **结算后**才调 `activateView`、`lspHoverExtension`、`consoleLinks`…）。若改成显式入参，等于为 0 个真实跨项目场景给 26 个调用点加参数。 |
| `bottomSlice`（`openPanel` / `closePanel` / `togglePanel` / `beginFlow`） | **保留显式 `projectId` 入参** | `taskStore` 的会话属于项目，后台项目跑完的 git / task 会话不能改写别人的槽。 |

**不变量（写进 spec）**：`zoneSlice` 只写「当前项目」的 zones。将来若出现跨项目写 zone 的需求，
必须显式改签名，**不允许**加 `projectId?: ProjectId` 之类的静默降级分支（那种签名会让误用编译通过）。

依赖方向：`uiStateStore → projectStore`（新增）、`uiStateStore → appViewStore`（继承 dockStore 现状）。
`projectStore` 不 import `uiStateStore`，无环。

`bottomSlice` 动作语义：

```ts
openPanel(projectId, id)   // ensure：locked 时 no-op
closePanel(projectId, id)  // 带 id 守卫（现状保留）：不清别的面板；写 locked = true
togglePanel(projectId, id) // 用户翻转：按当前值决定 open/close，并写 locked
beginFlow(projectId, id)   // 新起点：清 locked + 打开。id 守卫同样保留（只在开同 id 时解锁）
```

`beginFlow` 的调用点 —— **完整清单见 `research/repro-symptom2.md`**（含 `get().openPanel()` 切片自调用；
只搜 `useBottomPanelStore.getState().openPanel(` 会漏一半）。逐个显式二选一：

| 调用点 | 语义 |
|---|---|
| **`runner/store/debug/eventsSlice.ts:99`（每条 DAP stdout/stderr 输出）** | **`openPanel`（尊重否决位）← 症状 2 缺陷本体** |
| `runner/exec/launch.ts:154`（`debugTarget`） | `beginFlow` |
| `runner/store/debug/sessionLaunch.ts:106`（`registerSession`） | `beginFlow` |
| `runner/store/debug/sessionLaunch.ts:171`（adapter 缺失） | `beginFlow` |
| `runner/store/debug/sessionSlice.ts:76`（launch 失败） | `beginFlow` |
| `runner/store/debug/sessionSlice.ts:111`（`setPanelError`） | `beginFlow` |
| `runner/store/javaDebugStore.ts:103`（Java 启动失败） | `beginFlow` |
| `features/lsp/hooks/quickFixMenuActions.ts:86`（`View Problem`） | `beginFlow` |
| `shared/store/taskStore.ts:482 / 515 / 546`（runTask：复用 / 重跑 / 新建） | `beginFlow` |
| `shared/store/taskStore.ts:652 / 674`（`openLspLogConsole`） | `beginFlow` |
| `shared/store/taskStore.ts:746 / 767`（git console） | `beginFlow` |

**语义分界线**：`beginFlow` = 用户刚刚发起了一件会产生输出的事；`openPanel` = 系统在回放/同步
已经存在的数据。回放路径（若有）不得抢走用户关掉的面板。

## 6. 生命周期

**prune（R6）** —— 放在组合根，不放 store 模块：`src/app/bootstrap/projectUiScopePrune.ts`

```ts
export function installProjectUiScopePrune(): () => void {
  const prune = () => {
    const live = new Set(useProjectStore.getState().projects.map((p) => p.id));
    const orphans = Object.keys(useUiStateStore.getState().byProject).filter((id) => !live.has(id));
    if (orphans.length) useUiStateStore.getState().dropProjects(orphans);
  };
  prune();
  return useProjectStore.subscribe((s, prev) => { if (s.projects !== prev.projects) prune(); });
}
```

**判据必须是集合差，不能挂在 `dropProjectsFromStore` 上**，理由有二：

1. 项目删除不止一条路径（后端 `remove_project`、`useLocalProjects` 的前端投影同步、
   将来可能的批量清理），挂单点必然漏。
2. **rehydrate 时 `projects` 还是空数组** —— 若 sanitize 里按「不在 projects 里就删」执行，
   会把用户全部项目现场清空。所以 prune 与 sanitize 必须分离：sanitize 只做形状合法性，
   prune 在项目投影加载完后执行。这是本次最容易被写错的一处，必须有测试（A6）。

**webview 显隐（R8 收尾）** —— `useBrowserPanelSession` 保留两个 effect，删掉决策块：

```ts
// 切项目：隐藏上一个项目的 webview；按新项目的 zone 前台决定显示
useEffect(() => {
  const userId = useProjectStore.getState().activeProjectId;
  const front = selectDockLayoutState(useUiStateStore.getState(), userId).zones.right;
  setVisible(front.expanded && front.activeView === BROWSER_VIEW);
}, [activeProjectId]);
```

删除 `decideProjectSwitchDock`（含 `ProjectSwitchDockAction`、`RightSlotSnapshot`）与
`src/features/browser/utils/__tests__/projectSwitchDock.test.ts`。

## 7. 迁移 v6 → v7（广播进 `initialContext`）

```ts
export function migrateFromV6(persisted: unknown): UiSnapshot {
  const saved = isRecord(persisted) ? persisted : {};
  const prefs = sanitizePreferences(saved);                     // placements / viewSizes / leftSlotSize
  const zones = sanitizeZones(saved.zones, prefs.placements);   // 现有 sanitize 的 zones 段
  return {
    ...prefs,
    byProject: {},                                              // v6 没有项目维度 ⇒ 空
    initialContext: { zones, bottomPanel: null, bottomPanelLocked: false },
  };
}
```

**为什么要 `initialContext` 而不是「迁移时逐项目展开」**：`persist.migrate` 在 rehydrate 同步阶段
执行，此时 `projects` 通常还是空数组，无法枚举项目。而把旧值塞进 `byProject` 又需要编一个假
`projectId`（哨兵键 —— `Record<ProjectId, …>` 里的类型违法 + prune 阶段还要交接）。
`initialContext` 是干净的第三步：它是**偏好类**事实（「新项目首次进入长什么样」），
天然属于全局部分，不需要时序交接、不需要假身份、不需要在 prune 里清理。

用户可见效果：老用户升级后，每个项目首次进入看到的仍是升级前那套布局（不丢），
之后各项目独立演化。

**必须测试（A5）**：v6 快照 → `byProject` 为空、`initialContext.zones` = 旧全局 zones、
`placements` / `viewSizes` / `leftSlotSize` 逐字保留；且此时 `selectContext(state, 'anyId')`
返回广播值（不是 `emptyContext()`）。

## 8. 被删代码与净收益

| 删除项 | 理由 |
|---|---|
| `features/browser/utils/projectSwitchDock.ts` + 测试（59 行 + 测试） | zone 前台按项目记忆后，「切项目该不该激活浏览器」问题本身消失 |
| `useBrowserPanelSession` 的 `useProjectStore.subscribe` 决策块（~40 行） | 退化为一个 effect |
| `sanitize` 里「左槽强制 `expanded: true`」的全局特判 | 每项目独立上下文后不再需要（`emptyContext` 已表达） |
| `bottomPanelStore.ts` 的 75 行实现 | 变成 8 行 facade |

## 9. 兼容与回滚

- **向后兼容**：持久化键不变，v6 快照自动迁移；30 + 13 个消费文件里只有 4 个直接读 `zones` 的
  需要改，其余靠 facade 类型收窄保持编译。
- **回滚点**：本任务单 PR。若线上出现视图现场异常，回滚 = revert 单个 commit；风险是用户在
  v7 期间产生的 `byProject` 数据在回滚后被 v6 忽略（无害，布局偏好仍在），再次升级时重新生效。
- **不做**：持久化版本双写（同时维护 v6 与 v7 两份形状）—— 那是两份表示的影子副本，
  且会让 sanitize 长出分支。单版本 + 单向迁移是唯一形态。

## 10. 明确不纳入

- `appViewStore`（library / tasks / settings，12 消费者）仍全局单值。`settings` / `library`
  明显是全局的，只有 `tasks` 更像项目级 —— 语义不同，单独立项，避免本次边界糊掉。
- 浏览器面板状态（`browserStore`）、编辑器 tab（`editorStore`）：已经是项目级，不动。
