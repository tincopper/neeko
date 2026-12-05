//! Language plugin registry — extension routing and discovery only.
//!
//! Language tables live in [`super::builtins`]; this type only stores and
//! indexes whatever plugins are registered.

use std::collections::HashMap;

use super::builtins;
use super::types::{CustomLspServerConfig, LspExtensionConflict, LspExtensionMapEntry, LspPlugin};

/// Registry of all available LSP language plugins.
pub struct LspPluginRegistry {
    plugins: HashMap<String, LspPlugin>,
    ext_index: HashMap<String, String>,
    /// ext → language ids that have claimed it (order = registration order; last wins).
    ext_claimants: HashMap<String, Vec<String>>,
}

/// 一条检测标记：`marker` 文件存在 ⇒ 本项目可能是 `language_id`（由
/// `server_name` 服务），**除非** `suppressed_by` 中任一文件同时存在
/// （更特定的同族语言接管，如 `tsconfig.json` 压制 `javascript`）。
///
/// 结构化而非元组：压制规则必须随标记一起传递，否则引擎侧又会退化成按语言名分支。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectionMarker {
    /// 触发检测的根文件（如 `Cargo.toml`）。
    pub marker: String,
    /// 该标记指示的语言。
    pub language_id: String,
    /// 服务该语言的二进制名（用于 profile 展示 / 预热）。
    pub server_name: String,
    /// 存在即压制本条目的文件列表（声明式规则，来自插件数据）。
    pub suppressed_by: Vec<String>,
}

impl LspPluginRegistry {
    /// Empty registry (tests / custom-only setups).
    #[must_use]
    pub fn empty() -> Self {
        Self {
            plugins: HashMap::new(),
            ext_index: HashMap::new(),
            ext_claimants: HashMap::new(),
        }
    }

    /// Register all shipped built-in language plugins.
    #[must_use]
    pub fn with_defaults() -> Self {
        let mut registry = Self::empty();
        for plugin in builtins::all_builtin_plugins() {
            registry.register(plugin);
        }
        registry
    }

    /// Register (or overwrite) a language plugin. Later registrations win on extension conflicts.
    pub fn register(&mut self, plugin: LspPlugin) {
        if self.plugins.contains_key(&plugin.language_id) {
            self.drop_language_claims(&plugin.language_id);
        }

        for ext in &plugin.extensions {
            let key = ext.to_lowercase();
            let claimants = self.ext_claimants.entry(key.clone()).or_default();
            if !claimants.iter().any(|id| id == &plugin.language_id) {
                claimants.push(plugin.language_id.clone());
            }
            self.ext_index.insert(key, plugin.language_id.clone());
        }
        self.plugins.insert(plugin.language_id.clone(), plugin);
    }

    /// Register a user-defined server.
    pub fn register_custom(&mut self, cfg: &CustomLspServerConfig) {
        self.register(LspPlugin::from_custom(cfg));
    }

    /// Remove a plugin by language_id and rebuild extension routing.
    pub fn unregister(&mut self, language_id: &str) {
        if self.plugins.remove(language_id).is_some() {
            self.drop_language_claims(language_id);
        }
    }

    fn drop_language_claims(&mut self, language_id: &str) {
        let exts: Vec<String> = self.ext_claimants.keys().cloned().collect();
        for ext in exts {
            if let Some(claimants) = self.ext_claimants.get_mut(&ext) {
                claimants.retain(|id| id != language_id);
                if claimants.is_empty() {
                    self.ext_claimants.remove(&ext);
                    self.ext_index.remove(&ext);
                } else if let Some(winner) = claimants.last() {
                    self.ext_index.insert(ext, winner.clone());
                }
            }
        }
    }

    /// Drop customs and re-apply built-ins (caller re-registers customs after).
    pub fn reset_to_defaults(&mut self) {
        *self = Self::with_defaults();
    }

    /// Look up a plugin by file extension.
    #[allow(clippy::must_use_candidate)]
    pub fn resolve_by_extension(&self, ext: &str) -> Option<&LspPlugin> {
        let language_id = self.ext_index.get(&ext.to_lowercase())?;
        self.plugins.get(language_id)
    }

    /// Look up a plugin by language identifier.
    #[allow(clippy::must_use_candidate)]
    pub fn resolve_by_language(&self, language_id: &str) -> Option<&LspPlugin> {
        self.plugins.get(language_id)
    }

    /// List all registered plugins.
    #[must_use]
    pub fn list_all(&self) -> Vec<&LspPlugin> {
        self.plugins.values().collect()
    }

