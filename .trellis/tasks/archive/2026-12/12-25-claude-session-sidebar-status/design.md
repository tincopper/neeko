# 设计：Claude 会话侧栏状态与高亮修复

两个缺陷彼此独立（后端状态仲裁 / 前端行内 UI 状态），可以一次提交，但设计分开写。

---

## 一、回合中途 Enter 丢绿点（后端）

### 根因

`Registry::report_terminal_input`（`src-tauri/src/live_sessions/registry.rs`）对**所有**终端一视同仁：

```
report_terminal_input(session_id, line)
  → report_user_input(session_id, title)
    → mark_entry_user_activity(entry)
        turn += 1
        observations.clear()
        state = arbitrate([], turn) = Unverified
```

它把「终端里出现一次回车」等价于「新一轮开始」。这条假设只对**纯 shell** 成立：
纯 shell 没有结构化状态来源，Enter 是唯一的轮次边界（`live-sessions-state.md` 规则 9）。

对 **agent 终端**（`agent_id` 非空）不成立：

- Claude Code 的 TUI 在回合进行中也会收到 Enter（排队消息 / 权限与 Ask 弹窗确认 / 空回车），
  但只有真正提交 prompt 时才触发 `UserPromptSubmit` hook → `turn_started`。
- agent 终端的字节活动不参与推断（`bytes_carry_evidence = false`），Claude 也没有 CLI
  自报通道（`agent/cli_status.rs` 只有 codex 的 OSC 7501）。
- 于是 `observations.clear()` 之后没有任何来源再把状态推回 `Running`，直到本轮 `Stop`
  （`turn_completed`）→ `Ready`。

### 方案

**按 `agent_id` 分流**（与 `report_terminal_input` 现有的标题裁决同一条判据）：

| 会话形态 | 终端 Enter 的语义 |
| --- | --- |
| 纯 shell（`agent_id = None`） | 轮次边界：`turn += 1`、清观察、重新仲裁（**不变**） |
| agent 终端（`agent_id = Some`） | **只置 `has_user_input` 可见性**；不翻轮、不清观察、不改 `state`、不写标题 |

实现：`report_terminal_input` 的 `match` 里 agent 分支调新的私有方法
`report_agent_terminal_input(session_id)`：

- `line_has_ended(entry)` → `false`（与既有终态守卫同口径）；
- `has_user_input` 已为 `true` → `false`（不 bump、不写盘 —— 顺带消掉 agent TUI 每次
  Enter 的版本抖动与一次 SQLite 写）；
- 否则置 `has_user_input = true` + `updated_at` → `true`。

身份升级（`promote_agent_identity`）仍先于分流执行，顺序不变（「先升级身份，再裁决」）。
升级返回的 `promoted` 仍并入返回值（升级本身是可见变化）。

### 为什么不是「记一条 Running」

`mark_entry_user_activity` 的注释已经写明：用户输入不能直接宣称 `Running`（纯 PTY 没有
更高 rank 的来源推翻它）。agent 终端的正确做法是**不碰状态**——轮次与状态都由 hook /
CLI 自报决定。

### 影响与回滚

- 已装 hook 的 agent（claude / pi / codex / opencode…）：回合边界由 `turn_started` 提供，
  行为等价且更准确；回合中途 Enter 不再掉状态。
- 未装 hook 的 agent：状态本来就恒为 `Unverified`（无观察），Enter 不再翻轮但无可见差异。
- codex（OSC 7501）：Enter 不再把 `working` 自报清掉。
- 回滚点：`report_terminal_input` 的分流一行（`Some(_) => self.report_agent_terminal_input(..)`）。

### 测试

`src-tauri/src/live_sessions/registry/tests.rs`（`terminal_input` 模块）：

- 新增：agent 终端 `report_authoritative(TurnStarted)` → `Running` 后调 `report_terminal_input`
  → 状态仍 `Running`、`turn` 不变、`observations` 非空（回归钉子；改回旧实现即红）。
- 新增：agent 终端首次 `report_terminal_input` 置 `has_user_input`；再次调用返回 `false`
  且 `version()` 不涨（幂等）。
- 既有：`authoritative_completion_ignores_output_until_user_input` /
  `authoritative_approval_waits_for_user_activity` / `state_always_equals_the_arbitrated_result`
  等用纯 shell 夹具，保持绿（纯 shell 契约不变）。

