//! 组合根装配：构造入口与 `assemble`（生产 / 测试态走同一条装配路径）。
//!
//! 这里只组装依赖（manager / store / 端口），不沉淀业务策略。

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, RwLock};

use super::core::AppStateWrapper;
use crate::agent::AgentManager;
use crate::common::file::watcher::WatcherManager;
use crate::common::runtime::AppRuntime;
use crate::conversation::ConversationManager;
use crate::library;
use crate::project::ProjectManager;
use crate::session::StorageManager;
use crate::terminal::TerminalRouter;

impl AppStateWrapper {
    /// Create `AppStateWrapper` with an external shared `LibraryStore`.
    #[allow(clippy::expect_used)]
    #[must_use]
    pub fn new_with_library_store(library_store: Arc<library::LibraryStore>) -> Self {
        let storage_manager = StorageManager::new().expect("Failed to create storage manager");
        Self::new_with_storage_and_library(storage_manager, library_store)
    }

    /// Create `AppStateWrapper` with an explicit storage manager (config dir) and
    /// an external shared `LibraryStore`.  Tests MUST pass an isolated storage
    /// (e.g. `StorageManager::with_dir(tempdir)`) so that project mutations never
    /// touch the real `~/.neeko/sessions.json`.
    ///
    /// # Why `#[allow(clippy::expect_used)]` is safe
    ///
    /// This constructor only composes already-constructed values into `Self`;
    /// it performs no fallible operations itself. The `expect` allowance exists
    /// solely so that the *caller* (`new_with_library_store`) can propagate a
    /// `StorageManager::new()` failure as a hard panic — which is intentional
    /// for the production path (a missing config dir is unrecoverable). Test
    /// code bypasses this by calling `new_with_storage_and_library` directly
    /// with an isolated `StorageManager`.
    #[allow(clippy::expect_used)]
    #[must_use]
    pub fn new_with_storage_and_library(
        storage_manager: StorageManager,
        library_store: Arc<library::LibraryStore>,
    ) -> Self {
        Self::assemble(
            storage_manager,
            library_store,
            WatcherManager::new(),
            // 生产：OS keychain。三平台真后端，其余目标显式 stub（见 `platform::secret_store`）。
            Arc::new(crate::platform::secret_store::KeyringSecretStore),
        )
    }

