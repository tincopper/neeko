//! 启动配置模板生成与传输类型推导（纯解析，无网络）。

use anyhow::Result;

use super::types::{
    last_segment, ArgJson, McpRegistryEnvVar, McpRegistryGeneratedConfig, McpRegistryInput,
    PackageJson, RemoteJson, ServerJson,
};

/// Derive the transport strings present on a server ("stdio" from packages,
/// "http"/"sse" from remotes), deduped in stable order.
#[must_use]
pub fn derive_transports(json: &serde_json::Value) -> Vec<String> {
    match serde_json::from_value::<ServerJson>(json.clone()) {
        Ok(parsed) => derive_transports_json(&parsed),
        Err(_) => Vec::new(),
    }
}

pub(super) fn derive_transports_json(json: &ServerJson) -> Vec<String> {
    let mut transports = Vec::new();
    for pkg in &json.packages {
        if let Some(transport) = &pkg.transport {
            push_unique(&mut transports, normalize_transport(&transport.kind));
        }
    }
    for remote in &json.remotes {
        push_unique(&mut transports, normalize_transport(&remote.kind));
    }
    transports
}

/// Map a registry transport kind to our frontend union.
fn normalize_transport(kind: &str) -> String {
    match kind {
        "stdio" => "stdio".to_string(),
        "streamable-http" => "http".to_string(),
        "sse" => "sse".to_string(),
        other => other.to_string(),
    }
}

fn push_unique(v: &mut Vec<String>, s: String) {
    if !v.contains(&s) {
        v.push(s);
    }
}

/// Flatten a registry argument into CLI tokens. Named args become `[name, value]`.
fn flatten_arg(arg: &ArgJson) -> Vec<String> {
    let mut out = Vec::with_capacity(2);
    if let Some(name) = &arg.name {
        if !name.is_empty() {
            out.push(name.clone());
        }
    }
    out.push(arg.value.clone());
    out
}

/// Render an env default value as a plain string (unquoted).
fn default_value_to_string(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Generate a launch-config template from a parsed server.json.
///
/// Returns `Ok(None)` when the JSON cannot be parsed or has no usable
/// package/remote (graceful degradation, never panics).
pub fn generate_config(json: &serde_json::Value) -> Result<Option<McpRegistryGeneratedConfig>> {
    let parsed: ServerJson = match serde_json::from_value(json.clone()) {
        Ok(parsed) => parsed,
        Err(_) => return Ok(None),
    };
    Ok(generate_from_parsed(&parsed))
}

fn generate_from_parsed(json: &ServerJson) -> Option<McpRegistryGeneratedConfig> {
    if let Some(pkg) = pick_package(&json.packages) {
        return Some(config_from_package(json, pkg));
    }
    if let Some(remote) = json.remotes.first() {
        return Some(config_from_remote(json, remote));
    }
    None
}

/// Select the package to prefer: npm > pypi > nuget > other (first parseable).
fn pick_package(packages: &[PackageJson]) -> Option<&PackageJson> {
    let rank = |p: &PackageJson| match p.registry_type.as_str() {
        "npm" => 0,
        "pypi" => 1,
        "nuget" => 2,
        _ => 3,
    };
    packages
        .iter()
        .filter(|p| p.identifier.as_deref().is_some_and(|i| !i.is_empty()))
        .min_by_key(|p| rank(p))
}

/// Build a stdio launch template from an npm/pypi/nuget package.
fn config_from_package(json: &ServerJson, pkg: &PackageJson) -> McpRegistryGeneratedConfig {
    let identifier = pkg.identifier.clone().unwrap_or_default();
    let command = pkg
        .runtime_hint
        .clone()
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(|| default_command(&pkg.registry_type));

    let mut args: Vec<String> = pkg.runtime_arguments.iter().flat_map(flatten_arg).collect();
    // npm packages conventionally need -y for npx; inject when not already present.
    if command == "npx" && !args.contains(&"-y".to_string()) {
        args.insert(0, "-y".to_string());
    }
    args.push(identifier);
    args.extend(pkg.package_arguments.iter().flat_map(flatten_arg));

    let env = pkg
        .environment_variables
        .iter()
        .map(|e| McpRegistryEnvVar {
            name: e.name.clone(),
            is_secret: e.is_secret,
            is_required: e.is_required,
            default: e.default.as_ref().map(default_value_to_string),
        })
        .collect();

    McpRegistryGeneratedConfig {
        name: json
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| last_segment(&json.name)),
        description: json.description.clone(),
        command,
        args,
        env,
        transport: "stdio".to_string(),
        url: None,
        inputs: json
            .inputs
            .iter()
            .map(McpRegistryInput::from_json)
            .collect(),
    }
}

/// Default launcher command per registry type.
fn default_command(registry_type: &str) -> String {
    match registry_type {
        "pypi" => "uvx".to_string(),
        "nuget" => "dotnet".to_string(),
        _ => "npx".to_string(),
    }
}

/// Build a remote launch template from a streamable-http/sse remote.
fn config_from_remote(json: &ServerJson, remote: &RemoteJson) -> McpRegistryGeneratedConfig {
    McpRegistryGeneratedConfig {
        name: json
            .title
            .clone()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| last_segment(&json.name)),
        description: json.description.clone(),
        command: String::new(),
        args: Vec::new(),
        env: Vec::new(),
        transport: normalize_transport(&remote.kind),
        url: Some(remote.url.clone()),
        inputs: json
            .inputs
            .iter()
            .map(McpRegistryInput::from_json)
            .collect(),
    }
}
