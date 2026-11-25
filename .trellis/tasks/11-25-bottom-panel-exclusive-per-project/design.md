# 设计：底部固定面板单槽占用 + 按项目记忆

## 1. 问题本质

「哪个底部面板可见」当前被表示为 **3 个互相独立的全局布尔**：

```
taskStore.consolePanelOpen    ┐
debugStore.panelOpen          ├─ 三个独立写点，互斥靠运行时补偿
lspStore.problemsPanelOpen    ┘
```

两条缺陷都是这个表示的必然后果：

- **可叠加**：三个布尔没有共同的「槽位」概念，互斥只能靠「打开 A 时顺手关 B」的补偿调用
  （`bottomPanelExclusive.ts` 的注册 closer），而补偿只覆盖了 console↔debug 两条边，
  Problems 一条边都没接。
- **跨项目泄漏**：布尔没有项目维度。数据侧早已按项目分槽（`consoleSessions[].projectId`、
  `diagnosticsByProject[projectPath]`、`sessionsById[].info.projectId`），可见性却是全局单值，
  于是切项目后「别人的开合状态」被继承，出现空面板展开。

判据（`.trellis/spec/frontend/state-management.md`「同一事实只有一个表示」）：**槽位占用**
是同一份事实的三个分身 —— 必须收敛成一个「当前占用者」。

## 2. 新的唯一表示

新增 `src/shared/store/bottomPanelStore.ts`（跨 task / runner / lsp / status-bar 四域共享，
因此归 `shared/store/`）：

```ts
export type BottomPanelId = 'task-console' | 'debug' | 'problems';

interface BottomPanelStoreState {
  /** projectId → 当前占用底部槽的面板；**缺省 = 全部收起**（不写 `null` 条目）。 */
  ownerByProject: Record<string, BottomPanelId>;
  /** 确保态：把该项目的槽位交给 `id`（其它面板自动让位 —— 结构上不可能并存）。 */
  openPanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /** 只在当前占用者就是 `id` 时清空（关别人的面板是 no-op）。 */
  closePanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /** 翻转态：仅绑定用户显式动作（状态栏 item / 面板关闭按钮）。 */
  togglePanel: (projectId: ProjectId, id: BottomPanelId) => void;
}

/** 当前项目占用的面板（无项目 = null）。 */
export function useBottomPanelOwner(projectId: ProjectId | null): BottomPanelId | null;
```

**互斥由结构保证**：`Record<projectId, BottomPanelId>` 的值域只有一个元素，
「两个面板同时可见」在新表示下**不可表达**。补偿式 closer 机制随之删除。

**项目记忆由键保证**：`ownerByProject[projectId]`。切项目 = 换键读取，天然不会串。

### 2.1 确保态 vs 翻转态（`state-management.md` §14）

- `openPanel` = 确保（幂等，目标态 = 参数态）：命令式流程（跑任务 / Debug 启动 / DAP 输出 /
  `View Problem`）一律用它，重复触发是 no-op。
- `togglePanel` = 翻转：只允许状态栏 item 与面板关闭按钮使用。
- `closePanel` 带 `id` 守卫：关一个不是当前占用者的面板必须 no-op，否则「先开 A 再关 B」
  会误清 A（补偿机制的经典翻车）。

## 3. 所有权与依赖方向

```
shared/store/bottomPanelStore.ts        ← 唯一表示（纯 Map，不 import 任何 feature store）
        ↑
feature stores（taskStore / debugStore）与 lsp 域组件  ← 只调用 open/close/toggle
        ↑
app/panels/PanelHost.tsx                ← 唯一渲染闸门（按 owner 决定渲染哪一个）
status-bar items                        ← 高亮态与点击入口
```

`bottomPanelStore` **不 import `projectStore`**：它不知道「当前项目」，只接受 `projectId`。
这样它是纯 Map，单测无需 mock 项目层；「当前项目」的解析留在消费侧（PanelHost / status bar
item 已经订阅 `activeProjectId`）。

### 3.1 项目身份用 `ProjectId`，不用 `projectPath`

- console / debug 的数据归属键本来就是 `ProjectId`。
- problems 的诊断按 `projectPath` 分槽，但**可见性是项目级**：`viewProblemAt(ctx)` 拿到的
  `ctx.projectPath` 需经 `projectStore` 反查 `ProjectId`（新增 selector
  `selectProjectIdByPath(state, path)`，读 `projects[].path`，属于派生读，不是副本）。

## 4. 三个消费方的改造

### 4.1 `taskStore`（`src/shared/store/taskStore.ts`）

| 旧 | 新 |
| --- | --- |
| `consolePanelOpen: boolean` 字段 | 删除 |
| `setConsolePanelOpen(open)` / `toggleConsolePanel()` | 删除；调用方改用 `openPanel(projectId, 'task-console')` / `togglePanel(...)` |
| `set` 包装里的 `exclusiveOpenTaskConsole()` | 删除（槽位互斥已结构化） |
| `registerTaskConsoleCloser(...)`（模块尾） | 删除 |

7 处 `set({ consolePanelOpen: true, ... })` 逐个改为**同一 `set` 内不含可见性**，另起一行
`openPanel(projectId, 'task-console')`（都是命令式流程，projectId 在各自作用域内已可得）：
`runTask` × 3、`openLspLogConsole` × 2、`openGitConsole` × 2。

