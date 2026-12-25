# 修复 Claude 会话侧栏状态与高亮：回合中途 Enter 丢绿点、会话行动作槽卡死

## Goal

修复 Claude 会话在左侧项目会话列表里的两个独立显示缺陷：

1. **回合中途 Enter 丢绿点**：回合进行中在 Claude TUI 里按 Enter（排队消息 / 弹窗确认 / 空回车），后端把这条终端输入当「新一轮开始」，清掉本轮唯一的 `Running` 观察 → 状态掉到 `Unverified` → 侧栏不画点，直到本轮 `Stop` 才恢复。
2. **会话行假高亮（多行同时亮、切项目不灭）**：`SessionListRow` 的行尾动作槽 `showActions` 卡死为 `true` → 行铺 `bg-bg-hover`、`⋯` 常显、元信息隐藏，看起来像高亮。它是组件本地 state，切换项目不会清。

## Requirements

### R1 回合中途 Enter 不得清掉运行中状态（后端）

- 对 **agent 终端**（`agent_id` 非空，如 `claude-code`）：`Registry::report_terminal_input` 只置 `has_user_input`（可见性），**不**推进 `turn`、不清空 `observations`、不改 `state`、不写标题。
- 轮次边界由结构化来源决定：hook 的 `turn_started`（`UserPromptSubmit`）/ CLI 自报（OSC 7501）；它们本身也会置 `has_user_input`。
- **纯 shell**（`agent_id` 为空）保持现有「Enter = 轮次边界」行为（它没有 hook 来源）。
- 影响面：Claude 回合中途 Enter 后状态仍为 `Running`（绿点保持），`Stop` → `turn_completed` → `Ready`；权限弹窗按 Enter 确认不再把状态清成 `Unverified`。

### R2 会话行不得假高亮（前端）

- 菜单关闭（Escape / 点外部 / 选中项）后，行不得残留 `bg-bg-hover`、`⋯` 强制显示、元信息隐藏。
- 菜单选 **Rename** 时 `DropdownMenu` 被同步卸载（行切到改名分支），`menuOpen` 必须被显式复位；改名提交/取消后行恢复普通渲染且不高亮。
- 键盘 Tab 聚焦 `⋯` 仍能看到动作槽（现有 CSS `focus-within` 兜底）。
- 指针关闭菜单后 Radix 不得把焦点抢回触发按钮（避免 WKWebView 下 `focus-within` 常亮）。

### R3 回归覆盖

- 后端：agent 终端回合中途 `report_terminal_input` 保持 `Running` 且观察不被清；纯 shell 既有行为不变（既有用例全绿）。
- 前端：Escape 关菜单、点外部关菜单、Rename 提交三条路径后行不再高亮；键盘聚焦仍可见动作槽。

## Acceptance Criteria

- [ ] AC1 Claude 会话回合进行中按 Enter（含排队 / 空回车），`state` 仍为 `Running`、侧栏显示绿点；`Stop` 后变 `Ready` 绿点熄灭。
- [ ] AC2 纯 shell 终端按 Enter 仍是轮次边界（`turn += 1`、清观察、重新仲裁），既有用例全绿。
- [ ] AC3 任意会话行打开 `⋯` 菜单后关闭（Escape / 点外部 / Rename 提交或取消），行不再有 `bg-bg-hover`、动作槽不再 forceShow。
- [ ] AC4 多行依次操作 `⋯` 菜单后不会出现多行同时高亮；切换项目后旧行高亮不残留。
- [ ] AC5 `pnpm check:quick` 通过。

## Notes

根因证据（2026-12-25 真机 + 日志 + 临时探针）：

- `~/.neeko/neeko.log` 13:39:31 `hook turn_started → 986707ae Unverified → Running (turn 13)`；
  13:40:25 `session_cursors.last_activity` 更新但无 hook/registry 日志 —— 唯一不打日志的写者是
  `report_user_input`（终端 Enter 上报）；之后直到截图（Processing 4m42s）无任何 hook 事件，状态停在 `Unverified`。
- 13:34:43 `Ready (turn 6)` → 13:37:42 `hook turn_started (turn 11)`：中间 4 次 turn 递增全部来自 Enter，无 hook。
- 前端探针（jsdom）：菜单 Escape 关闭后行仍 `bg-bg-hover`（焦点回到触发按钮 → `actionsFocused`）；
  Rename 提交后行仍 `bg-bg-hover` 且 `blur()` 也不清（`menuOpen` 卡死）；点外部关闭同样残留。
