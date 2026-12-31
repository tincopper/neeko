//! 命令层及其相邻 `service` 的回归测试。

use crate::library::skill::service::{
    deploy_project_skills, existing_skill_doc_path, resolve_project_skill_target,
};
use crate::library::skill::types::SkillRecord;
use crate::library::LibraryStore;

#[cfg(test)]
mod project_skill_sync_tests {
    use super::*;
    use tempfile::tempdir;

    fn skill_record(id: &str, name: &str, central_path: &std::path::Path) -> SkillRecord {
        SkillRecord {
            id: id.to_string(),
            name: name.to_string(),
            description: None,
            source_type: "local".to_string(),
            source_ref: None,
            source_ref_resolved: None,
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: central_path.to_string_lossy().to_string(),
            content_hash: None,
            enabled: true,
            status: "ok".to_string(),
            update_status: "unknown".to_string(),
            last_checked_at: None,
            last_check_error: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn apply_target_is_selected_agent_project_directory_only() {
        let temp = tempdir().unwrap();
        let project = temp.path().join("project");
        let central_skill = temp.path().join("central").join("review");
        let selected_global = temp.path().join("home").join(".claude").join("skills");
        let other_global = temp
            .path()
            .join("home")
            .join(".config")
            .join("opencode")
            .join("skills");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&central_skill).unwrap();
        std::fs::write(central_skill.join("SKILL.md"), "# Review\n").unwrap();

        let (_, skills_dir) =
            resolve_project_skill_target(&project, Some("claude-code"), selected_global.to_str())
                .unwrap();
        let deployed = deploy_project_skills(
            &skills_dir,
            &[skill_record("skill-1", "review", &central_skill)],
        );

        assert_eq!(skills_dir, project.join(".claude").join("skills"));
        assert_eq!(deployed.len(), 1);
        assert_eq!(deployed[0].0, "skill-1");
        assert_eq!(deployed[0].1, skills_dir.join("review"));
        assert!(deployed[0].1.exists());
        assert!(!selected_global.exists());
        assert!(!other_global.exists());
        assert!(!project.join(".config/opencode/skills/review").exists());
    }

    #[test]
    fn apply_target_is_none_without_project_capable_selected_agent() {
        let temp = tempdir().unwrap();
        let project = temp.path().join("project");
        std::fs::create_dir_all(&project).unwrap();

        assert!(resolve_project_skill_target(&project, None, None).is_none());
        assert!(resolve_project_skill_target(&project, Some("claude-code"), None).is_none());
        assert!(
            resolve_project_skill_target(&project, Some("  "), Some("~/.claude/skills")).is_none()
        );
        assert_eq!(std::fs::read_dir(&project).unwrap().count(), 0);
    }
}

#[cfg(test)]
mod mcp_registry_command_tests {
    use super::*;
    use crate::library::mcp::commands::McpRegistrySearchDto;

    #[test]
    fn mcp_registry_search_dto_cache_round_trip() {
        let store = std::sync::Arc::new(LibraryStore::open_in_memory().unwrap());

        let dto = McpRegistrySearchDto {
            servers: vec![
                crate::library::mcp::mcp_registry_api::McpRegistryServerSummary {
                    name: "com.example/filesystem".to_string(),
                    title: "Filesystem".to_string(),
                    description: Some("local filesystem".to_string()),
                    version: Some("1.0.0".to_string()),
                    transports: vec!["stdio".to_string()],
                    repository: None,
                    stars: None,
                    downloads: None,
                    inputs: vec![],
                    status: None,
                    updated_at: None,
                    package_keys: vec![],
                },
            ],
            next_cursor: Some("abc123".to_string()),
        };

        let key = "mcp_registry_search_test";
        let json = serde_json::to_string(&dto).unwrap();
        store.set_cache(key, &json).unwrap();

        let cached = store.get_cache(key, 300).unwrap().unwrap();
        let parsed: McpRegistrySearchDto = serde_json::from_str(&cached).unwrap();
        assert_eq!(parsed.servers.len(), 1);
        assert_eq!(parsed.servers[0].name, "com.example/filesystem");
        assert_eq!(parsed.next_cursor.as_deref(), Some("abc123"));
    }

    #[test]
    fn mcp_registry_search_dto_expired_cache_ignored() {
        let store = std::sync::Arc::new(LibraryStore::open_in_memory().unwrap());
        let dto = McpRegistrySearchDto {
            servers: vec![],
            next_cursor: None,
        };
        store
            .set_cache(
                "mcp_registry_search_expired",
                &serde_json::to_string(&dto).unwrap(),
            )
            .unwrap();
        // A TTL of 0 makes the cached entry stale immediately.
        assert!(store
            .get_cache("mcp_registry_search_expired", 0)
            .unwrap()
            .is_none());
    }
}

/// 原 `commands::tests` 内的单测（拆分后扁平化到本文件，避免 `module_inception`）。
#[test]
fn doc_candidates_resolve_first_existing_and_none_for_empty_dir() {
    let tmp = tempfile::tempdir().unwrap();
    // 空目录 → None（读写两侧据此回落 / 报 NotFound）
    assert!(existing_skill_doc_path(tmp.path()).is_none());

    // 存在次候选 skill.md → 读与写必须命中**同一个已存在文件**（不新建 SKILL.md
    // 遮蔽）。macOS/Windows 默认文件系统大小写不敏感，`SKILL.md` 的 exists()
    // 对 skill.md 为真 —— 断言只取「找到了它、内容一致」，不断言大小写形态（红线 13 同源教训）。
    std::fs::write(tmp.path().join("skill.md"), "body").unwrap();
    let found = existing_skill_doc_path(tmp.path()).expect("skill.md 必须被候选表命中");
    assert_eq!(std::fs::read_to_string(&found).unwrap(), "body");
    assert!(found.parent().unwrap() == tmp.path());
}
