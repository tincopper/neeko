# 刷新按钮：抽共享组件并统一 in-flight 反馈

## Goal

把「刷新按钮」从 15 处各自手搓收敛为**一个共享组件**，并让每一处都拿到真实的
「正在刷新」状态 —— 用户点了按钮能看见它在转。

## 背景与实测（2026-12-11）

### 动画本身没坏

产物 CSS（`dist/assets/index-D81iUuwk.css`）里三条都在：

```
.animate-spin{animation:var(--animate-spin)}
--animate-spin:spin 1s linear infinite
@keyframes spin{to{transform:rotate(360deg)}}
```

`src/styles/base/reset.css` 没有任何 `animation` / `prefers-reduced-motion` 全局重置；
`src/styles/base/tailwind.css` 的 `@theme` 只加了 `--animate-wt-spin` 等，未覆盖
`--animate-spin`。⇒ **不转不是 CSS 问题，是 class 压根没加上去。**

### 真正的原因：没有「在飞」状态

`src/**` 里 `RefreshCw` 出现 23 次，其中 **15 处是图标式刷新按钮**（1 处是手写内联
SVG，不在 `RefreshCw` 列表里）。这 15 处里只有 **9 处**有 in-flight 状态驱动图标：

| 有动画（9） | 驱动状态 |
| --- | --- |
| `BranchInfo.tsx:217` | `loading`（`GitCommitPanel` 用 `setLoading` 包住 `await onRefreshGit()`） |
| `LogToolbar.tsx:43` | `loading`（注意：`animate-spin` 加在 **button** 上而非图标上） |
| `BrowserToolbar.tsx:112` | `isLoading` |
| `ConversationPanel.tsx:178` | `refreshing` |
| `SkillHeader.tsx:134` | `refreshingMeta`（文字按钮，不纳入本次范围） |
| `AgentSkillContent.tsx:526` | `refreshing` |
| `ProjectSkillContent.tsx:1073` | `refreshing` |
| `AgentSkillCard.tsx:221` | `resyncing`（菜单项，不纳入） |
| `TagGroupRail.tsx:96` | `syncing`（sync 语义，不纳入） |

纳入范围的 16 个按钮实例里，现有 6 个调用点的图标已接上 `loading` / `refreshing`；其余
9 个调用点没有把在飞状态接到图标上。其中只有文件树的 `refreshTree` 没有可复用的 owner
状态，需要 `useRefreshAction`；MCP `refreshDeployed` 与其余调用点已有数据 loading
（`useTaskFeed`、`useWorkItemRuns`、team stores/hooks、`HtmlPreview.isLoading`），只是
没有传给刷新图标。`HtmlPreview` 还有独立的页面级 loading spinner，但头部按钮本身不转。

### 附带问题：没有复用

- `rg 'function (Refresh|IconButton|ToolbarIcon)' src` → 零命中
- 几何写法 6 种：`p-0.5+12px` / `p-1+13px` / `p-1.5+14px` / `size-6+12px` /
  `size-7+13px` / `size-7+14px`，外加 `FilesPanelHeader` 的 `p-1 + 手写 <svg width=14>`
- 图标来源 2 条：`lucide-react` 直连（多数）与 `@/shared/components/icons` 桶
  （`LogToolbar` / `HtmlPreview` / `LspStatusSection`）
- hover 色两种：`hover:text-text-primary`（多数）与 `hover:text-accent-blue`
  （`BranchInfo` / `LogToolbar`）
- 禁用样式三种：`disabled:opacity-50`、`disabled:cursor-not-allowed`、完全没有
- focus ring 有 4 处完全没有

### 护栏为什么没拦住

`.trellis/spec/frontend/component-guidelines.md` §「面板工具栏：三分区 + 图标而非字符」
只规定了「图标必须是 SVG 不能是字符 `↻`」与「图标按钮必须有 `aria-label`」。它
**没有**规定「刷新按钮必须有 in-flight 反馈」，也**没有**规定必须复用同一组件。
`FilesPanelHeader` 的手写 SVG 恰好绕过字符判据（SVG 的 `textContent` 也是空的），
于是它既违反「用 lucide `RefreshCw`」的惯例，又全绿通过。

