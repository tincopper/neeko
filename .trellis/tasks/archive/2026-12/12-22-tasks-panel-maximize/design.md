# 技术设计：Tasks 面板铺满中心区

## 1. 设计结论

把「铺满中心区」建模为 AppCenter 现有 `tasksOwnsCenter` 几何决策的一个用户偏好分支：

```ts
const tasksOwnsCenter = tasksActive && (tasksMaximized || !hasRealContent);
```

- `!hasRealContent`：既有的自动全宽行为，保持不变。
- `tasksMaximized`：用户通过 Tasks header 按钮选择的全局持久偏好。
- 两者都走同一条「隐藏分栏 + 独占中心挂载点」路径，不新增第二种全宽几何。

当 `tasksOwnsCenter === true` 时，分栏右格不再挂载 Tasks；独占中心挂载点负责唯一的 Tasks 实例，避免两个 TasksPanel 同时订阅数据和快捷键。

## 2. 状态边界与存储

### 2.1 状态所有者

铺满状态同时被 `AppCenter`（几何）与 `TasksPanelHeader`（交互入口）消费，属于跨层的机器级 UI 偏好。实现分三层（**重构后**的形状，与 `useGithubProviderPreference` 共用同一套原语）：

| 层 | 落点 | 职责 |
| --- | --- | --- |
| 存储访问 | `src/shared/utils/preferenceStorage.ts` | `PreferenceStorage` + `localStorageOrNull()`（全仓唯一入口） |
| 读写 | `src/shared/utils/booleanPreference.ts` | `createBooleanPreference(key)`：严格 `'true'` 解析 + 容错读/写 |
| 订阅 | `src/shared/hooks/useBooleanPreference.ts` | `createBooleanPreferenceHook(preference)`：listener 集合 + 内存快照 + `storage` 事件 |
| 本域实例 | `src/shared/hooks/useTasksMaximizedPreference.ts` | key `neeko.work-items.maximized` + 对外字段名 `maximized` / `setMaximized` |

> **历史**：初版把 key/读写单独放一个 `tasksMaximizedPreference.ts`，与 `workItemsProviderPreference.ts` 形成两份逐行相同的 parse/read/write，`useGithubProviderPreference` 与 `useTasksMaximizedPreference` 也是两份逐行相同的订阅代码，`localStorageOrNull` 更被 re-export 成三条路径。重构后收敛为上面的四层，两个偏好都成了同一工厂的实例。

选择「共享 preference 原语」而不是新增 Zustand store 的原因：

1. 它是一个跨层机器偏好，形状与 `useGithubProviderPreference` 完全相同；
2. `localStorage` 读写可以对隐私模式、配额和损坏值统一静默处理；setter 先更新共享内存快照，再尽力写入 storage，因此写入失败时当前会话的铺满/还原交互仍可用，重启后才回落分栏态；
3. `AppCenter` 与 work-items feature 之间不需要跨层深导入；
4. 不把 Tasks 布局偏好混入 `appViewStore` 的中心路由事实，也不改已有 `uiStateStore` 的 v7 快照、sanitize、迁移链。

缺失、非法、读取异常或 storage 不可用时回落 `false`（分栏态）。实现不得维护 `hasRealContent` 的镜像；该事实仍只来自 `useWorkspaceContentState()`。

### 2.2 数据流

```text
useTasksMaximizedPreference()
              │
              └── AppCenter：决定 tasksOwnsCenter，并把 maximized/canMaximize/toggle
                              经 TasksCenter → TasksPanelWrapper → TasksPanel
                              传给 TasksPanelHeader
```

`AppCenter` 是 preference 的唯一写入调用点，并通过 `useCallback` 暴露稳定的 toggle 回调；wrapper 继续只做跨域接线，feature 组件不读取 `AppCenter` 或 `useWorkspaceContentState` 的内部实现。

## 3. AppCenter 几何改造

分栏右格条件由 `tasksActive && hasRealContent` 改为**四态矩阵**，实现住在
`src/app/components/centerGeometry.ts` 的 `centerGeometryOf()`（唯一表达点）：

```ts
const { maximized: tasksMaximized, setMaximized: setTasksMaximized } = useTasksMaximizedPreference();
const { tasksOwnsCenter, tasksInSplit, canMaximizeTasks } = centerGeometryOf({
  tasksActive,
  hasRealContent,
  tasksMaximized,
});
```

