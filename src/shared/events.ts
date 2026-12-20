/**
 * Tauri Event 名称统一模块（前端侧单一事实源）。
 *
 * 与 `src-tauri/src/common/file/watcher/types.rs` 顶部的事件常量保持同步：
 * FILE_CHANGED_EVENT / FILE_TREE_CHANGED_EVENT / GIT_STATUS_SNAPSHOT_EVENT /
 * GIT_CHANGED_EVENT / GIT_PERF_SUGGESTION_EVENT。
 * 其余分组见各自文件头（LSP → `lsp/types.rs`、DAP → `dap/events.rs`、…）。
 * 禁止在业务代码中硬编码事件字符串。
 */

/** 文件内容变更事件：`file-changed` */
export const FILE_CHANGED_EVENT = 'file-changed';
/** Git 性能建议事件（G7，一次性）：`git-perf-suggestion` */
export const GIT_PERF_SUGGESTION_EVENT = 'git-perf-suggestion';
/** 文件树结构变更事件：`file-tree-changed` */
export const FILE_TREE_CHANGED_EVENT = 'file-tree-changed';
/** G2 事件协议 v2：versioned 全量 git-status 快照（单一权威，整体替换）：`git-status-snapshot` */
export const GIT_STATUS_SNAPSHOT_EVENT = 'git-status-snapshot';
/** Git 状态变更事件（worktree HEAD 外部变化等场景的主动刷新 fallback）：`git-changed` */
export const GIT_CHANGED_EVENT = 'git-changed';
/** Git 长操作（push/fetch/pull/commit）实时输出块：`git-operation-output`
 *（与 `src-tauri/src/git/events.rs` 常量保持同步） */
export const GIT_OPERATION_OUTPUT_EVENT = 'git-operation-output';

/** 应用内更新状态快照（整体替换）
 *（与 `src-tauri/src/updater/events.rs` 常量保持同步）：`updater://status` */
export const UPDATER_STATUS_EVENT = 'updater://status';

/** 应用关闭请求事件（后端阻止关闭后通知前端弹「确认退出」框）：`app-close-requested` */
export const APP_CLOSE_REQUESTED_EVENT = 'app-close-requested';

/** 通知点击回流事件（**仅 macOS 原生委托**使用）：载荷是 deep link 字符串，只触发路由，
 * 不新增列表条目（Windows/Linux 走插件 `onAction`，不经本事件）。
 * 与 `src-tauri/src/notification/dispatch.rs` 常量保持同步）：`notification-refocus` */
export const NOTIFICATION_REFOCUS_EVENT = 'notification-refocus';

// ── LSP 事件（与 src-tauri/src/lsp/types.rs 常量保持同步）──
//
// **事件名是协议常量，身份随载荷走**（红线 5）：项目路径的字母表由用户/操作系统决定
// （空格、`.`、`\`、`$` …），而 Tauri 2 只接受 `[alnum - / : _]` —— 把路径拼进名字会
// 让 `listen` 直接 reject（真机：`Event name must include only alphanumeric
// characters, -, /, : and _`），订阅整体失效且无重试。跨项目路由统一由
// `features/lsp/lspEventStream.ts` 按 `payload.projectPath` 过滤。

/** LSP 自动安装进度事件：`lsp-install-progress` */
export const LSP_INSTALL_PROGRESS_EVENT = 'lsp-install-progress';

/**
 * LSP 诊断推送事件：`lsp-diagnostics`
 * 载荷 `{ projectPath, uri, diagnostics, version }` —— 身份在载荷里，不在事件名里
 * （项目路径可含空格 / 点 / `\`，而 Tauri 事件名只接受 `[alnum - / : _]`）。
 */
export const LSP_DIAG_EVENT = 'lsp-diagnostics';
/** LSP work-done 进度事件：`lsp-progress`
 * 载荷 `{ projectPath, languageId, token, kind, message, percentage }` */
export const LSP_PROGRESS_EVENT = 'lsp-progress';
/** LSP 会话生命周期事件：`lsp-session`
 * 载荷 `{ projectPath, languageId, status, message, progressPct }` */
