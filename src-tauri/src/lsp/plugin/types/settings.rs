//! config.json 设置与前端 DTO：`LspSettings` / `CustomLspServerConfig` / `LspExtensionMapEntry`。

use serde::{Deserialize, Serialize};

use super::descriptor::ImplementationReverse;

/// User-defined language server (stored in config.json under `lsp.customServers`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLspServerConfig {
    /// Unique identifier for this custom server config.
    pub id: String,
    /// Language identifier (e.g. "proto").
    pub language_id: String,
    /// Optional human-readable display name for the UI.
    #[serde(default)]
    pub display_name: Option<String>,
    /// argv, e.g. ["foo-lsp", "--stdio"]
    pub command: Vec<String>,
    /// File extensions without leading dots, e.g. ["proto", "foo"].
    #[serde(default, rename = "file_extensions", alias = "fileExtensions")]
    pub file_extensions: Vec<String>,
    /// Root marker files for project detection (e.g. ["buf.yaml"]).
    #[serde(default)]
    pub root_markers: Vec<String>,
    /// "onFirstFile" | "onProjectSelect" | "manual"
    #[serde(default)]
    pub auto_start: Option<String>,
    /// Passed as LSP `InitializeParams.initializationOptions`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initialization_options: Option<serde_json::Value>,
}

/// An extension claimed by more than one language server (later registration wins).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspExtensionConflict {
    /// File extension that caused the conflict.
    pub extension: String,
    /// Language that won the conflict (last registration wins).
    pub winner_language_id: String,
    /// Languages displaced by the winner.
    pub displaced_language_ids: Vec<String>,
}

/// Global LSP settings stored in config.json under `lsp`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspSettings {
    /// Auto-start policy string ("onFirstFile", "onProjectSelect", "manual").
    #[serde(default = "default_auto_start")]
    pub auto_start: String,
    /// Minutes of inactivity before auto-stopping a server.
    #[serde(default = "default_deactivate_minutes")]
    pub deactivate_stop_minutes: u64,
    /// User-defined custom LSP server configurations.
    #[serde(default)]
    pub custom_servers: Vec<CustomLspServerConfig>,
    /// M4 导入策略三态（R4/AC4）：补全接受时是否自动应用附加编辑
    /// ("auto" | "ask" | "never")。纯前端策略，后端只做持久化透传，
    /// 缺字段回落 `auto`（老 config.json 向后兼容）。
    #[serde(default = "default_import_strategy")]
    pub import_strategy: String,
    /// **服务器设置覆盖**：`{ "<languageId>": <settings 子树> }`（自由形状）。
    ///
    /// 形状之所以自由：每个服务器的设置树不同（`java.references.*` /
    /// `rust-analyzer.*` / `gopls.*`），用强类型字段描述它们只能得到一堆
    /// `Option<Value>` —— 那正是「按语言开洞」的变体，不如直接当数据。
    ///
    /// **它是服务器设置的第二层（用户覆盖）的唯一事实源**：
    ///
    /// - 写入：前端设置面板（`LspPanel` 按 [`LspServerSettingSpec`] 表写对应路径）；
    /// - 读取：`LspManager::user_settings_override` 在会话创建与设置推送时取用。
    ///
    /// 缺字段回落空对象（老 config.json 向后兼容，等价于「无用户覆盖」）。
    #[serde(default)]
    pub server_settings: serde_json::Value,
}

fn default_auto_start() -> String {
    "onFirstFile".into()
}

fn default_import_strategy() -> String {
    "auto".into()
}

const fn default_deactivate_minutes() -> u64 {
    30
}

impl Default for LspSettings {
    fn default() -> Self {
        Self {
            auto_start: default_auto_start(),
            deactivate_stop_minutes: default_deactivate_minutes(),
            custom_servers: Vec::new(),
            import_strategy: default_import_strategy(),
            server_settings: serde_json::json!({}),
        }
    }
}

/// Extension → languageId map entry for the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspExtensionMapEntry {
    /// File extension (without leading dot).
    pub extension: String,
    /// Language identifier mapped to this extension.
    pub language_id: String,
    /// Server binary name for this entry.
    pub server_name: String,
    /// Whether this mapping comes from a custom server config.
    pub is_custom: bool,
    /// 客户端单请求超时（ms）：仅插件声明时出现（见
    /// [`LspPlugin::request_timeout_ms`](crate::lsp::plugin::types::LspPlugin::request_timeout_ms)）；缺省即走客户端通用默认。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_timeout_ms: Option<u32>,
    /// 实现 → 接口/trait 的反向定位策略（见 [`LspPlugin::implementation_reverse`](crate::lsp::plugin::types::LspPlugin::implementation_reverse)）。
    ///
    /// 总是序列化（含 `none`）：它是**每个语言都有**的语义字段，不是可选调优 ——
    /// 缺字段与 `none` 同义会让消费侧多一条回落分支。老前端载荷多一个字段无害。
    pub implementation_reverse: ImplementationReverse,
}
