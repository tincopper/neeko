# Implement — 中心与右侧会话列表展示

## Phase 1 — 先固定现有契约与测试夹具

- [x] 阅读并对齐 frontend / unit-test spec，确认 editor surface、Zustand selector、tab cleanup 的测试约定。
- [x] 检查现有 `liveSessionSelectors`、`editorTabSelectors`、`useSessionsByUnit`、`editorStore.closeTab` 测试夹具，补齐 center / pinned / docked 四种布局形态。
- [x] 明确 Agent Chat cleanup handler 的实际加载路径：`agentChatTabCleanup.ts` **此前没有任何导入方**（`registerTabCleanup` 从未执行）。改为 `GLOBAL_OWNERS` 的 `preRender` owner 一次性注册。

## Phase 2 — Surface 纯函数与共享读取面

- [x] Red：`editorTabSelectors.test.ts` 覆盖中心 left/right、pinned、dock 左右、center+dock 双承载、跨 tab 空间隔离、布局残留 / 未铸造 id、key ⇄ parse 互逆。
- [x] Green：`selectDockedOnlySessionRefs` / `selectDockedOnlySessionRefsKey` + 抽出的 `sessionRefsOfTab`（与 `selectActiveSessionRefs` 共用一份 id 映射）。
- [x] Red：`liveSessionSelectors.test.ts` 覆盖 dock-only / 无 tab 恢复条目 / 同 id 不同单元。
- [x] Green：`sessionsByUnit` / `selectLatestSessionForUnit` / `unitsWithListedActiveSession` 接受可选的 `dockedOnly`，默认空集保持既有语义。
- [x] Refactor：`isListedSession` 仍只表达 live session 自身的可列出条件；surface 判据独立成 `isDockedOnlySession`。

## Phase 3 — 侧栏统一接线

- [x] Red：`useSessionsByUnit.test.ts` 覆盖「快照不变、只移动 tab」的三条路径（dock 隐藏 / 移回中心显示 / 关闭中心 tab 后恢复条目仍在）。
- [x] Green：`useSessionsByUnit` 同时订阅 live snapshot 与 `selectDockedOnlySessionRefsKey`。
- [x] Green：`WorktreeRowList` 改用共享 hook，移除直接 `useLiveSessionsStore + sessionsByUnit` 的旁路组合。
- [x] Green：`ProjectGitSection`、`ConnectionProjectCard`、`ConnectionWorktreeList`、`useTeamFreeWorktrees`、`UnitSessionList` 继续共享同一过滤口径。
- [x] Red/Green：`UnitSessionList.test.tsx` 的两条 dock 高亮用例按新契约更新（dock 会话不再出行，高亮回落到中心那条）。
- [x] `useUnitsWithActiveSession` 订阅同一份判据，并补「dock-only 前台不让父行让出」用例。

## Phase 4 — 关闭中心 Agent Chat 后保留恢复入口

- [x] Red：`editorStore.test.ts` 断言 cleanup 在移除前拿到 center / docked-left / docked-right；`clearProjectTabs` 按中心上报。
- [x] Green：`TabCleanupContext` + `cleanupSurfaceOf`，`runTabCleanup` 三参分发（既有 handler 少参兼容）。
- [x] Red：`agentChatTabCleanup.test.ts` 覆盖中心 / pinned 保留、dock 结束、另一条 tab 仍承载时不结束、无 sessionId、非 chat tab。
- [x] Green：中心 / pinned 只清消息缓存；dock 调 `deleteLiveSession`（结束进程 + 摘条目 + 删持久化行）。
- [x] Green：Terminal 关闭路径零改动（`close_and_notify → Stopped` 保留条目），由 surface 过滤保证 dock-only 期间不列。
- [x] 检查直接 `closeTab` / 批量清理 / 项目删除路径：`clearProjectTabs` 统一按中心上报（保留会话，由调用方结束）。
- [x] `recreateSessionTab` 从左侧行恢复 chat 时传 `targetGroup = 当前激活中心组`（否则落到 dock 会立刻从左侧消失）。

## Phase 5 — 跨模块回归

- [x] 左侧点击恢复走既有 `useActivateSession`（激活 / bind / recreate）链，未新增第二套判据。
- [x] `useDockBarOpenTab` 的候选按同一份 dock-only 判据过滤（防御性同源）。
- [x] 右侧 tab 仍被 `useActiveSessionRefs` / 编辑器高亮 / 输出路由识别（`selectActiveSessionRefs` 语义未变）。
- [x] 团队成员会话仍由团队容器表达（`sessionsByUnit` 的成员过滤保持不变）。
- [ ] 手动 GUI 检查（需要真实窗口）：中心 / 右侧各开 Agent Chat 与 Terminal，移动 tab、关闭 tab、点击左侧恢复入口。

## 验证记录

- `pnpm check:quick`：通过（16 条护栏 + 改动文件单元测试）。
- `pnpm vitest run src/features/agent-chat src/features/live-sessions src/shared/store src/shared/selectors src/shared/hooks`：135 文件 / 1304 用例全绿。
- `pnpm type-check`：通过。
- 定向回归：`UnitSessionList`、`WorktreeList`、`ProjectGroup`、`Connection*`、`useDockBarOpenTab`、`useUnitsWithActiveSession`、`useActiveSessionRefs`、`bootstrap/globalOwners` 全绿。

## 实施记录（与原计划的差异）

| # | 计划 | 实际 | 为什么 |
| --- | --- | --- | --- |
| 1 | 中心关闭 Agent Chat 需要「保留恢复身份」的新机制 | **不需要新机制**：原 cleanup handler 从未被注册（模块无导入方），中心关闭本来就不取消会话 | 只是把 handler 接上并按 surface 分流；中心路径保持「什么都不做」 |
| 2 | dock 关闭用 `cancelAgentStream` | 改用 `delete_live_session` | 前者只 unregister manager，live 条目要等 bridge 结束才消失 → 中间会出现一条左侧幽灵行；后者一次编排结束进程 + 摘条目 + 删持久化行 |
| 3 | `useDockBarOpenTab` 的候选过滤是可观察行为 | **不可观察**（同一会话若被 tab 承载，`findTabOfKind` / `sessionTab` 已先行短路），保留为防御性同源 | 不新增第二份判据；有 selector 层用例钉住语义 |
| 4 | 未计划 | `parseActiveSessionRefsKey` 改名 `parseSessionRefsKey` | 它同时解码 dock-only key，名字里带 Active 会误导 |

## 风险与回滚点

- **风险：无 tab 恢复行被误过滤。** 回滚点：surface 判据只隐藏 dock-only ref，保留 stopped / restorable 条目。
- **风险：同一 session 的中心与 dock tab 产生重复行。** 回滚点：center ref 优先、按 `SessionRef` 三元组去重。
- **风险：dock 关闭结束会话是无确认的破坏性动作。** 回滚点：`handleAgentChatTabCleanup` 的 dock 分支（单文件单函数）。
- **风险：直接 `editorStore.closeTab` 绕过外部 cleanup 编排。** 回滚点：surface 捕获在唯一分发点 `runTabCleanup`。
- **风险：`clearProjectTabs` 的 surface 语义。** 回滚点：它固定上报 `center`（保留会话），由调用方按既有顺序结束。
