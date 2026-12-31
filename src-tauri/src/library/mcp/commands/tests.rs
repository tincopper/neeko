//! `library::mcp::commands` 的回归测试。

use super::connection_test::test_mcp_connection_logic;
use super::dto::mcp_record_to_dto;
use super::*;
use crate::library::skill::types::McpServerRecord;
use std::collections::HashMap;

fn remote_server(url: Option<&str>, transport: &str) -> McpServerRecord {
    McpServerRecord {
        id: "mcp-test".to_string(),
        name: "remote-server".to_string(),
        description: None,
        command: String::new(),
        url: url.map(str::to_string),
        args_json: "[]".to_string(),
        env_json: "{}".to_string(),
        transport: transport.to_string(),
        scope: "global".to_string(),
        project_id: None,
        source_registry: None,
        source_ref: None,
        tags: vec![],
        enabled: true,
        usage_count: 0,
        last_used_at: None,
        created_at: 1,
        updated_at: 1,
    }
}

#[tokio::test]
async fn remote_http_server_with_url_reports_ready() {
    let server = remote_server(Some("https://mcp.example.com/mcp"), "http");
    let result = test_mcp_connection_logic(server).await.unwrap();
    assert!(!result.command_found, "message: {}", result.message);
}

#[tokio::test]
async fn remote_sse_server_with_url_reports_ready() {
    let server = remote_server(Some("https://mcp.example.com/sse"), "sse");
    let result = test_mcp_connection_logic(server).await.unwrap();
    assert!(!result.command_found);
}

#[tokio::test]
async fn remote_http_server_without_url_errors() {
    let server = remote_server(None, "http");
    let result = test_mcp_connection_logic(server).await.unwrap();
    assert!(!result.command_found);
    assert!(result.message.contains("URL is required"));
}

#[tokio::test]
async fn remote_http_server_with_non_http_url_errors() {
    let server = remote_server(Some("ftp://example.com/mcp"), "http");
    let result = test_mcp_connection_logic(server).await.unwrap();
    assert!(!result.command_found);
    assert!(result.message.contains("must start with"));
}

#[tokio::test]
async fn stdio_server_still_checks_command() {
    let mut server = remote_server(None, "stdio");
    server.command = "__neeko_definitely_missing_cmd__".to_string();
    let result = test_mcp_connection_logic(server).await.unwrap();
    assert!(!result.command_found);
    assert!(result.message.contains("Failed to launch") || result.message.contains("not found"));
}

// ─── DTO conversion tests ──────────────────────────────────────────────

fn make_mcp_record() -> McpServerRecord {
    McpServerRecord {
        id: "test-id".to_string(),
        name: "test-server".to_string(),
        description: Some("A test server".to_string()),
        command: "npx".to_string(),
        url: None,
        args_json: r#"["-y","@modelcontextprotocol/server-filesystem"]"#.to_string(),
        env_json: r#"{"KEY":"value"}"#.to_string(),
        transport: "stdio".to_string(),
        scope: "global".to_string(),
        project_id: None,
        source_registry: None,
        source_ref: None,
        tags: vec!["fs".to_string()],
        enabled: true,
        usage_count: 5,
        last_used_at: Some(1234567890),
        created_at: 1000,
        updated_at: 2000,
    }
}

#[test]
fn mcp_record_to_dto_preserves_all_fields() {
    let record = make_mcp_record();
    let dto = mcp_record_to_dto(&record);
    assert_eq!(dto.id, "test-id");
    assert_eq!(dto.name, "test-server");
    assert_eq!(dto.description.as_deref(), Some("A test server"));
    assert_eq!(dto.command, "npx");
    assert_eq!(dto.url, None);
    assert_eq!(dto.transport, "stdio");
    assert_eq!(dto.scope, "global");
    assert_eq!(dto.project_id, None);
    assert!(dto.enabled);
    assert_eq!(dto.usage_count, 5);
    assert_eq!(dto.last_used_at, Some(1234567890));
    assert_eq!(dto.tags, vec!["fs".to_string()]);
}

#[test]
fn mcp_record_to_dto_parses_args_and_env() {
    let record = make_mcp_record();
    let dto = mcp_record_to_dto(&record);
    assert_eq!(dto.args.len(), 2);
    assert_eq!(dto.args[0], "-y");
    assert_eq!(dto.args[1], "@modelcontextprotocol/server-filesystem");
    assert_eq!(dto.env.get("KEY").map(String::as_str), Some("value"));
}