> **历史**：初版把 `tasksOwnsCenter` / `tasksInSplit` 写成 `AppCenter` 里两条裸布尔，
> 「铺满时分栏格必须不挂载」这条不变量只存在于注释里。重构后收成纯函数，由
> `centerGeometry.test.ts` 逐组合钉住（含「8 种组合里两者永不共存」的穷举断言）。

渲染规则：

| `tasksActive` | `hasRealContent` | `maximized` | 分栏右格 | 独占中心 Tasks |
| --- | --- | --- | --- | --- |
| false | 任意 | 任意 | 不渲染 | 不渲染 |
| true | false | false/true | 不渲染 | 渲染 |
| true | true | false | 渲染 | 不渲染 |
| true | true | true | 不渲染 | 渲染 |

- 分栏外层的 `hidden` 判据使用 `tasksOwnsCenter`，保留 ProjectView DOM 挂载。
- 分栏右格使用 `tasksInSplit`，确保铺满时不会同时挂载第二个 TasksPanel。
- 独占中心挂载点使用 `tasksOwnsCenter`。
- `center-area` 的尺寸链、内缩、背景和左/右 dock 行为不改。
- `CENTER_PANEL_IDS`、`usePersistedSplit(SPLIT_ID, CENTER_PANEL_IDS)` 和已有 layout storage 不改，因此还原时恢复此前保存的中心分栏比例。

铺满/还原会使 Tasks 在两个挂载点之间重挂。这与已有 `hasRealContent` 翻转行为一致，且选中项由 `workItemsStore` 保存、视图偏好由 localStorage 保存；本任务不扩大状态镜像来保留搜索词。

## 4. Header 接线

新增 props 通过现有 wrapper 链路显式传递。**重构后**这四个文件共用同一个接口
`TasksLayoutProps`（`features/work-items/types.ts`），不再各抄一份：

```ts
// features/work-items/types.ts
export interface TasksLayoutProps {
  maximized?: boolean;
  canMaximize?: boolean;
  onToggleMaximize?: () => void;
}

interface TasksPanelHeaderProps extends TasksLayoutProps { /* … */ }
```

- `canMaximize` 由 `centerGeometryOf().canMaximizeTasks` 注入，禁止 feature 自己重算中心内容态。
- `TasksPanelHeader` 在 identity 区的 `Tasks` / `Work items` 旁边条件渲染按钮。
- wrapper/feature 边界的 `onToggleMaximize` 可选（使无中心区 props 的注册表/测试挂载不出现死按钮）；AppCenter 生产接线始终注入稳定 handler。`canMaximize === false` 或 handler 缺失时不渲染按钮。
- `maximized === false`：`Maximize2`，accessible name/title 为 `Fill the center area`。
- `maximized === true`：`Minimize2`，accessible name/title 为 `Restore split view`。
- 图标按钮走共享原语 `src/ui/IconButton.tsx`（`size="md"`）；不增加 header 背景、边框或新的岛屿外壳。
- 本任务不重排 header；按钮按已确认方案放在 identity 区，头部整体密度问题留在后续 UI 任务。

## 5. 兼容性与风险

### 风险：铺满切换导致 Tasks 重挂

这是当前中心布局在 `hasRealContent` 翻转时已经存在的行为。通过 `workItemsStore.selectedIdByProject`、view preference 和中心分栏持久化保证关键状态不丢。验收需要明确只挂载一个 TasksPanel。

### 风险：持久化偏好导致旧用户首次进入行为变化

新 key 缺失时默认 `false`，所以旧用户保持现有分栏行为；只有用户主动点击后才写入 `true`。

### 风险：storage 不可用

Preference 的读写与 `storage` 事件订阅必须对隐私模式、配额和损坏值安全回落，不把异常传播到 AppCenter 或 Tasks 面板渲染。读/写失败时当前会话仍以共享内存快照响应交互；若值无法持久化，应用重启后回落分栏态。

### 回滚

回滚只需移除 `centerGeometryOf` 的调用与 `tasksInSplit` 条件、header props 与 `useTasksMaximizedPreference`；默认 `tasksOwnsCenter = tasksActive && !hasRealContent` 即恢复现状。新增 localStorage key 不影响旧版本。共享原语（`preferenceStorage` / `booleanPreference` / `useBooleanPreference` / `ui/IconButton`）是通用层，回滚本任务时应当保留。
