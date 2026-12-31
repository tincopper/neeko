//! `LibraryStore` 的回归测试。
//!
//! 门面与记录类型由 [`super`] re-export，所以 `use super::*` 即可取到
//! `LibraryStore` / `SkillRecord` / `PromptRecord` / `McpServerRecord`。

use super::*;

#[test]
fn open_in_memory_and_migrate() {
    let store = LibraryStore::open_in_memory().unwrap();
    store.set_setting("test_key", "test_value").unwrap();
    let val = store.get_setting("test_key").unwrap();
    assert_eq!(val, Some("test_value".to_string()));
}

#[test]
fn all_methods_accessible() {
    let store = LibraryStore::open_in_memory().unwrap();

    // Skills CRUD
    let skill = SkillRecord {
        id: "s1".into(),
        name: "test-skill".into(),
        description: None,
        source_type: "git".into(),
        source_ref: Some("https://example.com".into()),
        source_ref_resolved: None,
        source_subpath: None,
        source_branch: None,
        source_revision: None,
        remote_revision: None,
        central_path: "/tmp/skill".into(),
        content_hash: None,
        enabled: true,
        status: "ok".into(),
        update_status: "unknown".into(),
        last_checked_at: None,
        last_check_error: None,
        created_at: 1,
        updated_at: 1,
    };
    store.insert_skill(&skill).unwrap();
    assert_eq!(store.get_all_skills().unwrap().len(), 1);
    assert!(store.get_skill_by_id("s1").unwrap().is_some());
    store.delete_skill("s1").unwrap();
    assert_eq!(store.get_all_skills().unwrap().len(), 0);

    // Prompts
    let prompt = PromptRecord {
        id: "p1".into(),
        name: "test-prompt".into(),
        description: None,
        content: "test content".into(),
        slash: None,
        tags: vec![],
        scope: "global".into(),
        project_id: None,
        variables: vec![],
        kind: "prompt".into(),
        favorite: false,
        usage_count: 0,
        last_used_at: None,
        created_at: 1,
        updated_at: 1,
    };
    store.insert_prompt(&prompt).unwrap();
    assert_eq!(store.get_all_prompts().unwrap().len(), 1);
    store.delete_prompt("p1").unwrap();

    // MCP Servers
    let server = McpServerRecord {
        id: "m1".into(),
        name: "test-mcp".into(),
        description: None,
        command: "echo".into(),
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
        created_at: 1,
        updated_at: 1,
    };
    store.insert_mcp_server(&server).unwrap();
    assert_eq!(store.get_all_mcp_servers().unwrap().len(), 1);
    store.delete_mcp_server("m1").unwrap();
}
