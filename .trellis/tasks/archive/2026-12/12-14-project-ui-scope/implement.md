# 执行计划：按项目隔离窗口视图状态

> TDD 强制：每一步先写失败测试并确认 Red，再实现。**不要**先改实现再补测试。
> 检查频率遵守 AGENTS.md：开发中只跑**单个**测试文件观察红绿，
> 收尾时跑**一次** `pnpm check:quick`。不要跑 `pnpm check`。

---

## Step 0 · 锁定症状 2 的真实触发调用栈 —— ✅ **已完成（静态锁定）**

结论已写入 `research/repro-symptom2.md`（无需真机复现，原计划的临时 `console.trace` 取消）：

- 缺陷本体：`src/features/runner/store/debug/eventsSlice.ts:99` —— **每条 DAP stdout/stderr**
  都会 `get().openPanel(owner, 'console')`，把该会话所属项目的底部槽位重新写回 `'debug'`，
  覆盖用户此前的关闭。这与「切走时 `stopSilent` 仍在吐输出 → 切回时面板已开」的时序完全吻合。
- 只剩这一处降级为 `openPanel`（尊重否决位）；其余 14 处全部 `beginFlow`（完整清单见 research 文件）。
- **陷阱记录**：只搜 `useBottomPanelStore.getState().openPanel(` 会漏掉 debug store 里的
  `get().openPanel(...)` 切片自调用（6 处）。分类时以 research 文件为清单。

**往下直接进 Step 1。**

---

## Step 1 · 领域层（纯函数，无 React / 无 zustand）

新建 `src/shared/ui-scope/`：`types.ts` / `context.ts` / `scope.ts` / `index.ts`。

- [ ] **Red**：`__tests__/scope.test.ts`
  - `emptyContext()` 值符合 R2（left = projects + expanded，right = 收起）
  - `selectContext`：有项目真值 → 返真值；无真值 → 返 `initialContext`；两者皆无 → `emptyContext()`
  - `selectContext` **不得**返回其它项目的 zones（A4）
  - `selectDockLayoutState` 返回 `{ placements, zones }` 且 zones 来自该项目
  - `selectBottomPanelOwner` / `selectBottomPanelLocked`：`projectId === null` → `null` / `false`
- [ ] **变异验证**：把 `selectContext` 改成 `?? <当前值>` 形态，A4 必须变红；确认后改回。
- [ ] **Green**：实现三个模块。
- [ ] 确认 `src/shared/ui-scope/` 不 import `zustand` / `react` / `shared/store/*`
  （它必须能被 store 依赖而不反向依赖）。

**验证**：`pnpm vitest related src/shared/ui-scope/scope.ts`

---

## Step 2 · 收拢 store：单实例 + 三 slice + facade

新建 `src/shared/store/uiStateStore.ts` 与 `src/shared/store/ui-slices/{layoutSlice,zoneSlice,bottomSlice}.ts`。

- [ ] **Red**：`src/shared/store/__tests__/uiStateStore.test.ts`
  - **A5 迁移**：`migrateFromV6(v6快照)` → `byProject` 为空、`initialContext.zones` = 旧全局 zones、
    `placements` / `viewSizes` / `leftSlotSize` 逐字保留；`selectContext(state,'anyId')` 返广播值。
  - **A7 持久化**：`partialize` 含 `byProject` 与 `initialContext`，**不含** `leftZoneExpandedBeforeLibrary`；
    `sanitizeUiSnapshot` 对 `bottomPanel: 'nonsense'` / `locked: 'yes'` / 非法 slot 键 / 非对象输入
    一律折成合法值且不抛异常。
  - **A1 zone 隔离**：`activateView` 后 A 的 zones 变、B 的 zones 不变（切回不变形）。
  - **A2/A3 否决位**：见 Step 3。
- [ ] **Green**：从 `dockStore.ts` 搬 `layoutSlice` + `zoneSlice`（`sanitize` / `migrateFromV5` /
  `normalizeOrders` / `onBarOf` 等既有帮助函数**原样搬**，不重写），新增 `initialContext` 与 `byProject`。
- [ ] `zoneSlice` 的项目身份：store 内部 `useProjectStore.getState().activeProjectId`。
  文件头注释写明 design §5 的不变量（只写当前项目；将来跨项目写必须改签名）。
- [ ] `dockStore.ts` → facade：
  ```ts
  /** 无状态：状态在 `uiStateStore.ts`。类型收窄为 LayoutSlice & ZoneSlice（越界编译不过）。 */
  export const useDockStore = useUiStateStore as unknown as UseBoundStore<StoreApi<DockSlice>>;
  ```
