//! MCP Registry 数据模型：公共 DTO、线上传输类型与名称辅助。

use serde::{Deserialize, Serialize};

/// A summary row in the marketplace listing (what a card needs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpRegistryServerSummary {
    /// Registry-unique name, e.g. "com.pulsemcp/remote-filesystem".
    pub name: String,
    /// Display name (falls back to last path segment of `name`).
    pub title: String,
    /// One-line server description.
    pub description: Option<String>,
    /// Latest published version.
    pub version: Option<String>,
    /// Derived transport strings: "stdio" / "http" / "sse" (deduped).
    pub transports: Vec<String>,
    /// Source repository URL, when provided.
    pub repository: Option<String>,
    /// GitHub stars (populated by the command layer; None when unavailable/failed).
    #[serde(default)]
    pub stars: Option<u64>,
    /// Package downloads count (populated by the command layer; None when unavailable/failed).
    #[serde(default)]
    pub downloads: Option<u64>,
    /// Server-declared configuration inputs (Argument schema) — drives dynamic
    /// config-form rendering on the frontend.
    #[serde(default)]
    pub inputs: Vec<McpRegistryInput>,
    /// Registry lifecycle status: "active" | "deprecated" | "deleted".
    #[serde(default)]
    pub status: Option<String>,
    /// Registry last-updated timestamp (RFC3339).
    #[serde(rename = "updatedAt", default)]
    pub updated_at: Option<String>,
    /// Package registry keys `(registryType, identifier)` for downloads lookup.
    /// Internal only — not serialized to the frontend.
    #[serde(default, skip_serializing)]
    pub package_keys: Vec<(String, String)>,
}

/// A declared configuration input exposed to the frontend (Argument schema).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegistryInput {
    /// Input name.
    pub name: String,
    /// "positional" | "named" (argument type).
    pub input_type: Option<String>,
    /// "string" | "number" | "boolean" | "filepath".
    pub format: Option<String>,
    /// Whether the input is required before the server can start.
    pub is_required: bool,
    /// Whether the value is a secret (never auto-filled).
    pub is_secret: bool,
    /// Whether the input can be provided multiple times.
    pub is_repeated: bool,
    /// Optional default value supplied by the server declaration.
    pub default: Option<serde_json::Value>,
    /// Placeholder / guidance text for the configuration UI.
    pub placeholder: Option<String>,
    /// Allowed values when the input is a fixed-choice select.
    pub choices: Vec<String>,
    /// Positional-arg hint (used in remote URL variable substitution).
    pub value_hint: Option<String>,
}

impl McpRegistryInput {
    pub(super) fn from_json(input: &InputJson) -> Self {
        McpRegistryInput {
            name: input.name.clone(),
            input_type: input.r#type.clone(),
            format: input.format.clone(),
            is_required: input.is_required,
            is_secret: input.is_secret,
            is_repeated: input.is_repeated,
            default: input.default.clone(),
            placeholder: input.placeholder.clone(),
            choices: input.choices.clone(),
            value_hint: input.value_hint.clone(),
        }
    }
}

/// Full detail for a single server (fetched when installing).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpRegistryServerDetail {
    /// Reusable listing summary for this server.
    pub summary: McpRegistryServerSummary,
    /// Generated launch-config template (None when parsing degrades).
    pub generated: Option<McpRegistryGeneratedConfig>,
    /// Raw server.json for frontend fallback display.
    pub raw: serde_json::Value,
}

/// Launch configuration template prefilling the MCP editor dialog.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpRegistryGeneratedConfig {
    /// Display name for the generated MCP server entry.
    pub name: String,
    /// One-line description from server.json.
    pub description: Option<String>,
    /// Executable command (empty for remote transports).
    pub command: String,
    /// Command-line arguments (excluding the command itself).
    pub args: Vec<String>,
    /// Environment variables from server.json (secret values never filled).
    pub env: Vec<McpRegistryEnvVar>,
    /// "stdio" | "http" | "sse".
    pub transport: String,
    /// Remote URL when transport is http/sse.
    pub url: Option<String>,
    /// Server-declared configuration inputs — drive dynamic form rendering.
    #[serde(default)]
    pub inputs: Vec<McpRegistryInput>,
}

/// An environment variable entry from server.json.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpRegistryEnvVar {
    /// Environment variable name.
    pub name: String,
    /// Whether the value is a secret (left empty in the template).
    pub is_secret: bool,
    /// Whether the variable must be filled before saving.
    pub is_required: bool,
    /// Optional default value supplied by server.json.
    pub default: Option<String>,
}

// ── Wire types (matching the registry HTTP envelope) ─────────────────────────

