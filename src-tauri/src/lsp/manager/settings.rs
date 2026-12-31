//! 设置：三层生效值（插件默认 ← 用户覆盖 ← 变更）、`workspace/didChangeConfiguration` 推送。

use crate::lsp::plugin::{LspAutoStart, LspSettings};
use crate::AppError;

use super::core::{session_key, LspManager};

/// 变更载荷是否可能影响该会话的设置（数据驱动，不看语言名）。
///
/// ## 判据与两个方向的取舍
///
/// **顶层键**交集非空即视为受影响。「顶层」是有意的保守近似：
/// `{java: {format: …}}` 与 `{java: {references: …}}` 都命中 `java`，于是同语言的
/// 无关改动也会被推送 —— 代价是多发一条幂等的通知，收益是不必为每个服务器维护
/// 「哪些叶子属于我」的注册表。
///
/// ## 为什么「生效设置为空」时反而**必须**推送
///
/// 生效设置为空 = 该服务器没有任何已声明的设置根（gopls / rust-analyzer 都是如此）。
/// 这时我们**无法证明**这次改动与它无关：用户可能正在给它加**第一条**设置，而
/// `server_settings` 的落盘与 `apply_settings_from_json` 的刷新之间没有事务保证 ——
/// 一旦此刻判定「无关」，用户的第一次配置就永远不生效，且没有任何症状。
///
/// 反向的代价只是「多推一次」（服务器忽略未知键）。**漏推是静默的功能缺失，
/// 多推是无害的冗余** —— 两者不对称，所以不确定时选择推送。
pub(crate) fn settings_touch_effective(
    effective: &serde_json::Value,
    changed: &serde_json::Value,
) -> bool {
    let Some(changed_obj) = changed.as_object() else {
        return false;
    };
    if changed_obj.is_empty() {
        return false;
    }
    let Some(effective_obj) = effective.as_object() else {
        return true;
    };
    if effective_obj.is_empty() {
        return true;
    }
    // 「键交集非空」是对称谓词，一个方向即可（曾写成两个方向，第二个子句恒等于第一个）。
    changed_obj.keys().any(|k| effective_obj.contains_key(k))
}

impl LspManager {
    /// Apply LSP settings from config.json (`lsp` object).
    pub fn apply_settings(&self, settings: &LspSettings) {
        if let Err(e) = self._apply_settings_internal(settings) {
            log::warn!("[LSP] Failed to apply settings: {}", e);
        }
    }

    fn _apply_settings_internal(&self, settings: &LspSettings) -> Result<(), AppError> {
        *self
            .deactivate_stop_secs
            .lock()
            .map_err(|e| AppError::Lsp(e.to_string()))? =
            settings.deactivate_stop_minutes.saturating_mul(60).max(60);

        let policy = LspAutoStart::parse(&settings.auto_start);
        self.plugin_manager.set_default_auto_start(policy);

        self.plugin_manager.apply_settings(settings)?;

        Ok(())
    }

    /// Apply LSP settings from a full app config JSON value.
    pub fn apply_settings_from_json(&self, config: &serde_json::Value) {
        let settings = config
            .get("lsp")
            .cloned()
            .and_then(|v| serde_json::from_value::<LspSettings>(v).ok())
            .unwrap_or_default();
        // 服务器设置覆盖与其余 LSP 设置**同一次解析**得出（`LspSettings` 的
        // `server_settings` 字段）：两处各解析一次就等于两本账，迟早分叉。
        if let Ok(mut guard) = self.server_settings.lock() {
            *guard = settings.server_settings.clone();
        }
        self.apply_settings(&settings);
    }

