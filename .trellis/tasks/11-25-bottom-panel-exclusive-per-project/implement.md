# 实施计划：底部固定面板单槽占用 + 按项目记忆

> 设计与契约见 `design.md`；需求与验收见 `prd.md`。TDD：每步先写红测试再实现。

## 步骤 0 — 建立新 store（Red → Green）

- [ ] 0.1 新建 `src/shared/store/__tests__/bottomPanelStore.test.ts`（先红）：
  - `openPanel(p, 'debug')` 后 `ownerByProject[p] === 'debug'`；
  - `openPanel(p, 'problems')` 后为 `'problems'`（互斥 = 后写覆盖，值域单元素）；
  - `closePanel(p, 'debug')` 在占用者是 `problems` 时是 **no-op**（不误清）；
  - `closePanel(p, 'problems')` 清空后 `ownerByProject[p]` 为 `undefined`；
  - `togglePanel` 在占用/未占用两态各自正确；
  - 项目隔离：`p1` 开 console、`p2` 开 problems，互不影响；
  - `useBottomPanelOwner(null)` 返回 `null`。
- [ ] 0.2 新建 `src/shared/store/bottomPanelStore.ts` 实现上述契约（`ProjectId` 入参，不 import
      `projectStore`）。
- [ ] 0.3 在 `src/shared/store/projectStore.ts` 增加 `selectProjectIdByPath(state, path)` selector
      （problems 的 path → id 反查），并补单测。

## 步骤 1 — 渲染闸门切到槽位（Red → Green）

- [ ] 1.1 扩 `src/app/panels/__tests__/PanelHost.test.tsx`：底部同时只有一个面板可见；
      `owner` 为 `debug` 时 console/problems 都不在文档里；`owner` 为 null 时底部为空。
- [ ] 1.2 `registry.ts` 的 `id` 类型收窄为 `BottomPanelId`（`fixedPanelRegistry` 仍三值）。
- [ ] 1.3 `PanelHost.tsx` 按 `useBottomPanelOwner(activeProjectId)` 过滤（bottom 只渲染占用者）。

## 步骤 2 — 三个面板组件去掉自有可见性

- [ ] 2.1 `TaskConsolePanel.tsx`：删 `panelOpen` 订阅与 early return；LSP 轮询条件改
      `!active || active.source !== 'lsp'`；关闭按钮 → `closePanel(projectId, 'task-console')`。
- [ ] 2.2 `DebugPanel.tsx`：同上；`useDebugPanelShortcuts` 的 `enabled` 改 `!!session`。
- [ ] 2.3 `ProblemsPanel.tsx`：同上；关闭按钮 → `closePanel(projectId, 'problems')`。
- [ ] 2.4 更新 `TaskConsolePanel.tabs.test.tsx` / `DebugPanel.test.tsx` /
      `DebugPanel.variables.test.tsx` / `ProblemsPanel.test.tsx` 的夹具（不再 set 旧字段，
      改为预置 `bottomPanelStore` 槽位）。

## 步骤 3 — taskStore 改造

- [ ] 3.1 `src/features/task/__tests__/taskStore.console.test.ts` 改写为断言
      `bottomPanelStore.ownerByProject[projectId]`；新增用例：
      - `runTask` 打开**该项目**槽位；
      - `openGitConsole` / `openLspLogConsole` 同；
      - `closeConsoleSession` 在**该项目**已无会话时清槽位，仍有会话时保留；
      - 跨项目：A 有会话、关 B 的会话不影响 A 的槽位。
- [ ] 3.2 `taskStore.ts`：删 `consolePanelOpen` 字段 / `setConsolePanelOpen` / `toggleConsolePanel` /
      `set` 包装里的 `exclusiveOpenTaskConsole()` / 文件尾 `registerTaskConsoleCloser`；
      7 处 `consolePanelOpen: true` 改 `openPanel(projectId, 'task-console')`；
      `closeConsoleSession` 按项目清槽位。
- [ ] 3.3 同步改 `taskStore.runRoot.test.ts` / `taskStore.gitConsole.test.ts` /
      `useRunActions.test.ts` / `useGitActions.test.ts` / `gitConsoleRun.test.ts` /
      `TaskRunButton.test.tsx` 的夹具与断言。

## 步骤 4 — debugStore 改造

- [ ] 4.1 `src/features/runner/__tests__/debugStore.test.ts` 与
      `store/debug/__tests__/sessionSlice.test.ts` 改为断言槽位；新增：
      - `beginLaunch` / `registerSession` / 启动失败 / DAP 输出到达 → 该项目槽位 = `'debug'`；
      - 后台项目 DAP 输出只写它自己的槽位，不动当前项目。
