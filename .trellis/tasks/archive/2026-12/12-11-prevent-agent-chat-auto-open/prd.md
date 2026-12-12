# 修复项目切换时误打开 Agent Chat

## Goal

打开一个带有历史 Agent Chat 会话的项目时，即使用户没有打开对应会话，只选择该项目也会自动进入 Agent Chat 页面。需要排查项目恢复、会话恢复、tab 激活与项目切换之间的调用链，区分持久化存在的会话与用户当前打开的会话，并修复误导航行为。

## Confirmed facts

- 项目选择入口最终走 `useCrossTypeSelection.handleSelectProject` → local `useProjectSelection.selectProject`；该链路只切换 `projectStore.activeProjectId/activeProject`、清理激活工作区并通知后端，没有直接调用 `openAgentChatTab`。
- `openAgentChatTab()` 是创建并激活 Agent Chat tab 的唯一入口；当前项目选择链路没有直接创建 Chat tab。
- `editorStore` 按 `WorkspaceSession.key` 分槽保存 tabs 与 `editorLayout`；切项目不会清除目标项目原有 tab。
- `hasCenterTabs()` 只统计中心组 / pinned，不统计 docked tabs，因此目标项目已有 docked Agent Chat 不会把中心工作区误判为有内容。
- `useDockTabHostContent()` 按当前 workspace 统计 docked tabs；`useDockTabHostReveal()` 在计数增加时调用 `dockStore.activateView(tabHostView(slot))`，会自动展开对应 dock 宿主。
- `useDockTabHostReveal()` 当前把“切工作区后目标单元已有 tab 导致计数变化”明确当作“内容到达”，因此项目切换到已有 docked Agent Chat 时可能自动打开 Chat 宿主。这与用户反馈的触发形态一致。
- Agent Chat 历史/运行会话存在于 live-session/conversation 数据源，数据存在本身不等价于用户当前打开了 Agent Chat tab；只有 tab layout 归属才代表可渲染 tab。

## Requirements

- **R1 不因项目选择自动揭示历史 Agent Chat**：仅因切换到一个已有 Agent Chat tab 的项目，不得自动激活 Agent Chat dock 宿主；用户没有主动打开/恢复该会话时，项目选择应保留当前界面视图。
- **R2 保留主动到达揭示**：用户主动点击 Agent Chat 图标、会话行、History 恢复或创建新 Chat tab 后，仍然可以通过现有揭示链把对应宿主带到前台；左侧会话行点击已存在的 docked Chat tab 时，显式激活路径也必须直接揭示其宿主。
- **R3 不改变 tab 数据和会话恢复**：修复只调整“项目切换时是否揭示宿主”的判定，不删除目标项目的 tab、不改变 `openAgentChatTab`、历史恢复或 live session 绑定语义。
- **R4 单一判定来源**：项目切换与主动打开的区别应由 app 层的切换事件/意图或等价的明确状态表达，禁止在 Agent Chat 组件内根据历史会话存在自行猜测用户意图。
- **R5 回归覆盖**：测试覆盖目标项目已有 Agent Chat tab 但仅切换项目时不激活 Agent Chat 宿主；主动创建/打开 tab 时仍然激活宿主。
- **R6 Prompt 投递焦点**：从 Prompts 选择条目并成功投递到 Agent Chat composer 后，输入框保持或恢复焦点，用户可以直接继续编辑；Terminal 降级路径不改变原有行为。

## Acceptance Criteria

- [x] AC1 workspace 切换到已有 docked tab 的单元只建立内容基线，不调用 `activateView`，因此不会自动展开 Agent Chat 宿主。
- [x] AC2 同一 workspace 内新增 docked tab 仍触发宿主揭示，保留主动创建/打开路径；左侧会话行点击已有 docked Chat tab 时会直接展开对应宿主。
- [x] AC3 只调整 reveal 协调器与内容事实传递，不创建、删除或移动 tab。
- [x] AC4 新增 workspace 边界、首次基线、切换后新增 tab 以及左侧会话激活回归测试；相关 38 个测试通过。
- [x] AC5 `pnpm check:quick`：最终运行通过。
- [x] AC6 Prompt 外部投递成功后，composer editor 在下一帧获得焦点；editor registry 回归测试通过。

## Resolved behavior

项目/工作区切换**不改变 dock 宿主的可见状态**：如果 Agent Chat 宿主切换前已经展开，继续保持展开并投影目标单元的内容；如果切换前未展开，即使目标单元已有 Agent Chat tab，也不得因为切换而展开。主动创建或打开 Agent Chat tab 仍然触发原有的“内容到达即前置”行为。

## Notes

- 修复优先落在 app 层的 dock host reveal 判定：切换 tab 空间时重置“上一帧内容计数”基线，避免把目标单元原本已有的 tab 误判为新增内容。
- 任务只处理 Agent Chat 误打开；Terminal / Files / Git 等其他 dock 宿主沿用同一基础 reveal 机制，但必须通过同一 workspace identity 基线获得一致行为。