## 范围

### 纳入（15 个调用点 / 15 个文件，共 16 个按钮实例；`HtmlPreview` 有两处）

| # | 文件 | 现状 | busy 来源（改造后） |
| --- | --- | --- | --- |
| 1 | `src/features/file/components/FilesPanelHeader.tsx:119` | 手写 SVG，无状态 | `useFileTreeSync` 新增 `refreshing` |
| 2 | `src/features/work-items/components/TasksPanelHeader.tsx:243` | 无状态 | `useTaskFeed.loading`（既有） |
| 3 | `src/features/work-items/components/WorkItemRunsSection.tsx:235` | 无状态 | `useWorkItemRuns.loading`（既有派生） |
| 4 | `src/features/work-items/components/RunRowActions.tsx:154` | 无状态 | 区块 loading 透传（同一事实） |
| 5 | `src/features/library/components/McpAgentContent.tsx:158` | 无状态 | `loading`（既有 owner 状态） |
| 6 | `src/features/agent-team/components/TeamListSection.tsx:102` | 无状态 | `useTeamListStore.loading`（既有） |
| 7 | `src/features/agent-team/components/TeamBoardCenterView.tsx:151` | 无状态 | `useTeamPanel.loading`（既有） |
| 8 | `src/features/agent-team/components/TeamTaskCenterView.tsx:164` | 无状态 | 组件内 `loading`（既有） |
| 9 | `src/features/git/components/BranchInfo.tsx:211` | 有动画，几何 `p-1` | `loading` prop（既有） |
| 10 | `src/features/git/components/gitlog/LogToolbar.tsx:43` | 有动画（加在 button 上） | `loading` prop（既有） |
| 11 | `src/features/browser/components/BrowserToolbar.tsx:110` | 有动画 | `isLoading` prop（既有） |
| 12 | `src/features/conversation/components/ConversationPanel.tsx:171` | 有动画（`Button` 包装） | `refreshing`（既有） |
| 13 | `src/features/skill/components/AgentSkillContent.tsx:522` | 有动画 | `refreshing`（既有） |
| 14 | `src/features/skill/components/ProjectSkillContent.tsx:1069` | 有动画 | `refreshing`（既有） |
| 15 | `src/features/editor/components/HtmlPreview.tsx:161,198` | 无动画（另有独立 spinner 遮罩） | `isLoading`（既有） |

### 不纳入（8 处，逐条给理由）

| 位置 | 形态 | 不纳入理由 |
| --- | --- | --- |
| `SkillHeader.tsx:120` | 文字按钮「Meta / Refreshing…」 | 带可见文字，不是图标按钮；已被 15 号之外的 `RefreshIconButton` 契约排除 |
| `IntegrationsPanel.tsx:84` | 文字按钮「Check again」 | 同上 |
| `AgentSkillCard.tsx:212` | `DropdownMenuItem`「Re-sync from library」 | 菜单项；且是**写**操作（重新安装），不是读 |
| `TeamHeaderMenu.tsx:139` | `DropdownMenuItem`「Refresh snapshot」 | 菜单项，无图标 |
| `LspStatusSection.tsx:172,231` | 文字菜单项「Restart All Servers / Restart Server」 | 菜单项 + 重启语义 |
| `LspStatusSection.tsx:121` | 图标按钮（`lsp-error-retry`） | 图标是 `RefreshCw` 但语义是**重启 LSP 服务器**，不是重新取数据 |
| `TagGroupRail.tsx:88` | 图标按钮 | 语义是「把标签组同步到 agents」（写操作） |
| `HtmlPreview.tsx:183` | 文字按钮「Try Again」 | 错误态文字按钮；同一动作的图标入口（`161`/`198`）已纳入 |

**边界判据**：`RefreshIconButton` 只覆盖「**重新取一次当前视图的数据**」这一种语义
（refresh / reload / retry 都算）。写操作（sync / re-sync）、进程重启（restart）、
带可见文字的按钮、菜单项一律不进来 —— 强行统一会把「重启」伪装成「刷新」。