    /// 测试态组装：依赖（watcher 事件源 + 凭据端口）由调用方决定。
    ///
    /// 为什么是构造参数而不是「装完再换字段」：`watcher_manager` / `secret_store` 都是
    /// 组合根注入的**依赖**，在装配那一刻就该定下来 —— 先建生产实例再替换，会让「这份
    /// state 用哪种事件源 / 哪个凭据后端」在两次赋值之间不确定，且要求外部知道那些字段
    /// 可替换（把装配细节泄露给测试）。
    /// 除这两项外与 [`Self::new_with_storage_and_library`] 走**同一条**装配路径。
    #[cfg(test)]
    #[must_use]
    pub fn new_with_deps_for_test(
        storage_manager: StorageManager,
        library_store: Arc<library::LibraryStore>,
        watcher_manager: WatcherManager,
        secret_store: Arc<dyn crate::platform::secret_store::SecretStore>,
    ) -> Self {
        Self::assemble(
            storage_manager,
            library_store,
            watcher_manager,
            secret_store,
        )
    }
    /// 组合根装配的**唯一实现**：生产入口与测试态入口只在依赖上不同。
    #[allow(clippy::expect_used)]
    fn assemble(
        storage_manager: StorageManager,
        library_store: Arc<library::LibraryStore>,
        watcher_manager: WatcherManager,
        secret_store: Arc<dyn crate::platform::secret_store::SecretStore>,
    ) -> Self {
        // Persist callback: auto-saves projects after every mutation.
        //
        // **只替换项目列表**：`active_project_id` / `worktree_state` / `sidebar_width`
        // 的写者在别处（切换项目 / 选择 worktree / 拖侧栏）。整份重建会让任何一次项目
        // 变更（重命名 / 排序 / 折叠 / 换 agent）把它们一起清掉。
        let persist = {
            let sm_clone = storage_manager.clone();
            move |projects: &[crate::project::types::Project]| {
                if let Err(e) = sm_clone.save_projects_preserving(projects) {
                    log::error!("Auto-save session failed: {}", e);
                }
            }
        };

        // Bind business runtime to Tauri's global Tokio handle (safe before/after setup).
        let runtime = AppRuntime::shared_default();
        let lsp_manager = Arc::new(crate::lsp::LspManager::new(Arc::clone(&runtime)));

        // Open the agent session store (SQLite at ~/.neeko/agent_sessions.db).
        // Falls back to in-memory if the file cannot be opened.
        let session_store: Arc<dyn crate::agent::chat::session_store::SessionStore> = Arc::new(
            crate::agent::chat::session_store::SqliteSessionStore::open(
                &crate::common::paths::agent_sessions_db_path(),
            )
            .unwrap_or_else(|e| {
                log::error!("Failed to open agent session store, falling back to in-memory: {e}");
                crate::agent::chat::session_store::SqliteSessionStore::open_in_memory()
                    .expect("failed to open in-memory session store")
            }),
        );

        // 纯 shell 终端历史日志的单一所有者。目录在这里解析一次，之后所有域都通过
        // 注入的 `Arc` 访问，不再各自调 `terminal_history_dir()`。
        let terminal_history =
            Arc::new(crate::common::terminal::history::HistoryStore::at_default_dir());

        // Live session registry：与 `AgentChatManager` 共用同一个 store 实例（同一张 cursor 表）。
        // 它在组合根组装、被两个生产者（chat 事件流 / 终端 PTY）与三条命令共享。
        // 团队共享区的根也在这里取一次（与成员隔离配置目录同一个来源）：结构体字面量里
        // `storage_manager` 会被 move 进字段，取晚了就是 borrow-after-move。
        let team_share_root = storage_manager.get_config_dir().to_path_buf();

        // agent 注册表必须在 `live_sessions` **之前**装配：注册表要拿它的 `Arc` 做「这一行
        // 启动的是哪个 agent」的判据端口。字段类型也因此是 `Arc<Mutex<..>>` —— 两个域共享
        // 同一份表，而不是各持一份副本（红线 17）。
        let agent_manager = Arc::new(Mutex::new(agent_manager_with_overrides(&storage_manager)));
        let live_sessions = Arc::new(
            crate::live_sessions::Registry::new(session_store.clone())
                .with_history(Arc::clone(&terminal_history)
                    as crate::common::terminal::history::SharedHistory)
                // 端口在锁外被调用（`report_terminal_input` 先 resolve 再取注册表锁），
                // 所以两把锁永不嵌套。
                .with_agent_commands(Arc::new(crate::app::AgentManagerResolver::new(Arc::clone(
                    &agent_manager,
                )))),
        );

        // 装配 DAP 语言编排后端：Java 需要 lsp 域的两个端口（能力探测 / 断点源路径翻译）。
        // 组合根只组装一次 —— 不把端口暴露为 AppStateWrapper 字段（§9.4 方案 C）。
        let dap_manager = crate::dap::DapManager::new();
        dap_manager.register_backend(
            crate::dap::types::AdapterKind::Java,
            std::sync::Arc::new(crate::dap::adapter::java::JavaBackend::new(
                std::sync::Arc::new(crate::lsp::LspJavaDebugCapability::new(Arc::clone(
                    &lsp_manager,
                ))),
                std::sync::Arc::new(crate::lsp::LspJavaSourcePath::new()),
            )),
        );

        // 用户级 watcher 排除由配置域读取、经组合根注入 watcher 域（依赖倒置：
        // watcher 不感知 `~/.neeko/config.json`）。每次挂载调用一次，保持配置冻结语义。
        // 事件源（生产：真实 OS 流 / 测试态：Noop）在入参已定，这里只做排除接线。
        let watcher_manager = {
            let storage = storage_manager.clone();
            watcher_manager.with_watcher_excludes(move || storage.watcher_excludes())
        };

        // 通知设置只读一次（构造期），运行期由薄命令 update_settings 刷新快照 ——
        // 与 watcher_excludes 同源的「配置域读取、组合根注入」模式。
        let notification = Arc::new(crate::notification::NotificationCenter::new(
            storage_manager.notification_settings(),
        ));

        Self {
            runtime,
            project_manager: Mutex::new(ProjectManager::new(persist)),
            terminal_router: TerminalRouter::with_live_sessions(Arc::clone(&live_sessions))
                .with_history(Arc::clone(&terminal_history)),
            agent_manager,
            agent_chat_manager: Arc::new(
                crate::agent::chat::manager::AgentChatManager::with_store(session_store.clone()),
            ),
            session_store,
            live_sessions,
            terminal_history,
            storage_manager,
            active_project_id: Mutex::new(None),
            project_clone: Mutex::new(None),
            git_sync: crate::common::git::transport::GitSyncSlots::default(),
            watcher_manager,
            cache_store: Arc::new(crate::common::cache::CacheStore::with_pool(
                library_store.pool().clone(),
            )),
            // 同上：池在 `library_store` 里已经跑过迁移链（含 v14 的团队建表），
            // 这里只借用同一个池（字段文档记着整条因果链；"借池不借迁移" = `no such table`）。
            //
            // `load` 而不是 `new`：它与 `new` 的唯一区别就是多一步 hydrate，而团队域
            // 的内存镜像就是库的缓存。用 `new` 会得到「库里有、内存里没有」的第二个真相源。
            // 共享区根与成员隔离配置目录同源（`get_config_dir`）：env、校验、磁盘三方一个字符串。
            team_manager: Arc::new(
                crate::agent::team::TeamManager::load(
                    crate::agent::team::TeamStore::with_pool(library_store.pool().clone()),
                    team_share_root,
                )
                .expect("Failed to hydrate the team manager from the library pool"),
            ),
            // 同上：池在 `library_store` 里已经跑过迁移链（含 v18 的工作项建表），
            // 这里只借用同一个池（字段文档记着整条因果链）。
            work_item_manager: Arc::new(crate::work_items::WorkItemManager::with_store(
                crate::work_items::WorkItemStore::with_pool(library_store.pool().clone()),
            )),
            library_store,
            lsp_manager,
            dap_manager,
            conversation_manager: ConversationManager::new(
                crate::conversation::adapters::all_adapters(),
            ),
            notification: Arc::clone(&notification),
            http_server: Arc::new(Mutex::new(None)),
            team_server: Arc::new(Mutex::new(None)),
            team_reaper: Arc::new(Mutex::new(None)),
            main_window: RwLock::new(None),
            secret_store,
            restarting: AtomicBool::new(false),
        }
    }

    /// Create `AppStateWrapper` with an auto-initialized `LibraryStore`.
    #[allow(clippy::expect_used)]
    #[must_use]
    pub fn new() -> Self {
        library::db::ensure_db_ready().expect("Failed to prepare library database");
        let store = Arc::new(
            library::LibraryStore::open(&library::db::db_path())
                .expect("Failed to create library store"),
        );
        Self::new_with_library_store(store)
    }
}

impl Default for AppStateWrapper {
    fn default() -> Self {
        Self::new()
    }
}

/// 构造 AgentManager 并从 config.json `agentOverrides` 恢复内置覆盖。
fn agent_manager_with_overrides(
    storage_manager: &crate::session::manager::StorageManager,
) -> AgentManager {
    let mut manager = AgentManager::new();
    let overrides = storage_manager
        .load_agent_overrides()
        .into_iter()
        .filter_map(|(id, v)| {
            serde_json::from_value::<crate::common::agent::types::AgentConfig>(v)
                .ok()
                .map(|cfg| (id, cfg))
        })
        .collect::<std::collections::HashMap<_, _>>();
    manager.restore_overrides(&overrides);
    manager
}
