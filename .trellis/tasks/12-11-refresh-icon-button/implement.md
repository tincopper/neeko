# Implement — 执行计划

> 顺序：**先建组件与 hook（零调用点改动）→ 再补 6 处缺失的状态源 → 再换 9 处已有状态的
> 调用点 → 最后上护栏**。前一批的测试是后一批的护栏；每批都能独立回滚。
>
> TDD：每批先写/改测试并确认 Red，再实现到 Green。

## 批 0 — 基线

- [x] 0.1 `pnpm check:quick` 已跑；护栏自测 875 项通过，首次运行在 Vitest related 步骤超时，后续直接 related 复核 14 个文件 / 86 个测试通过。
- [ ] 0.2 截图基线（可选但建议）：文件面板头部、tasks 头部、git 面板头部、团队面板头部。

## 批 1 — 组件与 hook（不改任何调用点）

- [x] 1.1 新建 `src/shared/components/RefreshIconButton.tsx`（契约见 `design.md` §3.1）。
      三档几何表 `xs/sm/md` 写成模块级常量，禁止内联拼接。
- [x] 1.2 新建 `src/shared/components/__tests__/RefreshIconButton.test.tsx`：
      `refreshing` 切换 `animate-spin`、`disabled` 合并、`aria-label` / `title` 默认值、
      图标 `aria-hidden`、三档盒类与图标 `size`、点击回调、disabled 时不回调。
      **先跑一次确认 Red**（组件还没写完或断言先写）。
- [x] 1.3 新建 `src/shared/hooks/useRefreshAction.ts`：
      `MIN_VISIBLE_MS = 300`、并发闸、卸载闩、`performance.now()` 补等、`console.error` 兜底。
- [x] 1.4 新建 `src/shared/hooks/__tests__/useRefreshAction.test.ts`（fake timers）：
      在飞为真 / 落地为假、补等生效、重复调用只跑一次、reject 后仍回落、卸载后无 setState。
- [x] 1.5 图标统一 `data-testid="refresh-icon"`（兼容 `TasksPanelHeader` 既有图标断言）。

**Gate G1**：组件 / hook 单测 12/12 通过；`pnpm type-check` 绿；ESLint 绿。

## 批 2 — 补 6 处缺失的状态源（仍然不换组件）

> 这一批**只动 hook / 容器**，让「在飞」事实存在。组件替换留到批 3 —— 两件事分开，
> 出错时能立刻判断是状态源错了还是组件错了。

- [x] 2.1 `src/features/file/hooks/useFileTreeSync.ts`：`handleRefresh` 改为
      `return useFileStore.getState().refreshTree(...)`（返回 `Promise<void>`，不再 `void`），
      用 `useRefreshAction` 包一层，返回值新增 `refreshing: boolean`。
      **注意**：`refreshTree` 在 `treeProjectId` / `fileRootPath` 缺失时早退 ——
      早退分支必须返回 `Promise.resolve()`，否则 hook 拿到 `undefined`。
- [x] 2.2 `src/features/library/components/McpAgentContent.tsx`：直接复用既有 `loading` owner 状态。
- [x] 2.7 Team / Tasks 手动刷新增加 `useRefreshAction` 最小反馈租约；owner `loading` 仍为数据真相，二者以 OR 合并传给共享按钮。
- [x] 2.3 `src/features/work-items/components/TasksPanel.tsx`：把 `useTaskFeed().loading`
      作为 `refreshing` 往下传（先只加 prop，不换组件）。
- [x] 2.4 `src/features/work-items/components/WorkItemRunsSection.tsx`：确认
      `useWorkItemRuns().loading` 在 `reload()` 后立刻为 `true`（`setFetched(null)` 已保证）。
- [x] 2.5 `src/features/agent-team/components/TeamListSection.tsx` / `TeamBoardCenterView.tsx` /
      `TeamTaskCenterView.tsx`：确认各自的 `loading` 在手动刷新期间为 `true`
      （`teamListStore.loading` / `useTeamPanel().loading` / 组件内 `loading`）。
- [x] 2.6 `src/features/work-items/components/RunRowActions.tsx`：`refreshing` 经
      `WorkItemRunList` → `WorkItemRunRow` 透传（两层各加一个必填 prop）。

**Gate G2**：`pnpm type-check` 绿；定向测试覆盖 `useFileTreeSync` /
`McpAgentContent` / `TasksPanel` / `WorkItemRunsSection` / `TeamListSection` 全绿。
**人工确认一次**：`useTaskFeed.loading` 在面板空闲时是 `false`（否则按钮会长转 —— 见
`design.md` §4 备注；若是 `true`，改为只在 `refreshing` 动作期间为真的局部状态，
并回来改这一条）。

## 批 3 — 替换 15 个调用点

- [x] 3.1 `src/features/file/components/FilesPanelHeader.tsx`：删手写 `<svg>`（5 条 path），
      换 `<RefreshIconButton size="sm" label="Refresh file tree" … />`；
      新增 `refreshing: boolean` prop；`FilesPanelWrapper` 透传。
- [x] 3.2 `src/features/work-items/components/TasksPanelHeader.tsx`：`size="md"`，
      `label="Refresh work items"`，保留 `data-testid="icon-refresh"` 的**语义**（改为组件内
      统一 `refresh-icon`，同步改 `TasksPanelHeader.test.tsx:55` 的断言）。
- [x] 3.3 `src/features/work-items/components/WorkItemRunsSection.tsx`：`size="sm"`，
      `label="Refresh runs"`。