    /// Check if a language is registered.
    #[must_use]
    pub fn is_registered(&self, language_id: &str) -> bool {
        self.plugins.contains_key(language_id)
    }

    /// Full extension map for the frontend.
    #[must_use]
    pub fn extension_map(&self) -> Vec<LspExtensionMapEntry> {
        let mut out = Vec::new();
        for (ext, lang) in &self.ext_index {
            if let Some(plugin) = self.plugins.get(lang) {
                out.push(LspExtensionMapEntry {
                    extension: ext.clone(),
                    language_id: lang.clone(),
                    server_name: plugin.server_binary.clone(),
                    is_custom: plugin.is_custom,
                    request_timeout_ms: plugin.request_timeout_ms,
                    implementation_reverse: plugin.implementation_reverse,
                });
            }
        }
        out.sort_by(|a, b| a.extension.cmp(&b.extension));
        out
    }

    /// Extensions claimed by more than one language (winner = last registration).
    #[must_use]
    pub fn extension_conflicts(&self) -> Vec<LspExtensionConflict> {
        let mut out = Vec::new();
        for (ext, claimants) in &self.ext_claimants {
            if claimants.len() < 2 {
                continue;
            }
            let Some(winner) = claimants.last() else {
                continue;
            };
            let displaced: Vec<String> = claimants
                .iter()
                .filter(|id| *id != winner)
                .cloned()
                .collect();
            if displaced.is_empty() {
                continue;
            }
            out.push(LspExtensionConflict {
                extension: ext.clone(),
                winner_language_id: winner.clone(),
                displaced_language_ids: displaced,
            });
        }
        out.sort_by(|a, b| a.extension.cmp(&b.extension));
        out
    }

    /// Root markers for project profile detection from all plugins.
    ///
    /// Returns `(marker_filename, language_id, server_name)` sorted by
    /// plugin `detect_priority` then marker name.
    #[must_use]
    pub fn detection_markers(&self) -> Vec<DetectionMarker> {
        let mut plugins: Vec<&LspPlugin> = self.plugins.values().collect();
        plugins.sort_by_key(|p| (p.detect_priority, p.language_id.as_str()));

        let mut out = Vec::new();
        for p in plugins {
            for m in &p.root_markers {
                out.push(DetectionMarker {
                    marker: m.clone(),
                    language_id: p.language_id.clone(),
                    server_name: p.server_binary.clone(),
                    suppressed_by: p.detect_suppressed_by.clone(),
                });
            }
        }
        out
    }
}