- [ ] `bottomPanelStore.ts` → facade（同上，收窄为 `BottomSlice`），保留 `selectBottomPanelOwner`
  的导出签名以免 13 个消费点全改。

**验证**：`pnpm vitest related src/shared/store/uiStateStore.ts`
**门禁**：`pnpm tsc --noEmit` 必须只报「预期内的 4 处 `s.zones` 越界」（Step 5 修），不得有其它错误。
**回滚点**：本步结束打一个 commit（`refactor(store): 收拢窗口视图状态为单容器`），后续步骤可独立回滚。

---

## Step 3 · bottomSlice 语义（否决位）

- [ ] **Red**（先于实现）：
  - A2：`beginFlow(B,'debug')` → `closePanel(B,'debug')` → `openPanel(B,'debug')` **不重开**
  - A2 续：`selectBottomPanelOwner(state, 'A')` 不受影响（close 的 id 守卫未被破坏）
  - A3：接 A2，`beginFlow(B,'debug')` → 打开且 `locked === false`
  - 用户主动 `togglePanel` 打开 → `locked === false`；再 toggle → 关闭且 `locked === true`
  - `closePanel(B,'problems')` 在 owner 是 `debug` 时**不清** `debug`（既有守卫不许退化）
- [ ] **Green**：在现有 `openPanel` / `closePanel` / `togglePanel` 上加 `locked` 读写；新增 `beginFlow`。
- [ ] `beginFlow` 语义：清 `locked` + 打开。**保留 id 守卫**（只在开同 id 时解锁，避免
  「beginFlow(problems) 顺手解锁 debug」）。

**验证**：`pnpm vitest related src/shared/store/bottomPanelStore.ts`

---

## Step 4 · 调用点分类改造

清单以 `research/repro-symptom2.md` 为准（**15 处**，含 `get().openPanel(...)` 自调用）。
只做**一处**降级，其余保持打开语义（改为 `beginFlow`）：

- [ ] **`src/features/runner/store/debug/eventsSlice.ts:99` → `openPanel`**（症状 2 缺陷本体）
- [ ] `src/features/runner/exec/launch.ts:154` → `beginFlow`
- [ ] `src/features/runner/store/debug/sessionLaunch.ts:106` / `:171` → `beginFlow`
- [ ] `src/features/runner/store/debug/sessionSlice.ts:76` / `:111` → `beginFlow`
- [ ] `src/features/runner/store/javaDebugStore.ts:103` → `beginFlow`（**容易漏**：Java 复用同一切片）
- [ ] `src/features/lsp/hooks/quickFixMenuActions.ts:86`（`View Problem`）→ `beginFlow`
- [ ] `src/shared/store/taskStore.ts:482 / 515 / 546`（runTask）→ `beginFlow`
- [ ] `src/shared/store/taskStore.ts:652 / 674`（`openLspLogConsole`）→ `beginFlow`
- [ ] `src/shared/store/taskStore.ts:746 / 767`（git console）→ `beginFlow`

**必须新增的回归测试（`eventsSlice` 层）**：

- [ ] 「DAP stdout 到达时，若该项目已 `locked`，底部槽位不被重新占用」——
  撤销修复（把 `openPanel` 改回 `beginFlow`）该用例必须红。
- [ ] 正向：「无 locked 且从未打开过」时，输出到达仍会打开面板（保持既有可观测行为，
  避免把缺陷修成「永远不开」）。

**验证**：`pnpm vitest related src/features/runner/store/debug/eventsSlice.ts src/shared/store/taskStore.ts`
**门禁**：`rg "\.openPanel\(" --include=*.ts --include=*.tsx src/ | grep -v __tests__`
逐个对照 design §5 表核对，不允许出现表外调用点。

---

## Step 5 · 消费侧投影改造（4 个直接读 `zones` 的文件）

- [ ] `src/layout/dock-layout/DockLayout.tsx`：`zones` → `selectDockLayoutState(s, activeProjectId).zones`
- [ ] `src/layout/dock-layout/DockZone.tsx`：同上（注意它自己 `useDockStore((s) => s.zones)` 再取 `zones[zoneId]`）
- [ ] `src/app/hooks/useSlotFrontTabKind.ts`:同上
- [ ] `src/features/browser/hooks/useBrowserPanelSession.ts`：Step 7 一并处理
- [ ] **禁止**在消费侧写 `s.byProject[id] ?? …` 兜底 —— 一律走 `selectContext` / `selectDockLayoutState`（红线 17）。

