# 按项目隔离窗口视图状态（zone 前台 / 底部面板 / 用户否决位）

## Goal

窗口壳（右侧 dock 的前台视图与展开态、底部固定面板占用、以及「用户已关掉它」这个事实）
必须属于**项目**的工作现场，而不是全局单值。切项目 = 换键读取，上一个项目的视图现场
不继承、不覆盖，也不因为命令式数据流而自己弹回来。

## Background

两个用户可复现的症状，根因是同一个：视图状态被混在同一个作用域里，而它其实有两种语义。

**症状 1：右栏前台跨项目串台。**
A 项目打开 Files；B 项目打开的是 AgentChat（`tabKind:agent-chat`，住在 `tabHost:right`）。
切到 B，看到的却是 Files。

- 病灶：`src/shared/store/dockStore.ts` 的 `zones` 是**单个对象**，持久化在全局键
  `neeko-dock-layout`（version 6）。`zones.right.activeView = panelView('files')` 是全局唯一值，
  切项目没有任何代码按项目换键。
- 对照：tab 内容已经按项目隔离（`src/shared/store/editorStore.ts` 的
  `tabs: Record<projectId, ProjectTabs>`）。**tab 隔离了、zone 前台没隔离**，这是唯一的不一致点。
- 连带债务：`src/features/browser/utils/projectSwitchDock.ts`（59 行 + 测试）与
  `useBrowserPanelSession` 里的 `useProjectStore.subscribe` 编排块，本质上是在为
  「zone 前台没有项目维度」打补丁 —— 每项目自己记住前台后，这个决策**问题本身消失**。

**症状 2：用户关掉的面板自己回来。**
B 项目打开 Debug 面板，用户手动关闭；切到 A；切回 B —— Debug 面板又打开了。Console 同族。

- 现状：`src/shared/store/bottomPanelStore.ts` 已经按项目键控（`ownerByProject`，commit `9c42812a`），
  但没有**用户否决位**。`openPanel` 是「确保态」语义，被命令式流程直接调用：
  `src/features/runner/exec/launch.ts:154`（debugTarget）、`src/shared/store/taskStore.ts` ×7
  （runTask / LSP 日志 / git console）。用户关闭与流程打开的写的是同一格，谁后写谁赢。
- 另一个缺口：`ownerByProject` 不持久化，重启即空。

**作用域盘点（改动前的四份表示）**

| 状态 | 位置 | 实际作用域 | 判定 |
|---|---|---|---|
| `placements` / `viewSizes` / `leftSlotSize` | `dockStore` 持久化 | 全局 | ✅ 正确（用户偏好，跨项目共享） |
| `zones.{expanded, activeView}` | `dockStore` 持久化 | 全局 | ❌ 应为项目级 → 症状 1 |
| `ownerByProject` | `bottomPanelStore` 内存 | 项目级 | ⚠️ 维度对，但无否决位、不持久化 → 症状 2 |
| `tabs` | `editorStore` 项目键 | 项目级 | ✅ 正确基线 |

## Requirements

**R1 · 右栏前台按项目记忆。**
zone 的 `expanded` 与 `activeView` 按 `projectId` 分槽。A 项目在 Files、B 项目在 AgentChat 宿主，
来回切换各自恢复原样。

**R2 · 缺键 = 默认，不是继承。**
项目从未被打开过（`byProject` 无该键）时，视图现场取 `emptyContext()`：
left = `projects` + 展开，right = 收起。**禁止**用「当前值」当新项目的初值 —— 那正是症状 1。

**R3 · 底部面板占用按项目记忆并持久化。**
`bottomPanel` 随 `byProject` 一起进持久化快照，重启后恢复。

**R4 · 用户否决位（intent precedence）。**
每个项目有 `bottomPanelLocked: boolean`。

- 用户显式动作 `togglePanel` / `closePanel`：写占用并置 `locked`（关闭 → true，打开 → false）。
- 命令式流程 `openPanel`（ensure 语义）：`locked === true` 时**no-op**。
- 新起点 `beginFlow`：清 `locked` 并打开。本次认定的新起点（用户已确认「上述提到的都算」）：
  - 新建 `runTask`（新 tab / 重跑）
  - `debugTarget` 启动（`launch.ts`）
  - `View Problem`（`quickFixMenuActions.ts`）
  - 同族的用户直接点击入口：`openLspLogConsole`、git console 启动

