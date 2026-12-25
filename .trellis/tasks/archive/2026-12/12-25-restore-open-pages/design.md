# 技术设计：应用重启恢复打开页面

## 1. 设计目标与不变量

应用重启后恢复三类 UI 事实：

1. 中心页路由：`normal` / `settings` / `library` / `tasks`。
2. 工作 tab 集合、tab 归属、分屏 / pinned / dock 布局和前台选择。
3. 终端与 Agent Chat tab 对应的 live session 引用。

恢复记录只描述「上次 UI 想显示什么」，不复制 live session 的状态、标题、运行状态或输出。live session 仍由后端注册表和前端 `useLiveSessionsStore` 提供唯一事实；恢复记录只保存 `sessionId` 引用。启动时必须重新查询 live session，再决定是否重建 tab。

保持以下不变量：

- `WorkspaceSession` 是所有恢复地址的唯一身份值。快照保存 `{ projectId, worktreePath }` 分量，恢复时经 `WorkspaceSession.of` 重建，不从 `WorkspaceKey` 字符串手工拆装。
- `editorLayout` 仍是 tab 顺序、归属和前台的唯一来源。快照只保存布局 DTO；恢复后经 `editorStore` 的专用 mutator 写入，不直接改 store 内部结构。
- 恢复失败是逐 tab 隔离的。单个文件、session 或远程资源失败只丢弃该 tab，不影响其它 tab 或 SplashScreen 退出。
- 恢复只执行一次。恢复完成前禁止空的运行时 store 覆盖 localStorage 快照；恢复完成后才安装持久化订阅。

## 2. 持久化边界

### 2.1 存储位置

页面快照使用 Tauri WebView 的 `localStorage`，键名固定为 `neeko.open-pages.v1`。

选择理由：

- 这是 UI 恢复记录，和已有 `uiStateStore` 的 dock 布局一样属于 WebView 级 UI 状态。
- `sessions.json` 已经持有活动项目和 worktree；`agent_sessions.db` 已经持有 live session。页面快照只需引用它们，不需要让 Rust 解析前端 tab 联合类型。
- 页面快照不依赖关闭事件才能成立：编辑器 / 路由变化会持续防抖写入，因此正常退出、窗口崩溃或强制结束后都尽量保留最近一次页面状态。
- 避免把文件内容、浏览器状态或前端函数写入 Rust session schema，也避免项目自动保存时覆盖页面快照。
- localStorage 读写失败时直接按「无恢复记录」处理；不会阻塞应用启动。

快照只保存受控的轻量 DTO，写入前限制：最多 256 个 tab、单个 tab 字段长度受限、序列化结果超过 512 KiB 时保留旧快照并记录前端错误。文件内容、聊天消息、终端输出、浏览器历史栈、composer 草稿、队列 prompt 和回调函数均不落盘。

### 2.2 快照形状

```ts
interface PersistedOpenPagesSnapshot {
  version: 1;
  appView: string;
  spaces: PersistedPageSpace[];
}

interface PersistedPageSpace {
  workspace: { projectId: string; worktreePath: string | null };
  tabs: PersistedPageTab[];
  layout: PersistedEditorSplitLayout;
}

```

`PersistedEditorSplitLayout` 与 `EditorSplitLayout` 同形，但只接受布局数字和 tab id 数组；恢复时重新校验数组、去重、激活 id 和 split 状态。

`PersistedPageTab` 是按 `TabData.kind` 收口的 DTO：

| kind | 持久化字段 | 恢复方式 |
| --- | --- | --- |
| `file` | path、展示名、只读 / 来源等可重建元数据 | 用 `WorkspaceSession + filePath` 重新 `readFileContent`；内容和 dirty 状态取当前磁盘 |
| `terminal` | tab 标题、agent id、对应 live session id（来源于 `ptySessionId`） | 按 session id 在 live 快照中查找，调用 `recreateSessionTab`；Stopped 行走现有 resume / 纯 shell history 恢复 |
| `agent-chat` | tab 标题、agent id、模型 id、对应 live session id、`conversationId` | 按 chat session id 查找，调用 `recreateSessionTab`；Stopped 行走现有 native resume |
| `conversation` | conversation id、agent id、标题 | 重新挂载会话正文视图，正文由 conversation API 读取 |
| `browser` | URL、favicon、标题 | 重建 tab，webview 继续懒创建；有 URL 时激活后重新导航 |
| `diff` | file path、文件名、`DiffRevision` | 重建 Diff 地址，数据由 Git API 重新读取 |
| `html-preview` | file path、文件名 | 先验证 / 读取文件，成功后重建 |
| `prDetail` | project id、PR 地址和展示字段 | 校验项目存在后重建，详情组件重新请求远端数据 |
| `team-board` / `team-task` | team id、task id、view / label | 校验结构和项目存在后重建，组件重新读取团队数据 |

