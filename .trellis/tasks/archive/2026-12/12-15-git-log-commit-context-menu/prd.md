# Git 日志提交右键菜单

## Goal

在**底部 Git 日志面板**（`components/log-page/`）与 **Git Control 的 History tab**（`components/gitlog/`）
的提交行上提供**同一套**右键菜单：共用同一份菜单项构建器与共享 `shared/components/ContextMenu`
（portal + 视口夹紧 + Escape/外部点击 + `disabled`/`action` 类型互斥）。

本次交付 **P0 可用项**；参考菜单（IntelliJ Git log commit context menu）中的其余项以**禁用占位**
呈现（不写假动作、不出现 "Coming soon" 假菜单）。

---

## 现状与约束

| 位置 | 现状 |
| --- | --- |
| 底部 Git 日志面板（`log-page/CommitRow.tsx`） | 无右键菜单 |
| Git Control History tab（`gitlog/CommitListItem.tsx` + `CommitRowMenu.tsx` + `useCommitMenu.ts`） | 手写 absolute 定位菜单，5 项全部 `disabled` + "Coming soon"；**不符合**「指针锚定菜单一律用 `shared/components/ContextMenu`」规范 |
| 共享菜单 | `src/shared/components/ContextMenu.tsx`：声明式 `items`、portal、夹紧、滚动、`disabled` 与 `action` 互斥 |
| 参考实现 | `features/git/components/branchContextMenuItems.ts`（纯函数 builder + 单测）+ `BranchSwitcherPanel.tsx` 接线 |
| 通知 | 应用统一通知 `notify(message, type)`（`@/shared/store/notificationStore`） |
| Agent 输入插入 | `insertToSessionAgent(session, text)`（`@/features/agent-chat/api/insertToSessionAgent`）：chat composer 优先 → Agent CLI 终端降级，**不提交**，返回真实成败 |
| 写操作寻址 | `ProjectCommands`（`WorkspaceSession` 寻址，Local/WSL/SSH 同路径） |

约束：

- 右键菜单**必须**复用 `shared/components/ContextMenu`；不得手写 fixed 定位菜单。
- 写操作经 `ProjectCommands` → Rust 命令层 → `common/git/operations/`（`GitTransport`，红线 1/6）。
- 错误提示统一走 `notify(error, 'error')`；不静默、不 `alert`。
- 菜单项顺序/分组对齐参考截图；未实现项 `disabled: true`（类型上不带 `action`）。

---

## Requirements

### R1 · 菜单触发与统一实现

- 两处提交列表（底部面板 `CommitRow`、History tab `CommitListItem`）右键提交行弹出菜单，锚点为鼠标位置。
- 右键同时**选中该行**（与左键点击选中的语义一致，但不触发左键的展开/折叠切换）。
- 两处共用同一纯函数 `buildCommitContextMenuItems(ctx)` 与同一套动作 hook / 对话框组件。
- 删除旧的 `gitlog/CommitRowMenu.tsx` 与 `gitlog/useCommitMenu.ts`。
- 禁用项不得带 `action`；点击无效果。

### R2 · P0 可用项

| # | 菜单项 | 行为 | 启用/禁用判据 |
| --- | --- | --- | --- |
| 1 | Copy Revision Number | 复制完整 commit hash 到剪贴板（`useCopyToClipboard`） | 恒可用 |
| 2 | Add to Agent Context | 将 commit id + 提交信息**插入**当前工作区 agent 输入框（composer 优先 → Agent CLI 终端），**不自动发送**；无 agent 目标时降级剪贴板 + 通知 | 恒可用 |
| 3 | Cherry-Pick | `commands.cherryPick(hash)` | 恒可用 |
| 4 | Checkout Revision | `commands.checkoutDetached(hash)`（`ProjectCommands` 需补该方法） | 恒可用 |
| 5 | Reset Current Branch to Here... | 先选 reset 模式（Soft / Mixed / Hard）再确认执行 `commands.resetToCommit(hash, mode)`；Hard 为危险操作（危险确认文案） | 恒可用 |
| 6 | Revert Commit | `commands.revert(hash)` | merge commit（`parents.length > 1`）禁用 |
| 7 | Undo Commit... | `commands.undoCommit()`（`git reset --soft HEAD~1`） | 仅 HEAD 提交（`hash === headHash`）且非根提交（`parents.length > 0`） |
| 8 | New Branch... | 输入分支名 → `commands.createBranch(name, hash)` | 恒可用 |
| 9 | New Tag... | 输入标签名 + 说明 → `commands.createTag(name, message, hash)`（后端补 `target` 参数） | 恒可用 |
| 10 | Go to Child Commit | 在当前已加载列表中找到以该 commit 为父的提交（`parents.includes(hash)`，取列表第一条）→ 选中并滚动可见 | 找不到子提交时禁用 |
| 11 | Go to Parent Commit | 选中 `parents[0]` 并滚动可见 | 无父提交或 `parents[0]` 不在当前已加载列表时禁用 |