**R5 · 收拢为单一状态容器。**
布局偏好、项目视图现场、底部占用三者在**同一个 store 实例、同一份持久化快照、同一个
sanitize/migrate/prune 入口**。用 slice 拆分守单一职责（形态参照既有
`src/features/runner/store/debug/`），不合并成一个 god 对象。

**R6 · 项目删除时 prune。**
`byProject` 中不再对应任何现存项目的条目必须被清除（含持久化）。判据是**集合差**
（`byProject` 的键 ∖ `projects[].id`），不是挂在某个具体函数上 —— 任何删除路径都要覆盖。

**R7 · 持久化原地迁移（v6 → v7）。**
沿用持久化键 `neeko-dock-layout`。旧快照里的单个 `zones` **广播**成所有现存项目的初值，
用户既有布局不回退、不丢失。

**R8 · 视图决策债务清理。**
删除 `features/browser/utils/projectSwitchDock.ts` 及其测试；`useBrowserPanelSession` 中
「切项目该不该激活浏览器」的决策块退化为「按当前项目 zone 前台决定原生 webview 显隐」。

## Constraints

- 纯前端任务，不动 `src-tauri/**`。
- `src/shared/dock/types.ts` 的 `DockLayoutState`（`{ placements, zones }`）与纯 reducer
  （`applyToggle` / `applyMove` / `applyActivate` / `isZoneRenderable` / `zoneFrontView`）
  **零改动**：它是「单项目投影」的形状，本次只在其上增加投影函数 `selectDockLayoutState(state, projectId)`。
- action / selector 的**项目身份来源**必须显式声明：
  - `bottomSlice` 保留显式 `projectId` 入参（`taskStore` 有后台项目的会话，不能改写别人的槽）；
  - `zoneSlice` 解析当前 `activeProjectId`（全部调用点都作用于当前 UI，见 design.md「作用域判定」）。
- 遵守红线 17（禁止影子副本）：不新增「当前项目的 zones 副本」这类镜像状态，一律经投影函数读。
- 不纳入本次：`appViewStore`（library / tasks / settings，12 消费者）仍是全局单值，单独立项。

## Acceptance Criteria

- [ ] **A1（症状 1 根治）** 单测：A 项目 `activeView = files`；切到从未打开过的 B →
  B 的右栏 = 默认（收起）；B 打开 agent-chat 宿主并前置 → 切 A → 切回 B → B 的右栏前台仍是
  `tabHost:right`，且 A 的右栏前台仍是 `files`（互不覆盖）。
- [ ] **A2（症状 2 根治）** 单测：B 项目 `beginFlow('debug')` → 用户 `closePanel` →
  `openPanel(B,'debug')` 不重开；切 A → 切回 B → 底部仍无面板。
- [ ] **A3（新起点可解锁）** 单测：A2 之后 `beginFlow(B,'debug')` → 面板打开。
- [ ] **A4（缺键 = 默认）** 单测：`emptyContext()` 的 left/right 值符合 R2；切到新项目时
  `selectDockLayoutState` 不返回上一个项目的 zones（变异验证：若实现改为「沿用当前值」该测试必须红）。
- [ ] **A5（迁移）** 单测：喂 v6 形状快照（全局 `zones` + `placements`）→ 每个现存项目拿到
  同一份 zones 初值；`placements` / `viewSizes` / `leftSlotSize` 逐字保留。
- [ ] **A6（prune）** 单测：`projects` 从 `[A,B]` 变为 `[A]` 后，`byProject.B` 消失、`byProject.A` 保留。
- [ ] **A7（持久化）** 单测：`partialize` 输出含 `byProject`；`sanitize` 丢弃非法 `bottomPanel` /
  `locked` 非布尔 / 非法 slot 键，非法输入不抛异常。
- [ ] **A8（债务清理）** `projectSwitchDock.ts` 及其测试文件被删除，全仓无残留 import。
- [ ] **A9（回归）** 浏览器原生 webview 仍按项目正确 show/hide；`pnpm check:quick` 绿。

## Notes

- 症状 2 的**具体触发调用栈**尚未锁定（现有代码里 debug 的 ensure 只有 `launch.ts` 一处，
  理论上不足以解释「切回来就重开」）。implement.md 第 0 步要求先补一次带证据的复现记录；
  若实测触发点与假设不同，只调整 R4 的调用点分类，不调整机制本身。
- 关键判断（用户已拍板）：作用域粒度 `projectId`（不是 `workspaceKey`）；`byProject` 持久化；
  三个起点均视为新起点；收拢为一个容器。