**验证**：`pnpm tsc --noEmit` 归零；`pnpm vitest related src/layout/dock-layout/DockLayout.tsx`

---

## Step 6 · prune 接线（R6）

- [ ] **Red**：`src/app/bootstrap/__tests__/projectUiScopePrune.test.ts`
  - `projects [A,B]` → `[A]` ⇒ `byProject.B` 消失、`byProject.A` 保留
  - rehydrate 时序：`projects` 为空时 prune **不得**清任何 `byProject` 条目（这是最易写错的一处）
- [ ] **Green**：`src/app/bootstrap/projectUiScopePrune.ts`（设计见 design §6），
  在组合根 `src/app/`（与 `configProjection.ts` 同一处装配）调用一次并返回 unsub。
- [ ] 判据必须是**集合差**，不得挂在 `dropProjectsFromStore` 单点上（design §6 两条理由）。

**验证**：`pnpm vitest related src/app/bootstrap/projectUiScopePrune.ts`

---

## Step 7 · 删除视图决策债务（R8）

- [ ] 删 `src/features/browser/utils/projectSwitchDock.ts` 与
  `src/features/browser/utils/__tests__/projectSwitchDock.test.ts`。
- [ ] `useBrowserPanelSession`：删掉整个 `useProjectStore.subscribe` 决策块（`switch (action.type)` 段），
  换成 design §6 的两行 effect；保留「离开项目时隐藏上一个项目的 webview」。
- [ ] 确认 `BROWSER_VIEW` 常量仍有主（`useBrowserPanelSession` 的可见性判断）
  —— 若坐标只剩删掉的决策模块，把常量移入 `src/shared/dock/` 或就地定义，不留孤儿导出。
- [ ] **回归测试**：`useBrowserPanelSession` 的测试补「切到未开启浏览器的项目 → webview 隐藏」与
  「切回已开启浏览器的项目且 zone 前台是浏览器 → webview 显示」。

**验证**：`pnpm vitest related src/features/browser/hooks/useBrowserPanelSession.ts`
**门禁**：`rg "projectSwitchDock|decideProjectSwitchDock" src/` 零命中。

---

## Step 8 · 收尾

- [ ] **一次性** `pnpm check:quick`（含 eslint / tsc / fmt / clippy + 仓库护栏 + 改动相关单测）。
- [ ] 手工验收 A1 / A2 / A3 三条主链路（`pnpm tauri dev`）：
  - A 开 Files、B 开 AgentChat → 来回切，各自保持
  - B 开 Debug → 关 → 切 A → 切回 B → 仍是关闭
  - B 重跑一次 Debug → 面板自己打开
- [ ] 重启应用验证持久化：`neeko-dock-layout` 里出现 `byProject` 与 `initialContext`，
  重启后各项目现场复原。
- [ ] 更新 spec（`trellis-update-spec`）：
  - `.trellis/spec/frontend/state-management.md` 新增场景「窗口视图状态按项目分槽 + 用户否决位（2026-12-14）」
  - 该文件里「底部固定面板单槽占用 + 按项目记忆 2026-11-25」一节需补一条「已并入 `uiStateStore`」
  - `.trellis/spec/frontend/directory-structure.md` 补 `src/shared/ui-scope/` 与 `ui-slices/`
- [ ] `add_session.py` 记录会话。

---

## 红线自查（实现前逐条回答，答不上就是设计没到位）

| 红线 | 本任务如何满足 |
|---|---|
| 17 禁止影子副本 | 不新增「当前项目 zones 副本」；一律经 `selectContext` 投影读。facade 无状态。 |
| 12 路径身份唯一化 | 不涉及文件路径；项目身份统一 `ProjectId`。 |
| 4 IPC 大文本 | 不涉及 IPC。 |
| 5 Event 名常量化 | 不新增事件。 |

## 风险与对策

| 风险 | 对策 |
|---|---|
| 迁移把用户布局清空 | A5 + 「老用户升级后首次进入看到的仍是旧布局」手工验收（Step 8） |
| prune 在 rehydrate 早跑清空一切 | Step 6 专门测试「projects 为空时不清」 |
| facade 让后来者以为有两个 store | 两个 facade 文件头写明「本文件不持有状态」 |
| `zoneSlice` 内部读 activeProjectId 埋下跨项目误写 | design §5 不变量 + spec 记账；签名不允许 optional projectId |
| 43 个消费点里漏改一处导致读不到 zones | `tsc --noEmit` 是硬门（`s.zones` 越界必然报错） |
