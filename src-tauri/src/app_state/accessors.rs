//! 运行期注入句柄与凭据端口的读写访问器。
//!
//! 依赖在 [`super::assembly`] 装配那一刻定下来；`set_*` 只在 setup 阶段调用一次
//! （句柄注入），其余是只读投影。

use std::sync::Arc;

use super::core::AppStateWrapper;

impl AppStateWrapper {
    /// 存入 HTTP 服务端句柄（setup 阶段由 agent-hooks boot 成功后调用一次）。
    pub fn set_http_server(&self, handle: crate::server::ServerHandle) {
        *self
            .http_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(handle);
    }

    /// 存入团队 MCP 端点（setup 阶段由 `team::boot` 成功后调用一次）。
    pub fn set_team_server(&self, server: crate::agent::team::TeamServer) {
        *self
            .team_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(server);
    }

    /// 存入租约回收器（setup 阶段调用一次；与团队端点**各自独立**，见字段文档）。
    pub fn set_team_reaper(&self, reaper: crate::agent::team::TeamReaper) {
        *self
            .team_reaper
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(reaper);
    }

    /// 团队端点的 URL（成员 MCP 配置里要写的那串）。端点没起来时 `None`。
    ///
    /// 执行层（`execution::plan_member_spawn` 的 `mcp_url`）只从这里取：拼装点唯一，
    /// 「端口对了但路径错了」这类错误就没有地方发生。
    pub fn team_endpoint_url(&self) -> Option<String> {
        self.team_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .map(crate::agent::team::TeamServer::endpoint_url)
    }

    /// 团队端点的门面（URL + 凭证面 + 执行者）。端点没起来时 `None`。
    ///
    /// 一次锁内取出三样：它们是「端点起来了」的同一件事，拆成多个访问器只会让调用方
    /// 有能力拿到半个（有 URL 却没人签凭证）。见 `TeamSurface` 的文档。
    pub fn team_surface(&self) -> Option<crate::agent::team::TeamSurface> {
        self.team_server
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .as_ref()
            .map(crate::agent::team::TeamServer::surface)
    }
    /// 注入主窗口句柄（setup 阶段调用一次；菜单事件等从此取，见 [`Self::main_window`]）。
    pub fn set_main_window(&self, window: tauri::WebviewWindow) {
        *self
            .main_window
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(window);
    }

    /// 取主窗口句柄（None = 尚未注入）。
    #[must_use]
    pub fn main_window(&self) -> Option<tauri::WebviewWindow> {
        self.main_window
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }
    /// 外部 Provider 的凭据端口（只读；写入只经 `integrations::linear`）。
    #[must_use]
    pub fn secret_store(&self) -> Arc<dyn crate::platform::secret_store::SecretStore> {
        Arc::clone(&self.secret_store)
    }
}