不保存 `onResume`、`content`、`savedContent`、`isDirty`、PTY 输出缓存、`resumeFromSessionId`、`attachSessionId`、`pendingPrompt`、`queuedPrompts` 等一次性或运行时字段；terminal / Chat 的 session id 只作为恢复引用保存。恢复终端 / Chat 时由 live session factory 根据当前 live 快照重新生成恢复目标。

## 3. 写入链路

新增前端 hook `useOpenPagesPersistence`，由 `useAppShellData` 只安装一次：

```text
editorStore / appViewStore 变化
  → 读取当前状态 + live session 引用
  → serializeOpenPagesSnapshot（纯函数、剥离运行时字段）
  → 500ms debounce
  → localStorage.setItem('neeko.open-pages.v1', json)
```

- 订阅只观察 `editorStore` 和 `appViewStore`，不维护第二份运行时 tabs 或 live session 状态。
- editorStore 订阅按快照结构签名去重；文件内容回写只会触发比较，不会反复写入相同页面快照。
- 初次挂载不立即写空快照。
- `useOpenPagesRestore` 完成前不安装写订阅，防止启动空 store 覆盖上次记录。
- `localStorage` 解析失败、配额不足或 JSON 超限时保留旧值，错误只通过 `reportFrontendError` 记录。

## 4. 启动恢复链路

在 `useSessionBootstrap` 完成项目 session 加载后，由 `useOpenPagesRestore` 执行一次恢复；它不把恢复过程作为 SplashScreen 的永久依赖，并设置有界等待：

```text
load projects + restore active project/worktree
  → 等待 liveSessionsStore 初次 hydrate（有界）
  → 读取并 sanitize open-pages snapshot
  → 按空间恢复 tab
  → 按持久化 id 映射恢复 editorLayout
  → 设置 appView
  → 标记 restore complete，启用 persistence hook
```

live session hydrate 等待超时后：

- 文件和纯数据 tab 继续恢复；
- terminal / agent-chat 只在 live 快照中找到同 kind、同 `workspaceKey` 的 session 时恢复；
- 未匹配的 session tab 跳过；
- 恢复流程结束，应用照常可用。

### 4.1 Tab 恢复与 id 映射

普通 tab 可以保留持久化 tab id。terminal / agent-chat 由 `recreateSessionTab` 生成新 tab id，并返回该 id；恢复器维护 `persistedTabId → actualTabId` 映射。所有 tab 加载完成后，布局恢复器对五个 surface（left / right / pinned / docked.left / docked.right）逐项映射并过滤失效 id，再调用 `editorStore.restoreLayout`。

`restoreLayout` 在单次 store 更新中：

- 只接受当前注册表中存在的 tab id；
- 修复失效激活位和空 split；
- 恢复 `activeGroupId`、pinnedActive、docked active 和 ratio；
- 未被快照覆盖的 tab 落左组（恢复过程中新建的 tab 必须可达）；
- 左组为空而右组有内容时并回左组（否则渲染一片空 pane）；
- 没有有效 tab 时不创建空 tab 空间。

`lastTabActivation` **刻意不持久化**：它只服务「当前输入落在哪个 tab」的仲裁，缺失时
`selectCurrentTabId` 回落到 `selectActiveTabId`（布局派生的前台），而恢复后的前台本来就
来自布局 —— 两者等价，持久化它只是多一份会漂移的状态。

### 4.2 Terminal / Agent Chat

已有 `src/features/live-sessions/utils/sessionTabFactory.ts::recreateSessionTab` 是唯一的 session tab 重建入口，本任务扩展它返回新 tab id，保留现有创建策略：

- live session 仍在运行：走 attach；
- live session 已由启动恢复为 `Stopped`：终端走原生 resume / 纯 shell `resumeFromSessionId`，Chat 走 `resumeConversationId + resumeNativeSessionId`；
- 原生恢复能力缺失：沿用现有 factory 的安全降级；
- session id 不存在或 kind / workspace 不匹配：恢复器跳过，不伪造 tab 身份。

恢复出来的 session 仍会由现有 `TerminalView` / `AgentChatTabView` 在 tab 真正成为前台时挂载。不会在启动阶段批量创建旧 PTY 或把 `Stopped` 改成运行中。

## 5. 模块边界与文件落点