    /// 用户设置覆盖（`config.json` 的 `lsp.serverSettings[<languageId>]`）。
    ///
    /// 缺省 / 损坏一律回空对象（等价于「无用户覆盖」），**不报错** —— 设置读取失败
    /// 不该让语言服务器起不来。
    ///
    /// **按语言定址而不是按项目**：设置面板暴露的是「这个服务器的这一项」，
    /// 用户的心智模型是全局偏好；按项目定址会让同一个开关在不同项目里表现不同，
    /// 而面板没有任何地方能表达那个差异（那才是真正的影子状态）。
    fn user_settings_override(&self, language_id: &str) -> serde_json::Value {
        self.server_settings
            .lock()
            .map(|settings| {
                settings
                    .get(language_id)
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}))
            })
            .unwrap_or_else(|_| serde_json::json!({}))
    }

    /// 某语言的生效设置（插件默认 ← 用户覆盖）。**会话创建与设置推送共用的唯一构造点**。
    pub(super) fn settings_model_for(
        &self,
        language_id: &str,
    ) -> crate::lsp::settings_model::SettingsModel {
        let plugin = self.plugin_manager.resolve_by_language(language_id);
        crate::lsp::settings_model::SettingsModel {
            // 插件默认取**provider**（会话创建时求值的那份）—— jdtls 的
            // `settings` 就在 provider 里，静态字段只是后备。
            plugin_default: plugin
                .as_ref()
                .and_then(|p| {
                    p.initialization_options_provider
                        .map(|provider| provider())
                        .or_else(|| p.initialization_options.clone())
                })
                .as_ref()
                .and_then(|o| o.get("settings"))
                .cloned()
                .unwrap_or_else(|| serde_json::json!({})),
            user_override: self.user_settings_override(language_id),
        }
    }

    /// 设置变更后**向受影响的活跃会话**推送 `workspace/didChangeConfiguration`。
    ///
    /// ## 为什么需要它（2026-12-08 实测）
    ///
    /// 我们声明 `didChangeConfiguration.dynamicRegistration: false` 后**从不发送**
    /// 该通知，于是改任何设置都要重启会话（Java 重启 = 数十秒重新导入）。而 jdtls
    /// 其实实现了它（`JDTLanguageServer.didChangeConfiguration` →
    /// `Preferences.updateFrom(settings)`）—— 设置本可热更新。
    ///
    /// ## 收件人判定是数据驱动的
    ///
    /// 「哪些会话受影响」由 [`SettingsModel::touches`] 判定：变更载荷里出现该语言
    /// 设置的任一祖先/后代键即受影响。**没有** `language_id == "java"` 分支（红线 15）。
    ///
    /// ## 失败必须可见
    ///
    /// 发送失败进会话诊断（与 stderr 同一证据宿主）—— 静默失败会让用户以为「设置生效了」
    /// 而实际没有，这比报错更糟。
    ///
    /// 返回实际推送成功的会话数（供调用方与测试断言收件人集合）。
    pub fn push_settings_change(&self, project_path: &str, changed: &serde_json::Value) -> usize {
        let mut delivered = 0usize;
        for language_id in self
            .session_store
            .session_language_ids_for_project(project_path)
        {
            let key = session_key(project_path, &language_id);
            // 生效设置 = 插件默认 ← 用户覆盖 ← **本次改动**。
            //
            // 第三项不可省：`changed` 是「用户刚改的值」，而前两层读的是**已落盘**的
            // 配置。少了它，推送的就是旧值 —— 用户点开开关、服务器收到的却是关闭
            //（历史事故：`changed` 只参与「受影响」判定，从不进载荷）。
            let model = self.settings_model_for(&language_id);
            let effective = crate::lsp::settings_model::deep_merge(&model.effective(), changed);
            if !settings_touch_effective(&model.effective(), changed) {
                continue;
            }

            let payload = serde_json::json!({ "settings": effective });
            let sent = self
                .session_store
                .with_session(&key, |session| {
                    session
                        .send_notification_raw("workspace/didChangeConfiguration", payload.clone())
                })
                .map(|r| r.is_ok())
                .unwrap_or(false);
            if sent {
                delivered += 1;
                log::info!(
                    "[LSP] Pushed didChangeConfiguration to {project_path}:{language_id} \
                     ({} top-level section(s) affected)",
                    changed.as_object().map_or(0, serde_json::Map::len)
                );
            } else {
                // 失败进证据宿主：静默失败会让用户以为设置生效了。
                self.attempt_diag.with(&key, |diag| {
                    diag.push_line_from(
                        crate::lsp::types::LogSource::Lifecycle,
                        "warn",
                        "failed to push workspace/didChangeConfiguration to the live session",
                    );
                });
            }
        }
        delivered
    }
}