- [x] 3.4 `src/features/work-items/components/RunRowActions.tsx`：`size="sm"`，
      `label="Refresh run snapshot"`，保留 `stale` 条件渲染。
- [x] 3.5 `src/features/library/components/McpAgentContent.tsx`：`size="sm"`，`label="Refresh"`。
- [x] 3.6 `src/features/agent-team/components/TeamListSection.tsx`：`size="md"`，
      `label="Reload team list"`。
- [x] 3.7 `src/features/agent-team/components/TeamBoardCenterView.tsx`：`size="md"`，
      `label="Reload team snapshot"`。
- [x] 3.8 `src/features/agent-team/components/TeamTaskCenterView.tsx`：`size="md"`，
      `label="Reload task details"`。
- [x] 3.9 `src/features/git/components/BranchInfo.tsx`：`size="sm"`，`label="Refresh"`。
- [x] 3.10 `src/features/git/components/gitlog/LogToolbar.tsx`：`size="xs"`，`label="Refresh"`
      （顺带修掉「`animate-spin` 加在 button 上」）。
- [x] 3.11 `src/features/browser/components/BrowserToolbar.tsx`：`size="sm"`，
      `refreshing={isLoading}` + `disabled={!url}`。
- [x] 3.12 `src/features/conversation/components/ConversationPanel.tsx`：去掉 `Button` 包装，
      `size="md"`，`label="Refresh conversations"`。
- [x] 3.13 `src/features/skill/components/AgentSkillContent.tsx` / `ProjectSkillContent.tsx`：
      `size="sm"`，`label` 沿用现有的 `Refresh agent skills` / `Refresh project skills`。
- [x] 3.14 `src/features/editor/components/HtmlPreview.tsx` 两处：`size="sm"`，
      `label="Refresh preview"`；`193` / `209` 的独立 spinner **不动**。

**Gate G3**：定向回归 10 个测试文件 / 169 个测试全绿；相关 related 复核 14 个文件 / 86 个测试全绿
（`TasksPanelHeader` / `WorkItemRunsSection` / `WorkItemDetail` / `TeamPanel.teamList` /
`TasksPanel` / `FilesPanelHeader`），且**没有为了让它们过而放宽断言**。
`pnpm tauri dev` 手点 15 处，确认每一处都转（含文件树这种 50ms 级刷新）。

## 批 4 — 护栏

- [x] 4.1 新建 `tools/guards/checks/check_refresh_button_reuse.py`：
      扫描 `src/**/*.tsx`（排除 `*.test.tsx` 与 `src/shared/components/icons/**`），
      同文件出现 `<button` / `<Button` 与 `RefreshCw` / `RotateCw` 即违规；
      豁免 `src/shared/components/RefreshIconButton.tsx`；空扫描集判失败。
- [x] 4.2 新建 `tools/guards/tests/test_check_refresh_button_reuse.py`：
      正例（只用组件）、反例（`<button>` + `RefreshCw`）、豁免（组件自身）、空扫描集。
- [x] 4.3 反证验证：用护栏单测中的临时源码夹具验证 `<button>` + `RefreshCw` 会红，
      跑 `pnpm guards list check_refresh_button_reuse` 与
      `pnpm guards run check_refresh_button_reuse`，确认**红**；改回后确认**绿**。
- [x] 4.4 确认护栏已进调度（`pnpm guards list` 能看到它，stage 默认值即可）。

**Gate G4**：护栏单测 5/5 通过，生产扫描 510 个 TSX 命中 0；台账不变量通过。

**反馈回归 Gate**：Team 列表 / 中央看板 / 任务详情 / Tasks 手动刷新快速完成时仍保持
300ms 可见；Team 详情菜单刷新期间显示 `Refreshing…` 并禁用；相关定向测试 162 个全绿。

## 批 5 — 文档与收尾

- [x] 5.1 `.trellis/spec/frontend/component-guidelines.md` 新增「刷新按钮」小节：
      组件入口、`refreshing` 必填、单一事实原则（`refreshing` 只能来自持有动作的那一层）、
      三种不纳入的语义（sync / restart / 文字按钮 / 菜单项）、护栏 id。
- [x] 5.2 `design-tokens.md` 没有独立的图标按钮几何条目，无需新增。
- [x] 5.3 `pnpm check:quick` 最后一次：46 条护栏、TypeScript/Rust 静态检查和改动相关 Vitest 全部通过。
- [ ] 5.4 `python3 ./.trellis/scripts/add_session.py --title "refresh-icon-button" --commit <hash>`。
- [ ] 5.5 **不主动提交**，等用户确认。

## 验证命令

```bash
# 单文件红绿观察（不是门禁）
pnpm vitest related src/shared/components/RefreshIconButton.tsx
pnpm vitest related src/shared/hooks/useRefreshAction.ts

# 护栏
pnpm guards list check_refresh_button_reuse
pnpm guards run check_refresh_button_reuse

# 收尾（只跑这一次）
pnpm check:quick
```

## 风险与回滚点

| 批次 | 若出错 | 回滚动作 |
| --- | --- | --- |
| 批 1 | 组件契约不对 | 删两个新文件 + 测试，零影响 |
| 批 2 | 状态源接错（长转 / 不转） | 只回滚该 hook；组件尚未接入 |
| 批 3 | 某处视觉撑破 | 单文件回滚，或该处降一档尺寸 |
| 批 4 | 护栏误报 | 收窄扫描集（不要加例外清单 —— 例外会变成第二个入口） |

**禁止的做法**：为了让护栏绿而在文件里加 `// guard-ignore`（本护栏不提供该机制）；
为了让测试绿而把 `getByRole('button', { name })` 改成 `querySelector`。