菜单分组（对齐截图，分隔线位置）：

1. Copy Revision Number / Add to Agent Context / Create Patch... / Cherry-Pick
2. Checkout Revision / Show Repository at Revision / Compare with Local
3. Reset Current Branch to Here... / Revert Commit / Undo Commit...
4. Edit Commit Message... / Fixup... / Squash Into... / Drop Commit / Interactively Rebase from Here... / Push All up to Here...
5. New Branch... / New Tag...
6. Go to Child Commit / Go to Parent Commit
7. View in browser

### R3 · 禁用占位（不实现，`disabled: true`）

- Create Patch...
- Show Repository at Revision（明确延后：语义为「项目副本，内容为当前 revision」，本轮不做）
- Compare with Local
- Edit Commit Message...
- Fixup...
- Squash Into...
- Drop Commit
- Interactively Rebase from Here...
- Push All up to Here...
- View in browser

### R4 · 写操作后的刷新与反馈

- 任何写操作（Cherry-Pick / Checkout Revision / Reset / Revert / Undo Commit / New Branch / New Tag）成功后：
  - 刷新当前提交列表（底部面板 `query.refresh` + `refTree.refresh`；History tab `refresh` + git info 刷新）；
  - 刷新 HEAD hash（菜单启用判据）。
- 写操作失败：`notify(String(err), 'error')`；不静默、不清空选中/过滤；对话框保持打开允许修正后重试。
- 对话框提交期间禁用确认按钮，防重复提交。

### R5 · Add to Agent Context 文本与落地

- 文本格式（纯函数 `formatCommitForAgent(commit)`）：
  ```
  Commit: <full hash>
  <commit message>
  ```
- 落地顺序：`insertToSessionAgent(workspace, text)`（composer 优先 → Agent CLI 终端，**不提交**）。
  - 成功：`notify('Added commit <short_hash> to agent input', 'info')`。
  - 失败（无目标/未就绪）：降级 `useCopyToClipboard(text, 'commit context')`，成功则
    `notify('Copied commit context to clipboard', 'info')`。

### R6 · 跨环境与通知

- 所有写操作通过 `ProjectCommands`（`WorkspaceSession` 寻址）—— Local / WSL / SSH 一致。
- 统一通知出口 `notify`；不使用 `alert` 或自定义 toast。

---

## Acceptance Criteria

- [ ] 底部 Git 日志面板与 Git Control History tab 的提交行右键均弹出同一菜单（同一 builder，项/分组/禁用态一致）。
- [ ] 菜单经 `shared/components/ContextMenu` 渲染；旧 `CommitRowMenu.tsx` / `useCommitMenu.ts` 已删除；仓库中无提交行的手写定位菜单。
- [ ] R2 的 11 个 P0 项行为符合表格；禁用项无 `action`、点击无效果。
- [ ] R3 的 10 项以禁用占位出现，顺序与分组对齐截图。
- [ ] 写操作成功刷新列表 + ref tree + HEAD hash；失败 `notify(..., 'error')` 且不静默。
- [ ] Add to Agent Context 只填输入框不发送；无目标时剪贴板兜底 + 通知。
- [ ] 右键同时选中该行；不触发左键展开/折叠切换。
- [ ] 单测覆盖：builder 全部启用/禁用判据、`formatCommitForAgent`、动作分发与写失败通知、对话框提交、两处列表右键接线。
- [ ] `pnpm check:quick` 通过。

---

## Notes

- 非目标（本轮不做）：P1/P2 功能（Create Patch / Compare with Local / Edit Commit Message / Push up to Here / View in browser / Fixup / Squash / Drop / Interactive Rebase / Show Repository at Revision）。
- 快捷键盘提示（截图中的 `⌥⇧⌘C`、`F2` 等）本轮不实现按键绑定，**不显示**虚假快捷键文案。
- 右键菜单项数量较多（21 项 + 分隔线），`ContextMenu` 已有 `max-height` + 滚动兜底。
