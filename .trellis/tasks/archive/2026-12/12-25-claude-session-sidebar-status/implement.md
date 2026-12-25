# 实施计划：Claude 会话侧栏状态与高亮修复

> TDD：每条改动先写失败用例并确认 Red，再实现到 Green，最后跑 `pnpm check:quick`。

## 0. 准备

- [ ] 读 `src-tauri/AGENTS.md`（Rust 侧红线）与 `src/AGENTS.md`（前端侧红线）。
- [ ] 读 `.trellis/spec/backend/live-sessions-state.md` §3 规则 9 与 §4 矩阵。

## 1. 后端：agent 终端 Enter 只置可见性（R1）

- [ ] **Red**：`src-tauri/src/live_sessions/registry/tests.rs` 的 `terminal_input` 模块新增：
  - `agent_terminal_enter_mid_turn_keeps_running`：注册 agent 终端 →
    `report_authoritative("t1", None, Signal::TurnStarted)`（`Running`）→
    `report_terminal_input("t1", "")` → 断言 `state == Running`、`turn` 不变、
    `observations` 非空（旧实现下 `state == Unverified`，红）。
  - `agent_terminal_input_is_visibility_only_and_idempotent`：首次调用置
    `has_user_input` 且返回 `true`；第二次返回 `false` 且 `version()` 不涨。
- [ ] `cargo test -p neeko-lib live_sessions::registry::tests::terminal_input` 确认 Red。
- [ ] **Green**：`src-tauri/src/live_sessions/registry.rs`：
  - `report_terminal_input` 的 `title` 分流改为按 `agent_id` 分派：
    `None => self.report_user_input(session_id, line)`，
    `Some(_) => self.report_agent_terminal_input(session_id)`；
  - 新增私有 `report_agent_terminal_input`（`line_has_ended` 守卫；`has_user_input`
    已为 `true` 返回 `false`；否则置位 + `updated_at` → `finish(...)`）。
- [ ] 重跑 `terminal_input` 模块 + 相邻既有用例（`agent_identity`、`state_always_equals_the_arbitrated_result`、
  `authoritative_completion_ignores_output_until_user_input`、`authoritative_approval_waits_for_user_activity`）确认绿。
- [ ] 更新注释：`report_terminal_input` 文档说明 agent 终端只置可见性、轮次边界归 hook / CLI 自报；
  `src/features/terminal/utils/inputTitle.ts` 的注释同步（「置可见性」不再说「清权威状态门」）。

## 2. 前端：会话行动作槽状态卡死（R2）

- [ ] **Red**：`src/features/live-sessions/components/__tests__/SessionList.test.tsx` 新增回归：
  - `菜单 Escape 关闭后行不再高亮`：打开菜单 → `Escape` → 行不含 `bg-bg-hover`、
    `session-row-actions` 不含 `opacity-100`（旧实现下为 `bg-bg-hover`，红）。
  - `点外部关闭菜单后行不再高亮`：打开菜单 → `pointerDown` + `click` 到 `document.body` → 同上。
  - `菜单 Rename 提交后行不再高亮`：打开菜单 → 点 `Rename` → 输入框回车提交 →
    行不含 `bg-bg-hover`（旧实现下 `menuOpen` 卡死，红）。
  - `菜单 Rename 取消后行不再高亮`：同上但输入框按 `Escape` 取消。
- [ ] `pnpm vitest run src/features/live-sessions/components/__tests__/SessionList.test.tsx` 确认 Red。
- [ ] **Green**：
  - `src/features/live-sessions/hooks/useSessionRowOverlay.ts`：删 `actionsFocused` /
    `handleActionsFocus` / `handleActionsBlur`，`showActions` 只等于 `menuOpen`。
  - `src/features/live-sessions/components/SessionListRow.tsx`：
    - 用新 hook 返回值；抽 `startRename`（先 `setMenuOpen(false)` 再 `setDraft`），
      双击与菜单 Rename 共用；
    - 移除 `HoverActionSlot` 的 `onFocus` / `onBlur`；
    - meta 类补 `group-focus-within/session:opacity-0`。
  - `src/shared/components/HoverActionSlot.tsx`：删除 `onFocus` / `onBlur` props；
    `src/shared/components/__tests__/HoverActionSlot.test.tsx` 同步（去掉 focus 透传断言，保留点击不冒泡）。
  - `src/shared/components/SessionRowMenu.tsx`：记录打开方式（trigger `onPointerDown` → pointer，
    `onKeyDown` → keyboard），`DropdownMenuContent` 的 `onCloseAutoFocus` 在 pointer 打开时
    `event.preventDefault()`（键盘打开仍回焦，a11y 不退化）。
  - 更新「键盘聚焦工具栏」用例：断言 `focus-within:opacity-100` 类与 meta 的
    `group-focus-within/session:opacity-0` 类；断言聚焦不再让行铺 `bg-bg-hover`。
- [ ] 重跑 SessionList / HoverActionSlot / UnitSessionList 测试确认绿。

## 3. 文档同步（spec）

- [ ] `.trellis/spec/backend/live-sessions-state.md` 规则 9 补 agent 终端例外（Enter 只置可见性，
  轮次边界归 hook / CLI 自报）。
- [ ] `.trellis/spec/frontend/state-management.md` 侧栏高亮段补「`showActions` 只由 `menuOpen` 驱动；
  聚焦靠 CSS `focus-within`；指针关闭菜单不回焦」一句。

## 4. 验证

- [ ] `pnpm check:quick`（静态检查 + 改动文件相关单测）。
- [ ] 真机手测：Claude 回合进行中按 Enter（排队 / 空回车）→ 侧栏绿点保持；`Stop` 后熄灭。
- [ ] 真机手测：打开 `⋯` 菜单 → Escape / 点外部 / Rename → 行不高亮；多行依次操作后无残留；
      切换项目后旧行不亮。

## 回滚点

- 后端：`report_terminal_input` 的 `Some(_)` 分支改回 `report_user_input`。
- 前端：恢复 `useSessionRowOverlay` 的 `actionsFocused` 与 `SessionListRow` 的 `onFocus`/`onBlur`。