impl Default for LspPluginRegistry {
    fn default() -> Self {
        Self::with_defaults()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lsp::plugin::types::{CustomLspServerConfig, ImplementationReverse};

    #[test]
    fn should_resolve_builtin_by_extension() {
        let registry = LspPluginRegistry::with_defaults();
        assert_eq!(
            registry.resolve_by_extension("rs").unwrap().language_id,
            "rust"
        );
        assert_eq!(
            registry.resolve_by_extension("go").unwrap().language_id,
            "go"
        );
        assert!(registry.resolve_by_extension("unknown_ext").is_none());
    }

    /// 请求超时经 extension map 下发前端：任何插件（含第二个 Java 系服务器）声明
    /// 即生效，前端不必按语言名分叉 —— 红线 15 的消费侧护栏。
    #[test]
    fn plugin_request_timeout_flows_to_frontend_extension_map() {
        let mut registry = LspPluginRegistry::with_defaults();
        registry.register(
            LspPlugin::builtin("mylang", &["ml"], "mls", &["mls"], None)
                .with_request_timeout_ms(42_000),
        );

        let entry = registry
            .extension_map()
            .into_iter()
            .find(|e| e.extension == "ml")
            .expect("mylang entry");
        assert_eq!(entry.request_timeout_ms, Some(42_000));

        // 未声明超时的插件不带该字段（rust 已声明冷启动预算，故改用 go 作反例）。
        let go = registry
            .extension_map()
            .into_iter()
            .find(|e| e.extension == "go")
            .expect("go entry");
        assert_eq!(go.request_timeout_ms, None, "未声明的插件不带该字段");
    }

    /// 红线 15 的消费侧护栏：反向定位策略经 extension map 下发 —— **自定义插件**声明
    /// `ImplHeader` 即生效。若策略写成前端/通用模块里的语言分支，这条不可能通过
    /// （与 `profile::tests::custom_plugin_suppression_is_data_not_code` 同构）。
    #[test]
    fn custom_plugin_implementation_reverse_is_data_not_code() {
        let mut registry = LspPluginRegistry::with_defaults();
        registry.register(
            LspPlugin::builtin("mylang", &["ml"], "mls", &["mls"], None)
                .with_implementation_reverse(ImplementationReverse::ImplHeader),
        );

        let entry = registry
            .extension_map()
            .into_iter()
            .find(|e| e.extension == "ml")
            .expect("mylang entry");
        assert_eq!(
            entry.implementation_reverse,
            ImplementationReverse::ImplHeader,
            "自定义插件声明的反向策略必须原样下发（不得被注册表改写）"
        );
    }

    /// 内置插件各自声明自己的反向策略；未声明者一律 `none`（不提供反向入口）。
    #[test]
    fn builtin_reverse_strategies_come_from_plugin_data() {
        let registry = LspPluginRegistry::with_defaults();
        let reverse = |language_id: &str| {
            registry
                .resolve_by_language(language_id)
                .unwrap_or_else(|| panic!("{language_id} plugin missing"))
                .implementation_reverse
        };

        assert_eq!(
            reverse("go"),
            ImplementationReverse::Implementation,
            "gopls 反向 implementation 可用"
        );
        assert_eq!(
            reverse("rust"),
            ImplementationReverse::ImplHeader,
            "rust-analyzer 反向 implementation 返回自身 ⇒ 走 impl 头部语法"
        );
        assert_eq!(
            reverse("python"),
            ImplementationReverse::None,
            "未声明的语言不得凭空获得反向入口"
        );
    }

    #[test]
    fn should_register_custom_and_override_extension() {
        let mut registry = LspPluginRegistry::with_defaults();
        registry.register_custom(&CustomLspServerConfig {
            id: "proto".into(),
            language_id: "protobuf".into(),
            display_name: Some("Buf".into()),
            command: vec!["buf".into(), "beta".into(), "lsp".into()],
            file_extensions: vec!["proto".into(), ".PROTO".into()],
            root_markers: vec!["buf.yaml".into()],
            auto_start: Some("onFirstFile".into()),
            initialization_options: None,
        });

        let p = registry.resolve_by_extension("proto").unwrap();
        assert_eq!(p.language_id, "protobuf");
        assert!(p.is_custom);
        assert!(registry
            .detection_markers()
            .iter()
            .any(|m| m.marker == "buf.yaml" && m.language_id == "protobuf"));
    }

    #[test]
    fn should_expose_detection_markers_from_builtins() {
        let registry = LspPluginRegistry::with_defaults();
        let markers = registry.detection_markers();
        assert!(markers
            .iter()
            .any(|m| m.marker == "Cargo.toml" && m.language_id == "rust"));
        assert!(markers
            .iter()
            .any(|m| m.marker == "go.mod" && m.language_id == "go"));
        // Priority: go (5) before rust (10)
        let go_idx = markers.iter().position(|m| m.marker == "go.mod").unwrap();
        let rust_idx = markers
            .iter()
            .position(|m| m.marker == "Cargo.toml")
            .unwrap();
        assert!(go_idx < rust_idx);
    }

    #[test]
    fn should_report_extension_conflict_when_custom_overrides_builtin() {
        let mut registry = LspPluginRegistry::with_defaults();
        assert!(registry.extension_conflicts().is_empty());

        registry.register_custom(&CustomLspServerConfig {
            id: "alt-go".into(),
            language_id: "go-alt".into(),
            display_name: Some("Alt Go".into()),
            command: vec!["alt-gopls".into()],
            file_extensions: vec!["go".into()],
            root_markers: vec![],
            auto_start: None,
            initialization_options: None,
        });

        let conflicts = registry.extension_conflicts();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].extension, "go");
        assert_eq!(conflicts[0].winner_language_id, "go-alt");
    }

    #[test]
    fn should_reset_to_defaults() {
        let mut registry = LspPluginRegistry::with_defaults();
        registry.register_custom(&CustomLspServerConfig {
            id: "x".into(),
            language_id: "foo".into(),
            display_name: None,
            command: vec!["foo-lsp".into()],
            file_extensions: vec!["foo".into()],
            root_markers: vec![],
            auto_start: None,
            initialization_options: None,
        });
        assert!(registry.is_registered("foo"));
        registry.reset_to_defaults();
        assert!(!registry.is_registered("foo"));
        assert!(registry.is_registered("rust"));
    }
}
