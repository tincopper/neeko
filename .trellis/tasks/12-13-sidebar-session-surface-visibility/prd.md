# 区分中心与右侧会话列表展示

## Goal

让左侧项目侧栏的会话列表表达“中心工作区里的会话”，把右侧 dock 中打开的 Agent Chat / Terminal 当作主会话的辅助工作面：右侧 tab 展示期间不在左侧重复列出；中心 tab 关闭后仍保留现有会话恢复入口。

## Background

- 编辑器布局已经把 tab 按 surface 分开：中心 `groups.left` / `groups.right`、`pinnedTabIds`，以及右侧或左侧 dock 的 `docked.left` / `docked.right`。中心区判据已在 `src/shared/store/editorTabSelectors.ts:133` 的 `hasCenterTabs` 中实现。
- 左侧会话列表来自 live session 快照，经 `src/shared/selectors/liveSessionSelectors.ts:155` 的 `sessionsByUnit` 分组，再由 `src/features/live-sessions/components/UnitSessionList.tsx:43` 渲染。
- 当前 `sessionsByUnit` 只看 live session 的 `workspaceKey`、标题和状态，不读取 tab surface，因此右侧 Agent Chat / Terminal 也会进入左侧列表。
- Terminal 关闭时后端把会话置为 `Stopped` 并保留条目，形成既有恢复入口；该行为由 `src-tauri/src/terminal/router.rs:339` 和 `src-tauri/src/live_sessions/lifecycle.rs:44` 维护，本任务保持不变。
- Agent Chat tab 的关闭清理位于 `src/features/agent-chat/utils/agentChatTabCleanup.ts:8`，当前关闭处理会取消流；中心 Agent Chat 关闭后需要保留可恢复的会话身份，右侧 Agent Chat 关闭仍可按现有清理语义收掉。

## Requirements

### R1 · 中心 tab 进入左侧列表

Agent Chat / Terminal 对应的 live session 有一个中心编辑区 tab 时，继续按现有 `isListedSession`、团队成员过滤和工作区分组规则出现在左侧列表。

中心区域包括：

- `editorLayout[workspaceKey].groups.left.tabIds`
- `editorLayout[workspaceKey].groups.right.tabIds`
- `editorLayout[workspaceKey].pinnedTabIds`

### R2 · 右侧 dock tab 从左侧列表隐藏

当 live session 只被 `docked.left` 或 `docked.right` 中的 tab 承载时，不在左侧会话列表展示。

如果同一会话同时存在中心 tab 和 dock tab，中心 tab 优先，左侧仍展示该会话；不能因为 dock 中存在同一会话就误隐藏中心会话。

右侧 tab 的激活态不能让左侧单元行错误地让出选中底，也不能成为“最近会话”恢复入口的候选。

### R3 · 关闭中心 tab 保留恢复入口

- 关闭中心 Terminal tab 后，继续沿用现有 `Stopped` 条目和恢复流程，不改变后端生命周期。
- 关闭中心 Agent Chat tab 后，保留该会话的恢复身份，不把它立即取消并注销；点击左侧恢复入口时能够复用现有 live-session 激活 / 重建路径。
- 右侧 dock 中的 Agent Chat 关闭时继续清理其会话，不因它曾经在右侧展示而出现在左侧列表。
- 没有当前 tab 的恢复条目仍遵守现有 live-session 持久化与可见性规则；本任务不新增主会话 ID，也不建立后端父子会话模型。

### R4 · 所有左侧消费点使用同一 surface 判据

以下行为必须共用同一份“仅 dock 承载则隐藏”的派生规则：

- `sessionsByUnit` 的会话子列表与单元计数
- `selectLatestSessionForUnit` 的最近会话选择
- `useUnitsWithActiveSession` 的父单元选中态
- 侧栏会话行的激活匹配

不能只修改列表渲染而让右侧会话继续参与恢复、计数或高亮。

### R5 · 保持现有会话身份与团队语义

- 不新增 `SessionView` 的主子关系字段。
- 不修改 `SessionAttribution`、团队成员过滤和团队行语义。
- 不改变 live session 的状态、标题、持久化和 Terminal `Stopped` 关闭契约。
- session 与 tab 的匹配继续同时使用 `workspaceKey`、`kind`、`sessionId`，不得只比较裸 id。

## Acceptance Criteria

- [x] 中心 Agent Chat 会话进入左侧会话列表。
- [x] 中心 Terminal 会话进入左侧会话列表。
- [x] 只存在于 `docked.right` 的 Agent Chat 会话不进入左侧列表。
- [x] 只存在于 `docked.right` 的 Terminal 会话不进入左侧列表。
- [x] 同一会话同时有中心 tab 和 dock tab 时，左侧仍显示一次。
- [x] 中心 tab 移到 dock 后，左侧隐藏该仍在 dock 中的 live session；移回中心后重新显示。
- [x] 关闭中心 Terminal tab 后，`Stopped` 恢复行和既有点击恢复行为不回归。
- [x] 关闭中心 Agent Chat tab 后，左侧仍有恢复入口，点击后不会创建无关的新会话。
- [x] 关闭右侧 Agent Chat tab 后，左侧不出现该会话行。
- [x] 右侧会话不会影响左侧单元计数、最近会话选择或父单元选中态。
- [x] 团队成员会话仍按现有团队容器规则从普通会话子列表中过滤。
- [x] 相关 selector、surface、关闭清理和集成 wiring 测试覆盖上述行为。
- [x] 收尾 `pnpm check:quick` 通过。

## Out of Scope

- 不实现主会话 / 副会话的后端父子关系。
- 不新增团队、Agent Chat 或 Terminal 的业务状态字段。
- 不改变 Terminal 关闭、`Stopped` 持久化或恢复命令。
- 不重做左侧列表视觉层级、排序、分页和团队行 UI。
- 不改变右侧 dock 的布局、移动、停靠和 tab 激活交互。

## Technical Notes

- 现有 `selectActiveSessionRefs` 同时包含中心与 dock 前台 tab，仍可作为“当前正在查看什么”的事实来源；左侧列表可见性需要单独的全量 surface 派生，不能复用 active-only refs。
- `WorktreeRowList` 当前在 `src/shared/components/WorktreeRowList.tsx:84` 直接读取 live session 并调用 `sessionsByUnit`，需要收敛到带 surface 过滤的共享 hook，避免本地 / 连接项目两套口径。
- 需要为 tab close cleanup 传递关闭前的 surface，才能区分中心 Agent Chat 的保留恢复语义与右侧 Agent Chat 的取消语义。
