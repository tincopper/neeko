//! `AppStateWrapper` 的字段声明与组合根类型投影（[`ResolvedWorkspace`]）。
//!
//! 字段 `pub(super)` 而非私有：各职责模块（`assembly` / `accessors` / `workspace` /
//! `shutdown`）都在 `app_state` 内，需要读写同一份字段；对外仍是组合根内部状态，
//! 调用方只经公开访问器读取。

use crate::agent::AgentManager;
use crate::common::executor::factory::ExecTarget;
use crate::common::file::watcher::WatcherManager;
use crate::common::git::WorkspaceRef;
use crate::common::runtime::AppRuntime;
use crate::conversation::ConversationManager;
use crate::library;
use crate::project::ProjectManager;
use crate::session::StorageManager;
use crate::terminal::TerminalRouter;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};

/// Central application state holding all managers and shared resources.
pub struct AppStateWrapper {
    /// Business async executor (Scheme C: logical own runtime, one Handle).
    pub runtime: Arc<AppRuntime>,
    /// Project CRUD and persistence.
    pub project_manager: Mutex<ProjectManager>,
    /// 终端会话路由器（持有本地 PTY / SSH 两个后端 + 会话归属路由表）。
    ///
    /// 需直连某后端的调用方用 [`TerminalRouter::local`] / [`TerminalRouter::remote`]。
    pub terminal_router: TerminalRouter,
    /// AI agent registration and configuration.
    ///
    /// `Arc<Mutex<..>>` 而不是裸 `Mutex`：live-sessions 的「这一行启动的是哪个 agent」端口
    /// （[`crate::app::AgentManagerResolver`]，组合根适配）要在运行期读同一份注册表。
    /// 它是**唯一**共享方式 —— 端口不持第二份 agent 表（红线 17）。
    pub agent_manager: Arc<Mutex<AgentManager>>,
    /// Agent Chat live session registry (session_id → request channel).
    pub agent_chat_manager: Arc<crate::agent::chat::manager::AgentChatManager>,
    /// Agent Chat session persistence (SQLite-backed cursors + events).
    pub session_store: Arc<dyn crate::agent::chat::session_store::SessionStore>,
    /// Live session registry — 会话状态与标题的**唯一事实源**（两个生产者：chat 事件流 / PTY）。
    ///
    /// 与 `agent_chat_manager` 共存而非合并：chat 管理器只管「页面 → agent 请求路由」，
    /// 而注册表还要登记终端会话。写穿共用同一个 `session_store` 实例（同一张 cursor 表）。
    pub live_sessions: Arc<crate::live_sessions::Registry>,
    /// 纯 shell 终端历史日志的**单一所有者**。目录只在 `at_default_dir()` 解析一次，
    /// 注入 Registry（生命周期通知）与 TerminalRouter（回放准备）。
    /// 组合根持有它只是为了在 `on_setup` 做一次孤儿 GC。
    pub terminal_history: crate::common::terminal::history::SharedHistoryStore,
    /// Session and config file persistence.
    pub storage_manager: StorageManager,
    /// Currently active project ID, if any.
    pub active_project_id: Mutex<Option<String>>,
    /// Running project clone handle (single-clone slot; None when idle).
    pub project_clone: Mutex<Option<crate::project::clone::CloneHandle>>,
    /// Running long git ops, keyed by workspace (`WorkspaceRef::key()`): same workspace is
    /// mutually exclusive, different units (main / linked worktrees) run in parallel.
    pub git_sync: crate::common::git::transport::GitSyncSlots,
    /// File-system watcher for project changes.
    pub watcher_manager: WatcherManager,
    /// Shared skill store (tag groups, installed skills).
    /// Unified library store (skills, MCP, prompts, actions, tag groups).
    pub library_store: Arc<library::LibraryStore>,
    /// Generic key-value cache over the same `neeko.db` pool.
    ///
    /// Shares the pool with `library_store` on purpose: one pool per database
    /// file, so there is a single owner for the handle.
    pub cache_store: Arc<crate::common::cache::CacheStore>,
    /// 团队域管理器（团队 / 成员 / 任务板 / 租约 / 审计的唯一写入口）。
    ///
    /// 与 `cache_store` 同理**共享** `library_store` 的池：一个数据库一个池
    /// （[`library::LibraryStore::with_pool`] 的注释已钉住这条），而且迁移链
    /// （含 v14 的团队建表）只在那个入口跑过一次。
    ///
    /// 因果链（换池之前先读完这条）：`app/boot.rs` 的 `open_pool` →
    /// `LibraryStore::with_pool` → `common::db::run_migrations` →
    /// `migrate_step(13)` → [`crate::agent::team::store::v13_to_v14`]。
    /// [`crate::agent::team::TeamStore::with_pool`] **自己不起池、也不跑迁移**（它是
    /// `const fn`），文档写明的唯一前置条件就是「调用方已在这个池上跑过迁移链」——
    /// 换一个池的后果不是慢，而是每一条团队查询都以 `no such table: team` 失败。
    ///
    /// # 构造必须走 `load`（hydrate）而不是 `new`
    ///
    /// 库是**真相源**，内存镜像是**缓存** —— 所以「缓存初始化」是启动的硬步骤，不是可选优化。
    /// [`crate::agent::team::TeamManager::new`] 给的是空镜像，第二次启动起 `team()` /
    /// `member()` 恒 `None`，而 `add_member` 的团队存在性判据读的正是空镜像（于是对一个库里
    /// 真实存在的团队报 `NotFound`）。机器判据是
    /// `a_restart_hydrates_the_team_domain_from_the_database`（本文件 `tests`）。
    pub team_manager: Arc<crate::agent::team::TeamManager>,
    /// 工作项域管理器（Local Provider 工作项 + 执行记录的唯一写入口）。
    ///
    /// 与 `cache_store` / `team_manager` 同理**共享** `library_store` 的池：一个数据库一个池
    /// （[`library::LibraryStore::with_pool`] 的注释已钉住这条），而且迁移链只在那个入口跑过
    /// 一次。
    ///
    /// 因果链（换池之前先读完这条）：`app/boot.rs` 的 `open_pool` →
    /// `LibraryStore::with_pool` → `common::db::run_migrations` → `migrate_step(17)` →
    /// [`crate::work_items::store::v17_to_v18`]。
    /// [`crate::work_items::WorkItemStore::with_pool`] **自己不起池、也不跑迁移**（它是
    /// `const fn`），文档写明的唯一前置条件就是「调用方已在这个池上跑过迁移链」—— 换一个池
    /// 的后果不是慢，而是每一条工作项查询都以 `no such table: work_item` 失败。
    ///
    /// # 构造不需要 hydrate（与 `team_manager` 的区别）
    ///
    /// 本域**没有内存镜像**：每次读都直接打库，库就是唯一真相源。所以这里用 `with_store`
    /// 而不是 `load` —— 需要一个 `load` 只是「有第二份状态要同步」的信号。
    pub work_item_manager: Arc<crate::work_items::WorkItemManager>,
    /// Language Server Protocol session manager.
    pub lsp_manager: Arc<crate::lsp::LspManager>,
    /// 应用级通知中心（业务无关裁决+投递；业务域单向依赖其门面，design.md T4/D6）。
    pub notification: Arc<crate::notification::NotificationCenter>,
    /// Debug Adapter Protocol session manager.
    ///
    /// 语言编排后端（Java 等）经 `DapManager::register_backend` 注入 —— 组合根不
    /// 为单个语言开字段（§9.4 方案 C）。
    pub dap_manager: crate::dap::DapManager,
    /// Conversation scanning and management.
    pub conversation_manager: ConversationManager,
    /// 进程内 HTTP 服务端句柄（setup 阶段由 agent-hooks boot 存入；关闭协议取走停机）。
    ///
    /// `Arc<Mutex<..>>` 是必需的：`shutdown_background_and_exit(&self)` 要构造 `move`
    /// 清理闭包，只能靠 `Arc` 克隆跨线程 take（裸 `Mutex` 字段版编译不过）。
    /// 组合根只存句柄 —— 不含任何 HTTP 逻辑（引擎在 `crate::server`）。
    pub(super) http_server: Arc<Mutex<Option<crate::server::ServerHandle>>>,
    /// 团队 MCP 端点（`agent::team::boot` 起；**与 hooks 分开的独立 listener**，design §3.1b）。
    ///
    /// 不合并进 `http_server`：两个端点各有自己的门（hooks = 单进程 token，团队 = 成员
    /// token 的活集合）与失败策略（fail-open vs fail-closed），共用一个 handle 会让「谁在
    /// 什么端口上」重新变成隐式知识。
    ///
    /// `Option` 是因为它可能起不来（端口/读库失败）：那时团队功能不可用，但**整个应用
    /// 不该跟着起不来**（hooks 那条常开路径更不该受影响）。
    pub(super) team_server: Arc<Mutex<Option<crate::agent::team::TeamServer>>>,
    /// 租约回收器（`agent::team::reaper` 起；**时间驱动**的团队迁移）。
    ///
    /// `Option` 只为「关闭协议取一次」：启动后恒为 `Some`（它没有构造失败的可能 ——
    /// 只是 spawn 一个循环）。与团队端点分开存：端点可能起不来（端口/读库失败），
    /// 而回收器不该因为端点没起来就停摆（租约与 MCP 面无关）。
    pub(super) team_reaper: Arc<Mutex<Option<crate::agent::team::TeamReaper>>>,
    /// 主窗口句柄（setup 阶段注入；菜单/事件统一从此取）。
    ///
    /// 避免运行时 `get_webview_window("main")` 查找——其内部 `is_webview_window`
    /// 判定要求窗口上所有 webview 的 label 都等于窗口 label，浏览器子 webview
    /// （label = browser-xxx）会使其失效（Cmd+W 关闭标签页失效的根因）。
    pub(super) main_window: RwLock<Option<tauri::WebviewWindow>>,
    /// 外部 Provider 的机密存储（当前：Linear Personal API Key）。
    ///
    /// 只存**端口**：生产是 OS keychain，测试注入内存实现。密钥不进 `config.json` /
    /// SQLite / 日志 / IPC 返回值 —— 这些约束的单一落点是 `platform::secret_store`。
    ///
    /// 私有字段 + 读接口：与 `watcher_manager` 同一条纪律 —— 依赖在 `assemble` 那一刻
    /// 定下来，运行期不允许被中途替换（否则「这份 state 用哪个凭据后端」在两次赋值之间
    /// 不确定，且把装配细节泄露给调用方）。
    pub(super) secret_store: Arc<dyn crate::platform::secret_store::SecretStore>,
    /// 「正在重启」标志：应用内升级安装完成后置位。
    ///
    /// `AppHandle::restart()` 在退出主循环时可能触发窗口 `Destroyed`，而
    /// `Destroyed` 的默认处理是 `shutdown_background_and_exit`（清理 + `exit(0)`）——
    /// 那会在 Tauri 拉起新进程之前杀死进程。置位后关闭协议跳过清理与退出，
    /// 把重启交给运行时完成。
    pub(super) restarting: AtomicBool,
}

/// Workspace 解析的**完整投影**：`(项目环境, 执行目标, 已解析 Workspace 身份)`。
///
/// 单次读项目即可取齐三者，供需要项目级产物落点（终端主题等）的命令使用，
/// 避免再单独 [`AppStateWrapper::project_environment`] 造成同一事实两次读取。
pub type ResolvedWorkspace = (
    crate::core::project::ProjectEnvironment,
    ExecTarget,
    WorkspaceRef,
);
