# 编辑器选中 AI 弹窗重设计（Agent/模型选择）

## Goal

重设计编辑器选中代码后的 AI 弹窗，解决两个问题：
1. 交互不友好（多次点击、窄单行输入、无快捷键、看不到派发目标）；
2. 无法选择处理该请求的 Agent 与模型。

## Background（已确认事实）

- 现组件 `src/features/editor/components/SelectionToolbar.tsx`：纯文字按钮行（Ask / Explain / Review / Fix / Copy / Close）；
  Ask 需二次点击才出现 `w-56` 单行输入框。
- 派发链：`useFileEditorState.handleEditorAction` → `useEditorAgentActions.sendToAgent` → 前台 Agent CLI 终端
  （`foregroundAgentCliTab`）；无终端时显示 "Open Agent Terminal"，固定用 `activeProject.selected_agents[0]`。
- 运行中的 CLI TUI 无法切换模型；`AgentConfig` 无启动时指定模型的参数。
- Agent Chat 原生支持 Agent + 模型：`openAgentChatTab`（`agent-chat/api/openChatTab.ts`）+ tab data `modelId`
  + `useAgentModels`；`handleSend` 携带 `modelId` 懒启动会话（`agent-chat/hooks/useAgentChat.ts:267`）。
- 已有 Chat 的注册表投递 `insertAgentInput` 只插入 composer 不发送，且 composer 仅在 tab 激活时挂载。
- ⌘K 在应用内未被占用。

## 已定决策

| # | 决策 | 结论 |
| --- | --- | --- |
| D1 | 派发通道 | 两者都支持：已打开的 CLI 终端 / 已打开的 Chat tab / 新建 Chat（Agent + 模型）；另保留现有「新建 Agent 终端」能力（模型不可选） |
| D2 | 交互形态 | 紧凑胶囊「✦ Ask AI ⌘K」→ 点击或 ⌘K 展开为面板；全键盘（⌘↵ 发送、Esc 收起） |
| D3 | Chat 发送方式 | 面板内「自动发送」开关，记住偏好；CLI 终端目标恒直接发送 |
| D4 | 默认目标 | 按项目记住上次的 目标 / Agent / 模型；上次目标失效 → 前台 CLI 终端 → 新建 Chat |

## Requirements

- R1 选中非空文本后，选区附近显示紧凑胶囊：Ask AI（含 ⌘K 提示）、复制、关闭。
- R2 点击胶囊或在编辑器按 ⌘K（Win/Linux Ctrl+K；仅选区非空时）展开面板，焦点进入输入框。
- R3 面板包含：选区位置标签、Explain / Review / Fix 快捷动作、多行输入框、目标选择、（视目标）Agent 与模型选择、（Chat 类目标）自动发送开关、发送按钮。
- R4 键盘：⌘↵/Ctrl↵ 发送输入内容；Esc 先收起为胶囊，再按 Esc 关闭；空输入不可发送。
- R5 目标候选 = 本 workspace 所有 Agent CLI 终端 + 所有 Agent Chat tab + 新建 Chat + 新建终端，顺序遵循现有 tab 视觉序。
- R6 模型选择仅对「新建 Chat」可用；按模型目录状态显示可选列表或原因（会话内可选 / 不支持 / 加载失败可重试）。
- R7 派发语义：CLI 终端 → 写入并提交；Chat（已有/新建）→ 激活该 tab，自动发送开则发送、关则仅预填；Chat 正在输出时只预填。
- R8 偏好（上次目标、新建 Chat 的 Agent/模型、自动发送）按项目持久化，重启后恢复；失效目标按 D4 回落。
- R9 派发失败时面板保留并显示错误，不静默；成功后关闭面板并清除选区提示。
- R10 诊断 UI（Problems 面板 / hover）的 AI 动作行为不变。

## Acceptance Criteria

- [x] AC1（R1/R2）选中文本 → 出现胶囊；按 ⌘K → 面板展开且输入框获得焦点；无选区时 ⌘K 不被拦截。
- [x] AC2（R4）输入问题按 ⌘↵ 发送；Esc 一次回到胶囊，两次关闭；空输入时发送按钮禁用。
- [x] AC3（R5）同时打开 2 个 CLI 终端 + 1 个 Chat 时，目标列表列出全部 3 个 + 2 个新建项，顺序与 tab 栏一致。
- [x] AC4（R6）选「新建 Chat」+ 某 Agent + 某模型 → 新 Chat tab 打开，使用该模型（tab data `modelId` 正确），自动发送开时消息已发出。
- [x] AC5（R7）选已有 Chat、自动发送关 → 该 tab 被激活，文本在输入框中未发送；该 Chat 输出中时即使自动发送开也只预填。
- [x] AC6（R7）选已有 CLI 终端 → 文本写入该指定终端（非仅前台终端）并提交。
- [x] AC7（R8）重启应用后打开面板，默认选中上次目标与 Agent/模型；上次 tab 已关闭时回落到前台 CLI 终端，无终端时回落到新建 Chat。
- [x] AC8（R9）派发失败（如 Agent 命令无法解析）时面板显示错误信息且不关闭。
- [x] AC9（R10）Problems 面板的 Explain/Fix 仍按原逻辑派发（现有测试保持通过）。
- [x] AC10 `pnpm check:quick` 通过；新增纯函数 100% 分支覆盖。

## Out of Scope

- 为 CLI 终端新增启动时指定模型（`model_args`）。
- Diff 视图的选区 AI（`git/components/diff/SelectionActionBar.tsx` / `ReviewInstructionPopover.tsx`）—— 后续可复用本面板。
- 在面板内展示 AI 回复（结果仍在终端 / Chat tab 中查看）。
- 新增除 Explain / Review / Fix / Ask 外的动作或自定义动作。

## 实现与验证记录（2026-12-07）

- 两批 trellis-implement + trellis-check 完成；AC1–AC9 有单测支撑，AC10 的 `pnpm check:quick` 18/18 护栏通过（0 违规 / 0 失效）。
- 检查阶段修复的关键缺陷：CLI 目标原先只粘贴不提交（`insertToTerminalTarget` 新增 `submit`）；多行文本会在第一个换行处提前提交，改为复用 `pasteIntoAgent` 两笔协议；模型目录改问落定 agent；未指定 Agent 时不透传外来 modelId。
- 顺手修复：`ProjectSwitcherItem` 的 document 级 Esc 增加 `defaultPrevented` 让路。
- 未覆盖：真实 Chat composer / PTY 的手动验证（需 `pnpm tauri dev`）；后台 streaming tab 的自动发送边界已登记为后续独立任务。
