use super::*;

const NPM_SAMPLE: &str = r#"{
    "name": "com.pulsemcp/remote-filesystem",
    "description": "MCP server for remote filesystem operations on cloud storage.",
    "repository": { "url": "https://github.com/pulsemcp/mcp-servers", "source": "github" },
    "version": "0.1.5",
    "packages": [{
        "registryType": "npm",
        "identifier": "remote-filesystem-mcp-server",
        "version": "0.1.5",
        "runtimeHint": "npx",
        "transport": { "type": "stdio" },
        "runtimeArguments": [ { "value": "-y", "type": "positional" } ],
        "environmentVariables": [
            { "description": "Bucket name.", "isRequired": true, "name": "GCS_BUCKET" },
            { "description": "Private key.", "isSecret": true, "name": "GCS_PRIVATE_KEY" },
            { "description": "Public flag.", "default": "false", "name": "GCS_MAKE_PUBLIC" }
        ]
    }]
}"#;

const SNYK_SAMPLE: &str = r#"{
    "name": "io.snyk/mcp",
    "description": "MCP server provided by the Snyk CLI",
    "version": "1.1298.0",
    "packages": [{
        "registryType": "npm",
        "identifier": "snyk",
        "transport": { "type": "stdio" },
        "packageArguments": [
            { "value": "mcp", "type": "positional" },
            { "value": "stdio", "type": "named", "name": "-t" }
        ]
    }]
}"#;

const PYPI_SAMPLE: &str = r#"{
    "name": "io.github.benseverndev-oss/goldenpipe",
    "title": "GoldenPipe",
    "description": "Chain GoldenCheck + Flow + Match.",
    "version": "1.4.0",
    "packages": [{
        "registryType": "pypi",
        "identifier": "goldenpipe",
        "version": "1.4.0",
        "runtimeHint": "uvx",
        "transport": { "type": "stdio" }
    }]
}"#;

const REMOTE_HTTP_SAMPLE: &str = r#"{
    "name": "ac.inference.sh/mcp",
    "description": "Inference MCP gateway",
    "version": "1.0.0",
    "remotes": [ { "type": "streamable-http", "url": "https://api.inference.sh/mcp" } ]
}"#;

const REMOTE_SSE_SAMPLE: &str = r#"{
    "name": "io.github.humanjesse/textarttools-mcp",
    "remotes": [ { "type": "sse", "url": "https://humanjesse.github.io/textarttools-mcp/sse" } ]
}"#;

const MALFORMED: &str = r#"{"name": "broken", "packages": "not-an-array"}"#;

fn parse(v: &str) -> serde_json::Value {
    serde_json::from_str(v).unwrap()
}

#[test]
fn derive_transports_npm_package_is_stdio() {
    assert_eq!(derive_transports(&parse(NPM_SAMPLE)), vec!["stdio"]);
}

#[test]
fn derive_transports_remote_maps_http_and_sse() {
    assert_eq!(derive_transports(&parse(REMOTE_HTTP_SAMPLE)), vec!["http"]);
    assert_eq!(derive_transports(&parse(REMOTE_SSE_SAMPLE)), vec!["sse"]);
}

#[test]
fn derive_transports_malformed_is_empty() {
    assert!(derive_transports(&parse(MALFORMED)).is_empty());
}

#[test]
fn generate_config_npm_package() {
    let cfg = generate_config(&parse(NPM_SAMPLE)).unwrap().unwrap();
    assert_eq!(cfg.name, "remote-filesystem");
    assert_eq!(cfg.command, "npx");
    assert_eq!(cfg.args, vec!["-y", "remote-filesystem-mcp-server"]);
    assert_eq!(cfg.transport, "stdio");
    assert!(cfg.url.is_none());
}

#[test]
fn generate_config_npm_with_package_arguments() {
    let cfg = generate_config(&parse(SNYK_SAMPLE)).unwrap().unwrap();
    assert_eq!(cfg.command, "npx");
    assert_eq!(cfg.args, vec!["-y", "snyk", "mcp", "-t", "stdio"]);
    assert_eq!(cfg.name, "mcp");
}

#[test]
fn generate_config_pypi_uses_runtime_hint() {
    let cfg = generate_config(&parse(PYPI_SAMPLE)).unwrap().unwrap();
    assert_eq!(cfg.command, "uvx");
    assert_eq!(cfg.args, vec!["goldenpipe"]);
    assert_eq!(cfg.name, "GoldenPipe");
}

#[test]
fn generate_config_remote_http() {
    let cfg = generate_config(&parse(REMOTE_HTTP_SAMPLE))
        .unwrap()
        .unwrap();
    assert_eq!(cfg.transport, "http");
    assert_eq!(cfg.url.as_deref(), Some("https://api.inference.sh/mcp"));
    assert!(cfg.command.is_empty());
    assert!(cfg.args.is_empty());
}

#[test]
fn generate_config_remote_sse() {
    let cfg = generate_config(&parse(REMOTE_SSE_SAMPLE)).unwrap().unwrap();
    assert_eq!(cfg.transport, "sse");
    assert_eq!(
        cfg.url.as_deref(),
        Some("https://humanjesse.github.io/textarttools-mcp/sse")
    );
}

#[test]
fn generate_config_env_vars_keep_secret_and_required_flags() {
    let cfg = generate_config(&parse(NPM_SAMPLE)).unwrap().unwrap();
    let bucket = cfg.env.iter().find(|e| e.name == "GCS_BUCKET").unwrap();
    assert!(bucket.is_required);
    assert!(!bucket.is_secret);
    let key = cfg
        .env
        .iter()
        .find(|e| e.name == "GCS_PRIVATE_KEY")
        .unwrap();
    assert!(key.is_secret);
    assert!(!key.is_required);
    let public = cfg
        .env
        .iter()
        .find(|e| e.name == "GCS_MAKE_PUBLIC")
        .unwrap();
    assert_eq!(public.default.as_deref(), Some("false"));
}

#[test]
fn generate_config_malformed_degrades_to_none() {
    assert!(generate_config(&parse(MALFORMED)).unwrap().is_none());
}

#[test]
fn generate_config_never_panics_on_missing_fields() {
    let minimal = parse(r#"{"name":"x/y"}"#);
    let cfg = generate_config(&minimal).unwrap();
    assert!(cfg.is_none());
}
