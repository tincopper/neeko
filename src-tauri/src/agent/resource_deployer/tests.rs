//! 资源部署器单测。

use super::core::ResourceDeployer;
use crate::common::agent::types::{AgentConfig, DeploySpec};
use crate::library::skill::types::{McpServerRecord, PromptRecord};
use tempfile::tempdir;

/// 构造一个指向临时目录的测试 agent（注入 deploy 目标）。
fn test_agent(id: &str, mcp: Option<&str>, commands: Option<&str>) -> AgentConfig {
    AgentConfig {
        id: id.into(),
        name: id.into(),
        command: "test".into(),
        enabled: true,
        deploy: DeploySpec {
            skills: "{{projectPath}}/.test/skills".into(),
            commands: commands.map(String::from),
            mcp_config: mcp.map(String::from),
        },
        // `AgentConfig` 字段较多且会随能力演进而增删；夹具只关心 deploy 相关字段，
        // 其余取默认值 —— 否则每加一个字段都要回来改一遍测试。
        ..AgentConfig::default()
    }
}

#[test]
fn deploy_mcp_json_creates_config() {
    let tmp = tempdir().unwrap();
    let config_path = tmp.path().join("claude-settings.json");
    let deployer = ResourceDeployer::with_agents(vec![test_agent(
        "claude-code",
        Some(config_path.to_str().unwrap()),
        None,
    )]);

    let server = McpServerRecord {
        id: "mcp-1".into(),
        name: "test-server".into(),
        description: Some("A test MCP server".into()),
        command: "npx".into(),
        url: None,
        args_json: r#"["-y","@modelcontextprotocol/server-filesystem"]"#.into(),
        env_json: r#"{"HOME":"/home/user"}"#.into(),
        transport: "stdio".into(),
        scope: "global".into(),
        project_id: None,
        source_registry: None,
        source_ref: None,
        tags: vec!["fs".into()],
        enabled: true,
        usage_count: 0,
        last_used_at: None,
        created_at: 0,
        updated_at: 0,
    };

    let result = deployer.deploy_mcp(&server, "claude-code", None).unwrap();
    assert!(result.success);
    assert!(config_path.exists());

    let content = std::fs::read_to_string(&config_path).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&content).unwrap();
    assert!(parsed["mcpServers"]["test-server"].is_object());
    assert_eq!(parsed["mcpServers"]["test-server"]["command"], "npx");
}

#[test]
fn deploy_mcp_http_writes_url_config() {
    let tmp = tempdir().unwrap();
    let config_path = tmp.path().join("settings.json");
    let deployer = ResourceDeployer::with_agents(vec![test_agent(
        "claude-code",
        Some(config_path.to_str().unwrap()),
        None,
    )]);

    let server = McpServerRecord {
        id: "mcp-http".into(),
        name: "remote-server".into(),
        description: None,
        command: String::new(),
        url: Some("https://mcp.example.com/mcp".into()),
        args_json: "[]".into(),
        env_json: "{}".into(),
        transport: "http".into(),
        scope: "global".into(),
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

    let result = deployer.deploy_mcp(&server, "claude-code", None).unwrap();
    assert!(result.success);

    let content = std::fs::read_to_string(&config_path).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&content).unwrap();
    let def = &parsed["mcpServers"]["remote-server"];
    assert_eq!(def["type"], "http");
    assert_eq!(def["url"], "https://mcp.example.com/mcp");
    assert!(def.get("command").is_none());

    let deployed = deployer.list_deployed_mcp("claude-code", None).unwrap();
    assert_eq!(deployed.len(), 1);
    assert_eq!(deployed[0]["name"], "remote-server");
    assert_eq!(deployed[0]["transport"], "http");
}

#[test]
fn deploy_mcp_http_without_url_errors() {
    let tmp = tempdir().unwrap();
    let config_path = tmp.path().join("settings.json");
    let deployer = ResourceDeployer::with_agents(vec![test_agent(
        "claude-code",
        Some(config_path.to_str().unwrap()),
        None,
    )]);

    let server = McpServerRecord {
        id: "mcp-http".into(),
        name: "remote-server".into(),
        description: None,
        command: String::new(),
        url: None,
        args_json: "[]".into(),
        env_json: "{}".into(),
        transport: "http".into(),
        scope: "global".into(),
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

    let err = deployer
        .deploy_mcp(&server, "claude-code", None)
        .unwrap_err();
    assert!(err.to_string().contains("URL is required"));
    assert!(!config_path.exists());
}

#[test]
fn list_deployed_mcp_returns_servers() {
    let tmp = tempdir().unwrap();
    let config_path = tmp.path().join("settings.json");
    std::fs::write(
        &config_path,
        r#"{"mcpServers": {"fs": {"command": "npx", "args": ["-y", "fs-mcp"]}}}"#,
    )
    .unwrap();

    let deployer = ResourceDeployer::with_agents(vec![test_agent(
        "claude-code",
        Some(config_path.to_str().unwrap()),
        None,
    )]);

    let deployed = deployer.list_deployed_mcp("claude-code", None).unwrap();
    assert_eq!(deployed.len(), 1);
    assert_eq!(deployed[0]["name"], "fs");
}

#[test]
fn deploy_command_writes_markdown_file() {
    let tmp = tempdir().unwrap();
    let cmd_dir = tmp.path().join("commands");
    let deployer = ResourceDeployer::with_agents(vec![test_agent(
        "claude-code",
        None,
        Some(cmd_dir.to_str().unwrap()),
    )]);

    let command = PromptRecord {
        id: "cmd-1".into(),
        name: "Review".into(),
        description: Some("Review code changes".into()),
        content: "Review the current branch against {{base}}.".into(),
        slash: Some("review".into()),
        tags: vec!["review".into()],
        scope: "global".into(),
        project_id: None,
        variables: vec![],
        kind: "command".into(),
        favorite: false,
        usage_count: 0,
        last_used_at: None,
        created_at: 0,
        updated_at: 0,
    };

    let result = deployer
        .deploy_command(&command, "claude-code", None)
        .unwrap();
    assert!(result.success);

    let cmd_file = cmd_dir.join("review.md");
    assert!(cmd_file.exists());
    let content = std::fs::read_to_string(&cmd_file).unwrap();
    assert!(content.contains("description: Review code changes"));
    assert!(content.contains("Review the current branch against {{base}}."));
}

#[test]
fn agents_supporting_filters_by_capability() {
    let deployer = ResourceDeployer::new();
    let mcp_agents = deployer.agents_supporting("mcp");
    assert!(mcp_agents.contains(&"claude-code".to_string()));
    assert!(mcp_agents.contains(&"opencode".to_string()));
}

#[test]
fn mcp_unsupported_agent_errors() {
    let deployer = ResourceDeployer::new();
    let err = deployer
        .deploy_mcp(
            &McpServerRecord {
                id: "m".into(),
                name: "s".into(),
                description: None,
                command: "npx".into(),
                url: None,
                args_json: "[]".into(),
                env_json: "{}".into(),
                transport: "stdio".into(),
                scope: "global".into(),
                project_id: None,
                source_registry: None,
                source_ref: None,
                tags: vec![],
                enabled: true,
                usage_count: 0,
                last_used_at: None,
                created_at: 0,
                updated_at: 0,
            },
            "mockAgent",
            None,
        )
        .unwrap_err();
    assert!(err.to_string().contains("does not support MCP"));
}