### 文档同步

`.trellis/spec/backend/live-sessions-state.md` 规则 9 补一句：用户输入是**纯 shell** 的
轮次边界；agent 终端的轮次边界来自 hook / CLI 自报，终端 Enter 只置可见性。

---

## 二、会话行假高亮（前端）

### 根因

`SessionListRow` 用 `useSessionRowOverlay` 的本地状态 `showActions = menuOpen || actionsFocused`
控制「动作槽强制显示 + 行铺 `bg-bg-hover` + 元信息隐藏」。两条路径会让它卡死为 `true`：

1. **`actionsFocused` 被 Radix 的「关闭回焦」点亮**
   - `DropdownMenuContent`（modal）在关闭时 `onCloseAutoFocus` 调 `triggerRef.current?.focus()`；
   - 焦点进入 `HoverActionSlot` wrapper → React `onFocus` → `setActionsFocused(true)`；
   - WKWebView 下点击非聚焦元素不会 blur，行一直保持 `bg-bg-hover`、`⋯` 常显。
2. **`menuOpen` 在 Rename 路径永远不复位**
   - `DropdownMenuItem.onSelect` 走 `dispatchDiscreteCustomEvent`（内部 `flushSync`）；
   - `setDraft(session.title)` 同步把行切到改名分支（early return），`DropdownMenu` 被卸载；
   - Radix 的 `onClose` 落在已卸载的菜单上，`onOpenChange(false)` 不再回调 → `menuOpen = true` 永久保留；
   - 改名提交/取消后回到普通渲染，行永久 `bg-bg-hover`（`blur()` 也清不掉）。

两条叠加即可出现「多行同时高亮」；本地 state 不随切项目清理 → 「切换项目后仍高亮」。

### 方案

1. **`showActions` 只由 `menuOpen` 驱动**（`useSessionRowOverlay` 删掉 `actionsFocused` /
   `handleActionsFocus` / `handleActionsBlur`）。
   - 键盘聚焦仍由 `HoverActionSlot` 既有 CSS `focus-within:opacity-100` 兜底显示动作槽；
   - `SessionListRow` 的元信息补 `group-focus-within/session:opacity-0`，聚焦时同样淡出；
   - `HoverActionSlot` 的 `onFocus` / `onBlur` props 只有这一处消费者，一并删除（不留死接口）。
2. **Rename 前显式关菜单**：`SessionListRow` 抽 `startRename()`（`setMenuOpen(false)` +
   `setDraft(session.title)`），双击与菜单项 Rename 共用。不再依赖「卸载后 Radix 还会回调」。
3. **指针关闭菜单不抢回焦点**：`SessionRowMenu` 记录打开方式（trigger `onPointerDown`
   → pointer，`onKeyDown` → keyboard），`DropdownMenuContent` 的 `onCloseAutoFocus` 在
   pointer 打开时 `event.preventDefault()`（键盘打开仍回焦触发按钮，a11y 不退化）。
   这消除 WKWebView 下 `focus-within` 常亮的残留。

### 测试

`src/features/live-sessions/components/__tests__/SessionList.test.tsx`：

- 更新「键盘聚焦」用例：改为断言 `HoverActionSlot` 的 `focus-within` 类与 meta 的
  `group-focus-within/session:opacity-0` 类，并断言聚焦不再让行铺 `bg-bg-hover`。
- 新增回归：
  - Escape 关菜单后行无 `bg-bg-hover`、动作槽非 forceShow；
  - 点外部关菜单后同上；
  - 菜单选 Rename → 提交后行无 `bg-bg-hover`（`menuOpen` 复位回归）；
  - 菜单选 Rename → 取消（Escape）后同上。
- `src/shared/components/__tests__/HoverActionSlot.test.tsx`：删掉/调整 `onFocus`/`onBlur`
  相关断言（如有）。

### 风险与回滚

- 行在键盘聚焦时不再铺 `bg-bg-hover`（仅动作槽浮现 + meta 淡出）；视觉影响小，
  换取状态机只有一个来源。
- 回滚：恢复 `useSessionRowOverlay` 的 `actionsFocused` 与 `startRename` 两处即可。
