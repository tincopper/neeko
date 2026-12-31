//! 项目生命周期：激活 / 停用、语言 profile、执行环境与事件出口接线。

use std::sync::Arc;

use tauri::Emitter;

use crate::lsp::diag_bus::DiagnosticEvent;
use crate::lsp::plugin::LspAutoStart;
use crate::lsp::profile::{detect_project_profile_with_markers, ProjectLanguageProfile};
use crate::lsp::transport::{IpcTransport, LspTransport};
use crate::lsp::types::LSP_PROFILE_EVENT;
use crate::AppError;

use super::core::LspManager;

impl LspManager {
    /// Record which environment a project path uses (for PATH/binary checks).
    pub fn set_project_exec_target(
        &self,
        project_path: &str,
        target: crate::common::executor::factory::ExecTarget,
    ) {
        self.plugin_manager
            .set_project_exec_target(project_path, target);
    }

    /// Execution target previously recorded for a project path.
    pub fn project_exec_target(
        &self,
        project_path: &str,
    ) -> Option<crate::common::executor::factory::ExecTarget> {
        self.plugin_manager.project_exec_target(project_path)
    }

    /// Require a recorded execution target, or return a clear LSP error.
    pub fn require_project_exec_target(
        &self,
        project_path: &str,
    ) -> Result<crate::common::executor::factory::ExecTarget, AppError> {
        self.plugin_manager
            .require_project_exec_target(project_path)
    }

    /// Set the Tauri AppHandle and connect the diagnostic bus to event emission.
    pub fn set_app_handle(&self, app_handle: tauri::AppHandle) {
        let ah = app_handle.clone();
        let diag_subscriber = self.diag_bus.subscribe(move |event: &DiagnosticEvent| {
            let transport = IpcTransport::new(ah.clone());
            transport.push_diagnostics(
                &event.project_path,
                &event.uri,
                event.diagnostics.clone(),
                event.version,
            );
        });
        std::mem::forget(diag_subscriber);

        if let Ok(mut handle) = self.app_handle.lock() {
            *handle = Some(app_handle);
        }
    }

    /// Broadcast the detected language profile to the frontend.
    ///
    /// 无 `AppHandle`（测试 / 早期启动）、锁中毒或 emit 失败都只记日志 —— 广播是尽力
    /// 而为，不得中断项目激活流程。
    fn emit_profile(&self, profile: &ProjectLanguageProfile) {
        let Ok(handle) = self.app_handle.lock() else {
            log::warn!("[LSP] app_handle lock poisoned; profile event skipped");
            return;
        };
        let Some(app) = handle.as_ref() else {
            return;
        };
        if let Err(e) = app.emit(LSP_PROFILE_EVENT, profile) {
            log::warn!("[LSP] Failed to emit global profile event: {e}");
        }
    }

    /// Detect profile, cancel stop timer, emit profile event. Call when project becomes active.
    pub fn activate_project(
        self: &Arc<Self>,
        project_path: &str,
        primary_override: Option<&str>,
    ) -> ProjectLanguageProfile {
        self.cancel_deactivate(project_path);
        let markers = self.plugin_manager.detection_markers();
        let profile = detect_project_profile_with_markers(project_path, &markers, primary_override);

        self.emit_profile(&profile);

        if let Some(ref primary) = profile.primary {
            let policy = self.plugin_manager.resolve_auto_start(&primary.language_id);
            // 文档定根的插件必须等文档打开（会话根按文档所在工程解析），故此处不启动。
            // 判据取自插件数据，manager 不按语言名分支。
            let needs_document = self
                .plugin_manager
                .resolve_by_language(&primary.language_id)
                .is_some_and(|p| p.root_scope.walk_markers().is_some());
            if policy == LspAutoStart::OnProjectSelect && !needs_document {
                let this = Arc::clone(self);
                let pp = project_path.to_string();
                let lid = primary.language_id.clone();
                self.runtime.spawn_blocking(move || {
                    if let Err(e) = this.get_or_create_session(&pp, &lid, None) {
                        log::warn!(
                            "[LSP] onProjectSelect failed to start {} for {}: {}",
                            lid,
                            pp,
                            e
                        );
                    }
                });
            }
        }

        log::info!(
            "[LSP] Project profile for {}: primary={:?} candidates={}",
            project_path,
            profile.primary.as_ref().map(|p| &p.language_id),
            profile.candidates.len()
        );
        profile
    }
}