## Requirements

- **R1 共享组件**：新增 `src/shared/components/RefreshIconButton.tsx`，唯一职责是
  「图标式刷新按钮的几何 + 图标 + 可访问名 + 转圈条件」。纯展示，无内部状态。
- **R2 `refreshing` 必填**：props 里 `refreshing: boolean` **必填**（不是可选、不给默认值）。
  TS 编译期强制每一处显式接线；传 `false` 等于显式声明「这里没有在飞状态」，会在 review 中被质疑。
- **R3 单一事实**：`refreshing` 必须来自**持有该刷新动作的 hook / store 的既有字段**；
  只有那里确实没有字段时，才在**同一 hook 内**用 `useRefreshAction` 造一个。
  **禁止**在渲染组件里 `useState` 一份「我正在刷新」（红线 17 影子副本）。
- **R4 最小可见时长**：没有现成 owner 状态的刷新动作使用 `useRefreshAction`，它提供
  `MIN_VISIBLE_MS = 300`，`Promise` 落地后不足 300ms 就补等。理由：本地文件树刷新常
  50~100ms，`animate-spin` 1s 一圈，不补等就只转 18°，肉眼看不见。已有 owner `loading`
  的入口直接复用该状态，避免再造第二份在飞状态。
- **R5 护栏**：新增 `tools/guards/checks/check_refresh_button_reuse.py`，
  判据 = 「生产 `src/**/*.tsx` 的刷新/重载命名 button/Button 内直接渲染 `RefreshCw` /
  `RotateCw` 即违规」。sync / restart / 文字按钮刻意排除。带反证用例（把
  `FilesPanelHeader` 手写 SVG 换回 `<button>+RefreshCw` 必须红）。
- **R6 契约不退化**：可访问名（`aria-label`）、`title`、`data-testid`、按钮顺序全部保持，
  现有测试按名字查询的写法不得被迫改写。

## Acceptance Criteria

- [ ] AC1 `src/shared/components/RefreshIconButton.tsx` 存在，`refreshing` 为必填 prop；
      单测覆盖：转圈类随 `refreshing` 切换、`disabled` 合并、`aria-label` 来自 `label`、
      三个尺寸档的类名、图标 `aria-hidden`。
- [ ] AC2 15 个调用点（共 16 个按钮实例）全部改用 `<RefreshIconButton>`，且**每一处都传了 `refreshing`**。
- [ ] AC3 点击任一纳入按钮能看到图标旋转；文件树这类本地 50ms 级刷新也能看到（R4 生效）。
- [ ] AC4 全仓 `src/**/*.tsx` 不再有「`<button`/`<Button` + `RefreshCw` 同文件」（护栏绿）。
- [ ] AC5 护栏红/绿双证：反证用例（临时把一处改回手搓）必须让护栏失败。
- [ ] AC6 `pnpm check:quick` 绿；受影响的 6 个测试文件（`TasksPanelHeader` /
      `WorkItemRunsSection` / `WorkItemDetail` / `TeamPanel.teamList` / `TasksPanel` /
      `FilesPanelHeader`）全绿，且**没有为了让它们过而放宽断言**。
- [ ] AC7 `component-guidelines.md` 增加「刷新按钮」小节：组件入口、`refreshing` 必填、
      单一事实原则、不纳入的三种语义（sync / restart / 文字按钮）。
- [ ] AC8 视觉差异已截图确认：`xs` 档（`LogToolbar` 16→20px）与 `sm` 档
      （`BranchInfo` 21→24、`FilesPanelHeader` 22→24、`HtmlPreview` 20→24、
      `McpAgentContent` 26→24）没有撑破所在工具栏。

## Notes

- 本任务**不改**任何刷新动作本身的语义（不合并 IPC、不改 store、不改错误处理）。
- `FilesPanelHeader` 的手写 SVG 一并换成 lucide `RefreshCw`（顺带修掉「违反惯例却全绿」的现状）。
- 尺寸档收敛会带来 ±2~4px 的视觉变化，见 AC8；不做「像素级不变」的承诺。
