# 应用重启时恢复之前打开的页面

## Goal

应用重启后，让用户回到上次正在使用的页面和必要的项目导航上下文，减少重新定位的操作。

## Confirmed Background

- 启动流程已从 session 恢复上次活动项目，以及仍存在的本地 worktree：`src/features/session/hooks/useSessionBootstrap.ts`。
- 当前 session 持久化包含 `active_project_id` 和 `worktree_state`，不含应用中心页或编辑器 tab：`src/shared/types/session.ts`。
- 中心页状态（普通工作区、Settings、Library、Tasks）由 `appViewStore` 保存在内存中，启动默认值为 `normal`：`src/shared/store/appViewStore.ts`。
- 编辑器 tab 和布局由非持久化的 `editorStore` 管理，目前没有重启恢复写入路径：`src/shared/store/editorStore.ts`、`src/shared/store/editorTabSelectors.ts`。
- Tab 类型包含文件、终端、Agent Chat、对话历史、浏览器等；恢复不同类型可能需要重新读取文件或重建/接回会话，不能只恢复 tab 元数据。

## Requirements

- R1：启动后恢复上次所在的中心页面（普通工作区、Library、Tasks 或 Settings），并保留现有的活动项目/worktree 恢复行为。
- R2：恢复此前打开的工作 tab、当前前台 tab 与 tab 布局；文件按路径从磁盘重新打开，不保证恢复崩溃/强制退出前的未保存编辑内容。
- R3：终端和 Agent Chat tab 通过持久化的 session id 关联现有 live session；启动后使用现有 session 恢复入口重建页面。旧终端进程和输出不伪造为仍在运行，也不直接回放旧 PTY；无法匹配的 session 可跳过。
- R4：恢复失败、记录损坏或项目/worktree/tab 目标失效时，应用仍须正常启动并安全回退，不得卡在 SplashScreen。
- R5：切换项目即持久化激活项目；**局部保存不得重置其它会话字段**（`worktree_state` / `sidebar_width` / `active_project_id`）。

## Acceptance Criteria

- [x] AC1：干净退出并重启后，回到上次所在的中心页面、项目/worktree，并恢复此前打开的工作 tab、前台选择和可恢复布局。
  - 自动覆盖：`useOpenPagesRestore.test.ts`（布局 id 映射、中心页恢复）、`editorStore.restoreLayout.test.ts`。
  - 真机已验证（2026-12-25，用户确认）：手工重启后页面 / tab / 布局恢复。
- [x] AC2：文件 tab 从当前磁盘内容重开；不承诺恢复尚未落盘的编辑缓冲区。
  - 自动覆盖：`openPagesSnapshot.test.ts`（内容 / `isDirty` / `savedContent` 不落盘）、
    `useOpenPagesRestore.test.ts`（从 `readFileContent` 重建，`isDirty === false`）。
  - 已知取舍：untitled tab 不持久化（没有地址，恢复只会是空草稿）。
- [x] AC3：终端和 Agent Chat tab 能通过对应的 live session id 找到恢复目标，并复用现有 resume/recreate 流程；已结束的旧 session 仍按 `Stopped` 事实处理，不被伪装成运行中。
  - 自动覆盖：`useOpenPagesRestore.test.ts`（id + kind + 单元三重匹配、缺失 / kind 不符时跳过）、
    `sessionTabFactory.test.ts`（返回实际 tab id）。
  - 恢复动作仍由 `recreateSessionTab` 决定，页面恢复层不拼 `taskCommand` / resume 参数。
- [x] AC4：记录损坏、项目或 worktree 已移除、tab 资源不可用或 live session 不存在时，跳过无效目标并回退到有效页面，应用仍能启动。
  - 自动覆盖：`openPagesSnapshot.test.ts`（损坏 JSON / 未知版本 / 非法 kind / 幽灵布局 id / 超限）、
    `useOpenPagesRestore.test.ts`（文件缺失、worktree 已删、会话缺失、恢复异常仍标记完成）。
  - 恢复**不参与 splash 门控**：`restored` 只决定何时开始写快照。
- [x] AC5：无有效恢复记录或首次启动保持现有默认行为。
  - 自动覆盖：`useOpenPagesRestore.test.ts`（无快照 / 损坏快照直接完成，不建 tab）、
    `useOpenPagesPersistence.test.ts`（未启用时不写盘）。

- [x] AC6：切换项目后重启，应用回到该项目（含非 git 项目）。
  - 自动覆盖：`storage_test.rs`（合并写入保留其它字段、激活 id 往返）、
    `useSessionBootstrap.test.ts`（`loadSession` 先落地的竞态、非 git 项目恢复）。
  - 真机已验证（2026-12-25，用户确认）：切换项目后重启回到该项目。

### 已知取舍（不在本任务范围内）

- **untitled 文件 tab 不恢复**：它没有资源地址，内容也不落盘；恢复出来只会是空草稿，
  既不能还原输入又给布局添噪声。
- **合并 diff 只恢复单文件视图**：`combinedFiles` 体积不可控，且恢复后组件会自己重新拉取。
- **`lastTabActivation` 不持久化**：缺失时回落到布局派生的前台，语义等价。
- **中心页为 `settings` 时也会恢复**：与 R1 一致；如果用户反馈「重启总回到设置页」，
  再考虑把 `settings` 排除在恢复范围外。

### R5 的根因（两个各自独立的缺陷）

1. **切换项目从不落盘**：`handleSelectProject` 只调 `set_active_project`，而
   `sessions.json` 只在别的动作（加项目 / 选 worktree / 拖侧栏）顺带 `save_session` 时才更新。
2. **局部保存会重置其它字段**：后端 `save_session` 与项目变更的 `notify_persist` 都用
   `create_session_from_projects` **整份重建**，把 `active_project_id` / `worktree_state` /
   `sidebar_width` 一起清空。

只修 1 不修 2 的话，写进去的激活项目会被下一次项目变更（重命名 / 排序 / 换 agent）抹掉。

另有第三个缺陷：`useSessionBootstrap` 在 `git_info === null`（非 git 项目）时**先 return
再写激活态**，导致非 git 项目永远恢复不了选中状态。