| 文件 | 责任 |
| --- | --- |
| `src/shared/utils/openPagesSnapshot.ts` | DTO、版本校验、序列化 / 反序列化、localStorage 读写、布局 sanitize |
| `src/app/hooks/useOpenPagesPersistence.ts` | editor/appView 订阅、debounce、去重、错误隔离 |
| `src/app/hooks/useOpenPagesRestore.ts` | 启动一次性编排（只做「什么时候开始 / 什么时候算结束」） |
| `src/app/hooks/open-pages/liveSessions.ts` | 有界等待 live session 首次 hydrate |
| `src/app/hooks/open-pages/restoreTabs.ts` | 单条 tab 的重建（kind 分支 + session 反查 + 读盘） |
| `src/app/hooks/open-pages/restoreSnapshot.ts` | 空间循环、worktree 存活判定、布局 id 映射、中心页切换 |
| `src/shared/store/editorStore.ts` | 新增 `restoreLayout` 这一条布局恢复 mutator |
| `src/features/live-sessions/utils/sessionTabFactory.ts` | `recreateSessionTab` 返回实际 tab id，继续拥有 session 重建策略 |
| `src/features/live-sessions/index.ts` | 把 `recreateSessionTab` 列为公开面（app 层跨 feature 只能走门面） |
| `src/app/hooks/useAppShellData.ts` | 接入恢复 / 写入两个 hook |
| `src-tauri/src/session/manager.rs` | `project_sessions_of` / `save_projects_preserving` / `save_session_from_client` |
| `src-tauri/src/session/commands.rs` | `save_session` 走合并写入 |
| `src-tauri/src/app_state.rs` | 项目变更回调用 `save_projects_preserving` |
| `src-tauri/src/project/commands.rs` | `set_active_project` 落盘 |
| `src/features/session/hooks/useSessionBootstrap.ts` | 等待项目列表；激活态先于 git 早退 |
| `src/shared/utils/__tests__/openPagesSnapshot.test.ts` | 快照纯函数、迁移、损坏输入和大小边界 |
| `src/app/hooks/__tests__/useOpenPagesRestore.test.ts` | 恢复编排、失效目标跳过、布局和 session 映射 |
| `src/app/hooks/__tests__/useOpenPagesPersistence.test.ts` | debounce、初次不覆盖、localStorage 失败 |
| `src/features/live-sessions/utils/__tests__/sessionTabFactory.test.ts` | factory 返回 id 与终端 / Chat 恢复入口回归 |

不改 Rust `SessionStore` schema：活动项目/worktree 继续使用 `sessions.json`，live session 继续使用现有 `agent_sessions.db`。本任务只消费这两个已有读接口。

## 5b. 激活项目的持久化（R5）

`sessions.json` 里 `active_project_id` 早就有，但之前**从不因为切换项目而写入**，而且
任何一次项目变更都会把它清空。修法分三层：

| 层 | 改动 | 理由 |
| --- | --- | --- |
| 后端投影 | `StorageManager::project_sessions_of`（唯一投影点） | `create_session_from_projects` 与合并写入共用一份映射 |
| 后端写入 | `save_projects_preserving` / `save_session_from_client` | 先读现有会话再合并；`sidebar_width` / `worktree_state` 的 `None` 表示「本次没改」，不是清空 |
| 后端触发 | `set_active_project` 更新内存槽后合并落盘 | 任何入口（侧栏点击 / 会话行跳转）都覆盖；失败只 warn |
| 前端恢复 | `useSessionBootstrap` 先 `await projectsReady`；激活态写在 git 早退之前 | 修「loadSession 先落地」与「非 git 项目永不恢复」两个竞态/顺序缺陷 |

**为什么不放在 open-pages 快照里**：激活项目已经由 `sessions.json` 拥有（后端 `boot` 会
校验 id 有效），再存一份就是第二份真相（红线 17）。

**为什么不在前端 debounce 调 `saveSession()`**：当时的 `save_session` 会整份重建、顺带清空
`worktree_state` / `sidebar_width`，调用它反而制造数据丢失。先修写入语义，触发点放后端。

## 6. 失败与回滚

- 快照版本未知：删除该 localStorage key，按默认页面启动。
- 单个空间地址无对应项目：丢弃该空间。
- 文件读取失败：丢弃该文件 tab。
- live session 缺失 / kind 不符 / workspace 不符：丢弃该 terminal / Chat tab。
- 远程资源加载失败：不阻塞启动；该 tab 保留可关闭的错误状态，下一次快照会继续记录当前 tab，用户关闭后才消失。
- 恢复器异常：捕获并报告，保持已有项目/worktree 状态，最后仍启用 persistence hook。
- **项目列表尚未加载时不超时放行**：此时 `projectsById` 为空，所有空间都会被当成「项目已删」
  跳过，随后的写盘会用一份没有 tab 的快照覆盖用户的好记录。因此恢复**等待**项目列表
  （`projectsCount > 0`）；代价是「用户真的一个项目都没有」时不启动恢复 —— 那种状态下本就没有
  页面可恢复，且一旦有项目会自愈。
- 回滚方式：删除恢复 hook 的组合根接线；旧 `editorStore` 和 `appViewStore` 默认行为不受影响，localStorage v1 可被忽略或清除。