#[test]
fn mcp_record_to_dto_invalid_json_falls_back_to_defaults() {
    let mut record = make_mcp_record();
    record.args_json = "not valid json".to_string();
    record.env_json = "also not valid".to_string();
    let dto = mcp_record_to_dto(&record);
    assert!(
        dto.args.is_empty(),
        "invalid args_json should fall back to empty vec"
    );
    assert!(
        dto.env.is_empty(),
        "invalid env_json should fall back to empty map"
    );
    // Other fields must still be preserved
    assert_eq!(dto.name, "test-server");
    assert_eq!(dto.command, "npx");
}

#[test]
fn mcp_record_to_dto_empty_args_and_env() {
    let mut record = make_mcp_record();
    record.args_json = "[]".to_string();
    record.env_json = "{}".to_string();
    let dto = mcp_record_to_dto(&record);
    assert!(dto.args.is_empty());
    assert!(dto.env.is_empty());
}

#[test]
fn mcp_record_to_dto_preserves_timestamps() {
    let record = make_mcp_record();
    let dto = mcp_record_to_dto(&record);
    assert_eq!(dto.created_at, 1000);
    assert_eq!(dto.updated_at, 2000);
}

// ─── Input deserialization tests ───────────────────────────────────────

#[test]
fn create_server_input_defaults_from_minimal_json() {
    let json = r#"{"name":"test","command":"npx"}"#;
    let input: CreateMcpServerInput = serde_json::from_str(json).unwrap();
    assert_eq!(input.name, "test");
    assert_eq!(input.command, "npx");
    assert_eq!(input.args, None);
    assert_eq!(input.env, None);
    assert_eq!(input.transport, None);
    assert_eq!(input.scope, None);
    assert_eq!(input.project_id, None);
    assert_eq!(input.source_registry, None);
    assert_eq!(input.source_ref, None);
    assert_eq!(input.tags, None);
    assert_eq!(input.description, None);
    assert_eq!(input.url, None);
}

#[test]
fn create_server_input_parses_all_fields() {
    let json = r#"{
        "name": "fs",
        "description": "Filesystem server",
        "command": "npx",
        "url": null,
        "args": ["-y", "@modelcontextprotocol/server-filesystem"],
        "env": {"TOKEN": "abc"},
        "transport": "stdio",
        "scope": "project",
        "projectId": "proj-123",
        "sourceRegistry": "registry.modelcontextprotocol.io",
        "sourceRef": "io.github.modelcontextprotocol/filesystem",
        "tags": ["fs", "local"]
    }"#;
    let input: CreateMcpServerInput = serde_json::from_str(json).unwrap();
    assert_eq!(input.name, "fs");
    assert_eq!(input.description.as_deref(), Some("Filesystem server"));
    assert_eq!(input.command, "npx");
    assert_eq!(
        input.args.as_deref(),
        Some(
            &[
                "-y".to_string(),
                "@modelcontextprotocol/server-filesystem".to_string()
            ][..]
        )
    );
    assert_eq!(
        input.env.as_ref().unwrap().get("TOKEN").map(String::as_str),
        Some("abc")
    );
    assert_eq!(input.transport.as_deref(), Some("stdio"));
    assert_eq!(input.scope.as_deref(), Some("project"));
    assert_eq!(input.project_id.as_deref(), Some("proj-123"));
    assert_eq!(
        input.source_registry.as_deref(),
        Some("registry.modelcontextprotocol.io")
    );
    assert_eq!(
        input.source_ref.as_deref(),
        Some("io.github.modelcontextprotocol/filesystem")
    );
    assert_eq!(
        input.tags.as_deref(),
        Some(&["fs".to_string(), "local".to_string()][..])
    );
}

#[test]
fn deploy_mcp_input_round_trip() {
    let input = DeployMcpInput {
        mcp_id: "mcp-1".to_string(),
        agent_id: "claude".to_string(),
        project_path: Some("/Users/test/project".to_string()),
    };
    let json = serde_json::to_string(&input).unwrap();
    let parsed: DeployMcpInput = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.mcp_id, "mcp-1");
    assert_eq!(parsed.agent_id, "claude");
    assert_eq!(parsed.project_path.as_deref(), Some("/Users/test/project"));
}

#[test]
fn deploy_command_input_round_trip() {
    let input = DeployCommandInput {
        command_id: "cmd-1".to_string(),
        agent_id: "gemini".to_string(),
        project_path: None,
    };
    let json = serde_json::to_string(&input).unwrap();
    let parsed: DeployCommandInput = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.command_id, "cmd-1");
    assert_eq!(parsed.agent_id, "gemini");
    assert_eq!(parsed.project_path, None);
}

