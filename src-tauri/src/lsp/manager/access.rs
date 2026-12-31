//! 只读查询与注册表访问器：会话快照、日志、能力与插件解析。

use serde_json::Value;

use crate::lsp::diag_bus::DiagnosticBus;
use crate::lsp::plugin::{LspPlugin, LspPluginRegistry};
use crate::lsp::plugin_manager::LspPluginManager;
use crate::lsp::types::{LspServerInfo, LspServerLogEntry, LspSessionInfo};
use crate::AppError;

use super::core::{session_key, LspManager, LSP_SERVER_LOGS_MAX_BYTES};

impl LspManager {
    /// Resolve language id for a file path from the live plugin registry (custom first).
    pub fn resolve_language_for_path(&self, file_path: &str) -> Option<String> {
        self.plugin_manager.resolve_language_for_path(file_path)
    }

    /// Get the extension-to-language map from the plugin registry.
    pub fn extension_map(&self) -> Vec<crate::lsp::plugin::LspExtensionMapEntry> {
        self.plugin_manager.extension_map()
    }

    /// Extension conflicts from the live registry (later registration wins).
    pub fn extension_conflicts(&self) -> Vec<crate::lsp::plugin::LspExtensionConflict> {
        self.plugin_manager.extension_conflicts()
    }

    /// Access the diagnostic bus (for hooking up transport subscribers).
    pub const fn diag_bus(&self) -> &DiagnosticBus {
        &self.diag_bus
    }

    /// Access the plugin manager.
    pub const fn plugin_manager(&self) -> &LspPluginManager {
        &self.plugin_manager
    }

    /// Server binary name for a language id from the live plugin registry.
    pub fn plugin_server_binary(&self, language_id: &str) -> Option<String> {
        self.plugin_manager.plugin_server_binary(language_id)
    }

    /// Register a custom LSP plugin at runtime (e.g. from user settings).
    pub fn register_plugin(&self, plugin: LspPlugin) {
        self.plugin_manager.register_plugin(plugin);
    }

    /// 该项目+语言是否仍有在途 progress（导入 / 索引进行中）。
    ///
    /// Java debug 能力探测的 `Warming` 判据（design §2.4）：`classpath` 空 **且**
    /// 此值为 `true` 才是"稍后可成"；无在途进度却返回空 classpath 属真损坏工程，
    /// 调用方必须直接报错而不是等待。缺会话视为无在途。
    #[must_use]
    pub fn has_inflight_progress(&self, project_path: &str, language_id: &str) -> bool {
        let key = session_key(project_path, language_id);
        self.session_store
            .with_session(&key, |s| {
                s.in_flight_progress
                    .lock()
                    .map(|set| !set.is_empty())
                    .unwrap_or(false)
            })
            .unwrap_or(false)
    }

    /// List all active LSP sessions.
    pub fn list_sessions(&self) -> Vec<LspSessionInfo> {
        self.session_store.list()
    }

    /// Runtime metadata for a session.
    ///
    /// 纯查询：会话不存在（从未尝试 / 启动失败）时返回 `unknown` 形态 + 该键的
    /// 最近一次尝试终态（`outcome`），**不**返回 `Err` —— 证据宿主是身份键，
    /// 不随进程存活与否变化。
    pub fn get_server_info(
        &self,
        project_path: &str,
        language_id: &str,
    ) -> Result<LspServerInfo, AppError> {
        let key = session_key(project_path, language_id);
        let outcome = self.attempt_diag.with(&key, |d| d.outcome()).flatten();
        let mut info = self
            .session_store
            .with_session(&key, |s| s.snapshot_server_info())
            .unwrap_or_else(LspServerInfo::unknown);
        info.outcome = outcome;
        Ok(info)
    }

    /// Recent stderr log lines for a key (newest last) —— 该键**最近一次启动尝试**
    /// 的证据（未尝试过 → 空数组，不返回 `Err`）。
    ///
    /// 载荷封顶落在本入口（红线 4 的唯一落实点）：条数 + 字节双预算，超预算丢更旧的。
    pub fn get_server_logs(
        &self,
        project_path: &str,
        language_id: &str,
        limit: Option<usize>,
    ) -> Result<Vec<LspServerLogEntry>, AppError> {
        let key = session_key(project_path, language_id);
        Ok(self
            .attempt_diag
            .with(&key, |d| {
                d.snapshot_logs(limit.unwrap_or(500), LSP_SERVER_LOGS_MAX_BYTES)
            })
            .unwrap_or_default())
    }

    /// Language ids of all active sessions for a project path.
    pub fn session_language_ids_for_project(&self, project_path: &str) -> Vec<String> {
        self.session_store
            .session_language_ids_for_project(project_path)
    }

    /// 测试夹具：把一个**无真实进程**的桩会话登记进 store。
    ///
    /// 存在的理由：`session_store` 是私有字段，而别的模块（`project::commands`
    /// 的删除项目路径）要断言的正是「关闭后 store 里不再有该 path 的会话」。
    /// 不应为此把 store 开成 pub（那会把「谁能直接改会话表」变成默认权限），
    /// 也不应让调用方自己拼一份会话 —— 所以只开一条 `cfg(test)` 门控的登记口。
    #[cfg(test)]
    pub(crate) fn insert_stub_session_for_test(&self, project_path: &str, language_id: &str) {
        let transport =
            std::sync::Arc::new(crate::lsp::session::testing::RecordingTransport::default());
        let session = crate::lsp::session::testing::stub_session(
            transport,
            project_path,
            language_id,
            "stub-server",
        );
        self.session_store
            .insert(session_key(project_path, language_id), session);
    }

    /// Get cached server capabilities for a session.
    pub fn get_capabilities(&self, project_path: &str, language_id: &str) -> Option<Value> {
        let key = session_key(project_path, language_id);
        self.session_store
            .with_session(&key, |s| s.server_capabilities.clone())
    }

    /// 服务器自述的导航能力（布尔投影）。
    ///
    /// 无会话 / 缺字段 → 全 `false` 而**不报错**：消费侧语义是「该能力不可用」（gutter
    /// 不注册、层次视图入口不显示），不是一次失败。读的是会话缓存的 `initialize` 结果，
    /// 不发起任何请求（不唤醒 / 不重启服务器）。
    #[must_use]
    pub fn navigation_capabilities(
        &self,
        project_path: &str,
        language_id: &str,
    ) -> crate::lsp::types::LspServerNavigationCapabilities {
        self.get_capabilities(project_path, language_id)
            .map_or_else(Default::default, |caps| {
                crate::lsp::types::LspServerNavigationCapabilities::from_server_capabilities(&caps)
            })
    }

    /// Resolve a file path to an LSP language id via extension lookup.
    #[must_use]
    pub fn language_for_path(path: &str) -> Option<String> {
        let ext = std::path::Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        let registry = LspPluginRegistry::with_defaults();
        registry
            .resolve_by_extension(ext)
            .map(|p| p.language_id.to_string())
    }
}