- [ ] 4.2 `debug/types.ts` 删 `panelOpen` 与 `setPanelOpen` / `openPanel` / `togglePanel` 旧签名，
      改为带 `projectId` 的新签名（`panelTab` / `setPanelTab` 保留）。
- [ ] 4.3 `debug/panelSlice.ts` 重写为槽位动作（`openPanel(projectId, tab?)` /
      `closePanel(projectId)` / `togglePanel(projectId)`，内部读写 `bottomPanelStore`）。
- [ ] 4.4 删 `debug/middleware.ts`（`withExclusiveDebugPanel`）与 `debugStore.ts` 的
      `registerDebugPanelCloser`；组合根去掉中间件包装。
- [ ] 4.5 删 `debug/shared.ts::sessionFailurePatch`（dead code）。
- [ ] 4.6 自动打开点改调用：`sessionLaunch.ts` × 2、`sessionSlice.ts` × 2、
      `eventsSlice.ts` × 1、`javaDebugStore.ts` × 1、`exec/launch.ts` × 1。
- [ ] 4.7 同步改 `debugConsole.test.ts` / `nativeDebug.test.ts` 夹具。

## 步骤 5 — lspStore 改造

- [ ] 5.1 `src/features/lsp/store/__tests__/lspStore.test.ts` 删 `problemsPanelOpen` 相关断言
      （可见性不再属于 lsp 域）。
- [ ] 5.2 `lspStore.ts` 删 `problemsPanelOpen` / `setProblemsPanelOpen` / `toggleProblemsPanel`。
- [ ] 5.3 `quickFixMenuActions.viewProblemAt` 改为经 `selectProjectIdByPath` 反查项目后
      `openPanel(projectId, 'problems')`（path 解析不出项目时 no-op，不猜）。
- [ ] 5.4 同步改 `DiagnosticsPanel.test.tsx` / `DiagnosticsPanel.perf.test.tsx` /
      `ProblemsPanel.test.tsx` 夹具。

## 步骤 6 — 状态栏入口

- [ ] 6.1 `ConsoleItem` / `DebugItem` / `ProblemsItem`：高亮读 `owner === id`，点击走
      `togglePanel(projectId, id)`。
- [ ] 6.2 `ProblemsItem.test.tsx` 改断言槽位；为 Console/Debug item 补同类断言
      （现有测试见 `features/status-bar/__tests__/`）。

## 步骤 7 — 收尾清理与验证

- [ ] 7.1 删除 `src/shared/utils/bottomPanelExclusive.ts`（及其测试 mock 引用）。
- [ ] 7.2 全仓 grep 确认无残留：`consolePanelOpen` / `problemsPanelOpen` /
      `bottomPanelExclusive` / `withExclusiveDebugPanel` / `registerDebugPanelCloser` /
      `registerTaskConsoleCloser` / `sessionFailurePatch`（测试夹具除外，且夹具里也不应再 mock 已删模块）。
- [ ] 7.3 新增回归测试（行为级，`src/app/panels/__tests__/` 或 status-bar 侧）：
      - AC1 三者两两互斥 + 轮转；
      - AC2 切项目不继承、切回恢复；
      - AC3 两项目各自记忆互不影响。
- [ ] 7.4 `pnpm check:quick` 一次通过。
- [ ] 7.5 更新 `.trellis/spec/frontend/state-management.md`：新增小节
      「底部固定面板：单槽占用 + 按项目记忆」（含确保态/翻转态与 `id` 守卫判据）。

## 验证命令

```bash
# 单点红绿反馈（开发中观察用）
pnpm vitest related src/shared/store/bottomPanelStore.ts
pnpm vitest related src/app/panels/PanelHost.tsx
pnpm vitest related src/shared/store/taskStore.ts

# 收尾（只跑一次）
pnpm check:quick
```

## 回滚点

- 步骤 0-1 完成即可独立回滚（新 store + 闸门，旧布尔仍在，行为不变）。
- 步骤 2 后旧布尔与槽位并存但槽位已是唯一闸门 —— 此阶段若中断，必须把步骤 2 的组件改动一并回滚，
  否则出现「布尔关着但面板可见」。
- 步骤 3-5 逐个 store 迁移，每个 store 的迁移是一次独立可回滚提交。
- 步骤 7.1（删 `bottomPanelExclusive.ts`）必须在步骤 3、4 都完成后，否则有残留 import。