`closeConsoleSession(id)`：`consolePanelOpen: next.length > 0 ? … : false` 改为
**按项目**判定 —— 该项目已无会话时 `closePanel(projectId, 'task-console')`（旧实现数的是
全局会话数，跨项目会话会让面板留着；新语义见 PRD AC5）。

### 4.2 `debugStore`（`src/features/runner/store/debug/`）

| 旧 | 新 |
| --- | --- |
| `panelOpen: boolean`（`panelSlice`） | 删除；`panelTab` 保留（面板内部页签，不属槽位语义） |
| `setPanelOpen` / `openPanel(tab)` / `togglePanel()` | 改为带 `projectId` 的显式参数，内部写 `bottomPanelStore` |
| `withExclusiveDebugPanel` 中间件（`debug/middleware.ts`） | 删除（不变式已由槽位结构保证） |
| `registerDebugPanelCloser(...)`（`debugStore.ts` 尾） | 删除 |
| `sessionFailurePatch`（`debug/shared.ts`，全仓无调用点） | 删除（dead code，不留迁移负担） |

自动打开点（全部有 `projectId` 在手）改为 `openPanel(projectId, 'debug')`：
`sessionLaunch.ts` × 2、`sessionSlice.ts` × 2、`eventsSlice.ts` × 1、`javaDebugStore.ts` × 1、
`exec/launch.ts` × 1。

`eventsSlice` 的 DAP 输出到达用 `record.info.projectId`（后台项目的输出应记到**它自己**的槽位，
不污染当前视图）。

### 4.3 `lspStore`（`src/features/lsp/store/lspStore.ts`）

删除 `problemsPanelOpen` / `setProblemsPanelOpen` / `toggleProblemsPanel`（含接口声明、初值与实现）。
调用方改造：`ProblemsPanel`（可见性 + 关闭按钮）、`ProblemsItem`（高亮 + toggle）、
`quickFixMenuActions.viewProblemAt`（确保态 open）。

### 4.4 渲染闸门 `src/app/panels/PanelHost.tsx`

`fixedPanelRegistry[].id` 类型收窄为 `BottomPanelId`（现有三值恰好吻合），PanelHost 对
`placement === 'bottom'` 只渲染 `owner === id` 的那一项：

```tsx
const owner = useBottomPanelOwner(activeProjectId);
const panels = fixedPanelRegistry.filter(
  (p) => p.placement === placement && (placement !== 'bottom' || p.id === owner),
);
```

于是**同一时刻最多挂载一个底部面板**：三个面板组件里的 `if (!panelOpen) return null`
随之删除（可见性不再是组件自己的知识，挂载即可见）。副作用是懒加载/懒订阅成本也降了 ——
未占用的面板根本不 mount。

`registry.test.ts` 的「id 唯一」守卫保留；`PanelHost.test.tsx` 增补互斥渲染断言。

### 4.5 面板组件内的连带清理

| 位置 | 改动 |
| --- | --- |
| `TaskConsolePanel` | 删 `panelOpen` 订阅与 early return；LSP 日志轮询条件 `!panelOpen \|\| …` → `!active \|\| …`；关闭按钮 → `closePanel(projectId, 'task-console')` |
| `DebugPanel` | 删 `panelOpen` 订阅与 early return；`useDebugPanelShortcuts({ enabled: panelOpen && !!session })` → `{ enabled: !!session }`（挂载即可见）；关闭按钮 → `closePanel(projectId, 'debug')` |
| `ProblemsPanel` | 删 `panelOpen` 订阅与 early return；关闭按钮 → `closePanel(projectId, 'problems')` |
| `status-bar/items/{Console,Debug,Problems}Item` | 高亮态与点击改为读/写槽位（`owner === '<id>'` / `togglePanel`） |

## 5. 生命周期

- **不持久化**：`ownerByProject` 只在内存，重启后全部收起（与现状一致）。
- **项目移除**：不主动清 `ownerByProject` 条目。被移除的 projectId 不会再成为 active，
  条目不可达、无行为影响；主动清理需要额外接线（`useLocalProjects.handleRemoveProject`）
  却换不来可观测收益 —— YAGNI，写在此处备查。
- **没有激活项目**：`PanelHost` 拿到 `null` owner → 底部区域为空（当前也无项目可渲染）。

## 6. 兼容性与风险

| 风险 | 处置 |
| --- | --- |
| 后台项目的自动打开污染当前视图 | 显式传 `projectId`，写入**发起方**项目的槽位（PRD R2/R3） |
| `closePanel` 误清别人的面板 | `id` 守卫 + 单测覆盖「先开 A 再关 B」 |
| 测试夹具大面积引用旧字段 | 全仓 grep 三个旧字段与 `bottomPanelExclusive`，逐文件改；`vi.mock` 里的 `registerXCloser` 一并删 |
| 面板「挂载即可见」后少一层防御 | 无需防御：不可见 = 不 mount 是更强的不变式；`PanelHost` 的过滤是唯一闸门 |
| 结构护栏 | `src/features/runner/__tests__/architecture.test.ts` 已有「跨 feature 直导 debug 切片」检查，新增依赖方向（feature → shared/store）不越线 |

## 7. 不在本轮范围

- `debugStore.panelTab`（面板内页签）不迁移到槽位语义。
- 底部面板高度持久化（`neeko.*.panelHeight`）不动。
- 不引入「dock 式多面板并排」能力 —— PRD 明确要单槽互斥。