#[derive(Deserialize)]
pub(super) struct RegistryEnvelope {
    pub(super) servers: Vec<RegistryEntry>,
    #[serde(default)]
    pub(super) metadata: RegistryMetadata,
}

#[derive(Deserialize)]
pub(super) struct RegistryEntry {
    pub(super) server: ServerJson,
    /// Registry-managed metadata (lifecycle status / timestamps).
    #[serde(rename = "_meta", default)]
    pub(super) meta: RegistryEntryMeta,
}

#[derive(Deserialize, Default)]
pub(super) struct RegistryEntryMeta {
    #[serde(rename = "io.modelcontextprotocol.registry/official", default)]
    pub(super) official: RegistryOfficialMeta,
}

#[derive(Deserialize, Default)]
pub(super) struct RegistryOfficialMeta {
    /// "active" | "deprecated" | "deleted".
    #[serde(default)]
    pub(super) status: Option<String>,
    #[serde(rename = "updatedAt", default)]
    pub(super) updated_at: Option<String>,
}

#[derive(Deserialize, Default)]
pub(super) struct RegistryMetadata {
    #[serde(rename = "nextCursor")]
    pub(super) next_cursor: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct ServerJson {
    pub(super) name: String,
    #[serde(default)]
    pub(super) title: Option<String>,
    #[serde(default)]
    pub(super) description: Option<String>,
    #[serde(default)]
    pub(super) version: Option<String>,
    #[serde(default)]
    pub(super) repository: Option<RepositoryJson>,
    #[serde(default)]
    pub(super) packages: Vec<PackageJson>,
    #[serde(default)]
    pub(super) remotes: Vec<RemoteJson>,
    /// Server-declared configuration inputs (Argument schema) — powers dynamic
    /// config-form rendering on the frontend.
    #[serde(default)]
    pub(super) inputs: Vec<InputJson>,
    /// Official project website URL.
    #[serde(rename = "websiteUrl", default)]
    pub(super) website_url: Option<String>,
}

/// A declared configuration input (matches the registry Argument schema).
#[derive(Serialize, Deserialize)]
pub(super) struct InputJson {
    pub(super) name: String,
    /// "positional" | "named" (argument type).
    #[serde(default)]
    pub(super) r#type: Option<String>,
    /// "string" | "number" | "boolean" | "filepath".
    #[serde(default)]
    pub(super) format: Option<String>,
    #[serde(rename = "isRequired", default)]
    pub(super) is_required: bool,
    #[serde(rename = "isSecret", default)]
    pub(super) is_secret: bool,
    #[serde(rename = "isRepeated", default)]
    pub(super) is_repeated: bool,
    #[serde(default)]
    pub(super) default: Option<serde_json::Value>,
    #[serde(default)]
    pub(super) placeholder: Option<String>,
    #[serde(default)]
    pub(super) choices: Vec<String>,
    /// Positional-arg hint (used in remote URL variable substitution).
    #[serde(rename = "valueHint", default)]
    pub(super) value_hint: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct RepositoryJson {
    #[serde(default)]
    pub(super) url: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct PackageJson {
    #[serde(rename = "registryType", default)]
    pub(super) registry_type: String,
    #[serde(default)]
    pub(super) identifier: Option<String>,
    #[serde(default)]
    pub(super) runtime_hint: Option<String>,
    #[serde(default)]
    pub(super) transport: Option<TransportJson>,
    #[serde(rename = "runtimeArguments", default)]
    pub(super) runtime_arguments: Vec<ArgJson>,
    #[serde(rename = "packageArguments", default)]
    pub(super) package_arguments: Vec<ArgJson>,
    #[serde(rename = "environmentVariables", default)]
    pub(super) environment_variables: Vec<EnvVarJson>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct TransportJson {
    #[serde(rename = "type")]
    pub(super) kind: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct ArgJson {
    pub(super) value: String,
    /// Optional flag name for named arguments (e.g. `-t` before `stdio`).
    #[serde(default)]
    pub(super) name: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct EnvVarJson {
    pub(super) name: String,
    #[serde(rename = "isSecret", default)]
    pub(super) is_secret: bool,
    #[serde(rename = "isRequired", default)]
    pub(super) is_required: bool,
    #[serde(default)]
    pub(super) default: Option<serde_json::Value>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct RemoteJson {
    #[serde(rename = "type")]
    pub(super) kind: String,
    pub(super) url: String,
}

/// Last path segment of a registry name (e.g. "filesystem" from "io.github.x/filesystem").
pub(super) fn last_segment(name: &str) -> String {
    name.rsplit('/').next().unwrap_or(name).to_string()
}