export const LSP_SESSION_EVENT = 'lsp-session';
/**
 * 服务端 `workspace/applyEdit` 请示的转发事件：`lsp-apply-edit`。
 * 载荷 `{ projectPath, languageId, edit }`，`edit` 为原始 LSP WorkspaceEdit。
 */
export const LSP_APPLY_EDIT_EVENT = 'lsp-apply-edit';
/** LSP 项目语言 profile 广播事件：`lsp-project-profile`（载荷自带 `projectPath`） */
export const LSP_PROFILE_EVENT = 'lsp-project-profile';

// ── DAP 事件（与 src-tauri/src/dap/events.rs 常量保持同步）──

/** 调试事件载荷（断点命中 / 输出 / terminated 等）：`dap-event` */
export const DAP_EVENT = 'dap-event';
/** 调试会话状态变更事件：`dap-session-status` */
export const DAP_SESSION_STATUS_EVENT = 'dap-session-status';
/** Debug operation attempt snapshot changes: `dap-attempt` */
export const DAP_ATTEMPT_EVENT = 'dap-attempt';

// ── Browser 事件（与 src-tauri/src/browser/events.rs 常量保持同步）──

/** 浏览器导航 URL 变化事件：`browser://url-changed` */
export const BROWSER_URL_CHANGED_EVENT = 'browser://url-changed';
/** 浏览器加载状态事件：`browser://loading` */
export const BROWSER_LOADING_EVENT = 'browser://loading';
/** 浏览器页面加载完成事件：`browser://page-loaded` */
export const BROWSER_PAGE_LOADED_EVENT = 'browser://page-loaded';
/** 浏览器新窗口打开事件：`browser://open-url` */
export const BROWSER_OPEN_URL_EVENT = 'browser://open-url';
/** 浏览器元素选择取消事件：`browser://picker-cancelled` */
export const BROWSER_PICKER_CANCELLED_EVENT = 'browser://picker-cancelled';
/** 浏览器元素选择 prompt 提交事件：`browser://prompt-submitted` */
export const BROWSER_PROMPT_SUBMITTED_EVENT = 'browser://prompt-submitted';
/** 浏览器页面元信息事件（标题/favicon）：`browser://page-meta` */
export const BROWSER_PAGE_META_EVENT = 'browser://page-meta';

// ── Agent Chat 事件（与 src-tauri/src/agent_chat/events.rs 常量保持同步）──

/** Agent Chat 流式事件通道（StreamEvent 统一协议）：`agent-chat://event` */
export const AGENT_CHAT_EVENT = 'agent-chat://event';
/** 文档翻译流式事件通道（同 StreamEvent 协议，与聊天隔离）：`translation://event` */
export const TRANSLATION_EVENT = 'translation://event';

// ── Live Sessions 事件（与 src-tauri/src/live_sessions/events.rs 常量保持同步）──

/**
 * live-sessions 注册表版本变更事件：`live-sessions://changed`。
 *
 * 载荷只有 `{ version: number }` —— **不是**全量快照：状态变只发版本号，前端凭它
 * 经 `list_live_sessions` 再拉一次（macOS WebKit 上推送 = 每次 eval 克隆）。
 */
export const SESSIONS_EVENT = 'live-sessions://changed';

// ── Agent Team 事件（与 src-tauri/src/agent/team/events.rs 常量保持同步）──

/** 团队变更事件通道（载荷是**失效脉冲** `{ rev }`，不是增量：收到后重取一次快照，
 * 快照才是唯一真相）：`agent-team://event` */
export const AGENT_TEAM_EVENT = 'agent-team://event';
// ── 菜单/标签页事件（与 src-tauri/src/app_menu.rs 常量保持同步）──

/** 关闭当前标签页事件（Cmd+W / Ctrl+W 菜单触发，前端关闭激活 tab）：`close-tab` */
export const CLOSE_TAB_EVENT = 'close-tab';