#[test]
fn remove_deployed_mcp_input_round_trip() {
    let input = RemoveDeployedMcpInput {
        server_name: "my-server".to_string(),
        agent_id: "codex".to_string(),
        project_path: Some("/tmp/proj".to_string()),
    };
    let json = serde_json::to_string(&input).unwrap();
    let parsed: RemoveDeployedMcpInput = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.server_name, "my-server");
    assert_eq!(parsed.agent_id, "codex");
    assert_eq!(parsed.project_path.as_deref(), Some("/tmp/proj"));
}

#[test]
fn remove_deployed_command_input_round_trip() {
    let input = RemoveDeployedCommandInput {
        command_name: "my-cmd".to_string(),
        agent_id: "opencode".to_string(),
        project_path: None,
    };
    let json = serde_json::to_string(&input).unwrap();
    let parsed: RemoveDeployedCommandInput = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.command_name, "my-cmd");
    assert_eq!(parsed.agent_id, "opencode");
    assert_eq!(parsed.project_path, None);
}

// ─── Output DTO tests ──────────────────────────────────────────────────

#[test]
fn mcp_test_result_serialization() {
    let result = McpTestResult {
        command_found: true,
        command: "npx".to_string(),
        message: "ready".to_string(),
    };
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(json["command_found"], true);
    assert_eq!(json["command"], "npx");
    assert_eq!(json["message"], "ready");
}

#[test]
fn mcp_test_result_serialization_false_command_found() {
    let result = McpTestResult {
        command_found: false,
        command: "missing".to_string(),
        message: "not found".to_string(),
    };
    let json = serde_json::to_value(&result).unwrap();
    assert_eq!(json["command_found"], false);
    assert_eq!(json["command"], "missing");
}

#[test]
fn mcp_tag_group_dto_clone_and_debug() {
    let dto = McpTagGroupDto {
        id: "tg-1".to_string(),
        name: "My Group".to_string(),
        description: Some("desc".to_string()),
        icon: Some("folder".to_string()),
        sort_order: 3,
        server_count: 7,
    };
    let cloned = dto.clone();
    assert_eq!(cloned.id, dto.id);
    assert_eq!(cloned.server_count, 7);
    // Debug trait must be implemented
    let debug = format!("{:?}", dto);
    assert!(debug.contains("McpTagGroupDto"));
}

#[test]
fn mcp_server_target_dto_clone_and_debug() {
    let dto = McpServerTargetDto {
        id: "tgt-1".to_string(),
        server_id: "srv-1".to_string(),
        agent_id: "claude".to_string(),
        target_path: "/home/user/.claude.json".to_string(),
        status: "success".to_string(),
        deployed_at: Some(1234567890),
        last_error: None,
    };
    let cloned = dto.clone();
    assert_eq!(cloned.id, dto.id);
    assert_eq!(cloned.target_path, "/home/user/.claude.json");
    let debug = format!("{:?}", dto);
    assert!(debug.contains("McpServerTargetDto"));
}

#[test]
fn mcp_server_dto_out_clone_and_debug() {
    let dto = McpServerDtoOut {
        id: "srv-1".to_string(),
        name: "fs".to_string(),
        description: None,
        command: "npx".to_string(),
        url: None,
        args: vec![],
        env: HashMap::new(),
        transport: "stdio".to_string(),
        scope: "global".to_string(),
        project_id: None,
        source_registry: None,
        source_ref: None,
        tags: vec![],
        enabled: true,
        usage_count: 0,
        last_used_at: None,
        created_at: 0,
        updated_at: 0,
    };
    let cloned = dto.clone();
    assert_eq!(cloned.id, dto.id);
    let debug = format!("{:?}", dto);
    assert!(debug.contains("McpServerDtoOut"));
}

// ─── Slash resource DTO tests ──────────────────────────────────────────

#[test]
fn slash_resource_dto_serialization() {
    let dto = SlashResourceDto {
        kind: "command".to_string(),
        id: "cmd-1".to_string(),
        name: "deploy".to_string(),
        content: "/deploy {{project}}".to_string(),
        slash: Some("deploy".to_string()),
    };
    let json = serde_json::to_value(&dto).unwrap();
    assert_eq!(json["kind"], "command");
    assert_eq!(json["slash"], "deploy");
}

#[test]
fn deployed_mcp_dto_serialization() {
    let dto = DeployedMcpDto {
        agent_id: "claude".to_string(),
        servers: vec![
            serde_json::json!({"name": "fs"}),
            serde_json::json!({"name": "git"}),
        ],
    };
    let json = serde_json::to_value(&dto).unwrap();
    assert_eq!(json["agent_id"], "claude");
    assert_eq!(json["servers"].as_array().unwrap().len(), 2);
}
