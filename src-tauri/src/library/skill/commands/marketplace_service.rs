//! skills.sh installation service implementation.

use std::sync::Arc;

use tauri::Emitter;

use crate::common::runtime::run_blocking;
use crate::library::skill::dto::{ManagedSkillDtoOut, SkillsShSkillDto};
use crate::library::LibraryStore;

/// Fetch the skills.sh leaderboard (all-time, trending, or hot).
pub(in crate::library::skill) async fn fetch_leaderboard(
    store: Arc<LibraryStore>,
    board: String,
) -> Result<Vec<SkillsShSkillDto>, String> {
    let cache_key = format!("leaderboard_{}", board);

    // Try cache first (5 minute TTL)
    if let Ok(Some(cached)) = store.get_cache(&cache_key, 300) {
        if let Ok(skills) = serde_json::from_str::<Vec<SkillsShSkillDto>>(&cached) {
            return Ok(skills);
        }
    }

    run_blocking(move || {
        let board_type = crate::library::skill::skillssh_api::LeaderboardType::from_str(&board);
        let proxy_url = store.get_setting("proxy_url").ok().flatten();
        let skills = crate::library::skill::skillssh_api::fetch_leaderboard(
            board_type,
            proxy_url.as_deref(),
        )
        .map_err(|e| e.to_string())?;

        let dtos: Vec<SkillsShSkillDto> = skills
            .into_iter()
            .map(|s| SkillsShSkillDto {
                id: s.id,
                skill_id: s.skill_id,
                name: s.name,
                source: s.source,
                installs: s.installs,
            })
            .collect();

        // Cache the result
        if let Ok(json) = serde_json::to_string(&dtos) {
            let _ = store.set_cache(&cache_key, &json);
        }

        Ok(dtos)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Search skills.sh marketplace for skills matching a query.
pub(in crate::library::skill) async fn search_skillssh(
    store: Arc<LibraryStore>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SkillsShSkillDto>, String> {
    let cache_key = format!("search_{}_{}", query, limit.unwrap_or(20));

    // Try cache first (5 minute TTL)
    if let Ok(Some(cached)) = store.get_cache(&cache_key, 300) {
        if let Ok(skills) = serde_json::from_str::<Vec<SkillsShSkillDto>>(&cached) {
            return Ok(skills);
        }
    }

    run_blocking(move || {
        let proxy_url = store.get_setting("proxy_url").ok().flatten();
        let skills = crate::library::skill::skillssh_api::search_skills(
            &query,
            limit.unwrap_or(20),
            proxy_url.as_deref(),
        )
        .map_err(|e| e.to_string())?;

        let dtos: Vec<SkillsShSkillDto> = skills
            .into_iter()
            .map(|s| SkillsShSkillDto {
                id: s.id,
                skill_id: s.skill_id,
                name: s.name,
                source: s.source,
                installs: s.installs,
            })
            .collect();

        // Cache the result
        if let Ok(json) = serde_json::to_string(&dtos) {
            let _ = store.set_cache(&cache_key, &json);
        }

        Ok(dtos)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(in crate::library::skill) async fn install_from_skillssh(
    store: Arc<LibraryStore>,
    source: String,
    skill_id: String,
    app_handle: tauri::AppHandle,
) -> Result<ManagedSkillDtoOut, String> {
    run_blocking(move || {
        // Emit progress: cloning
        let _ = app_handle.emit(
            "install-progress",
            serde_json::json!({
                "skill_id": skill_id,
                "phase": "cloning"
            }),
        );

        // Construct GitHub URL
        let git_url = crate::library::skill::git_fetcher::construct_github_url(&source);

        // Clone the repository
        let proxy_url = store.get_setting("proxy_url").ok().flatten();
        let repo_path = crate::library::skill::git_fetcher::clone_repo_ref(
            &git_url,
            None,
            None,
            proxy_url.as_deref(),
        )
        .map_err(|e| e.to_string())?;

        // Emit progress: installing
        let _ = app_handle.emit(
            "install-progress",
            serde_json::json!({
                "skill_id": skill_id,
                "phase": "installing"
            }),
        );

        // Resolve skill directory (root or common monorepo layouts)
        let skill_dir = {
            let direct = repo_path.join(&skill_id);
            if direct.exists() {
                direct
            } else {
                let mut resolved = None;
                for prefix in ["skills", "packages", ".opencode/skills", ".agents/skills"] {
                    let alt = repo_path.join(prefix).join(&skill_id);
                    if alt.exists() {
                        resolved = Some(alt);
                        break;
                    }
                }
                // Single-skill repo: root itself is the skill
                if resolved.is_none()
                    && crate::library::skill::skill_metadata::is_valid_skill_dir(&repo_path)
                {
                    resolved = Some(repo_path.clone());
                }
                match resolved {
                    Some(p) => p,
                    None => {
                        crate::library::skill::git_fetcher::cleanup_temp(&repo_path);
                        return Err(format!("Skill '{}' not found in repository", skill_id));
                    }
                }
            }
        };

        let result =
            crate::library::skill::installer::install_from_local(&skill_dir, Some(&skill_id))
                .map_err(|e| e.to_string())?;

        // Get revision
        let revision = crate::library::skill::git_fetcher::get_head_revision(&repo_path).ok();

        // Compute relative subpath from repo root
        let source_subpath = skill_dir
            .strip_prefix(&repo_path)
            .ok()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_string_lossy().to_string());

        // Insert skill record
        let now = chrono::Utc::now().timestamp_millis();
        let id = uuid::Uuid::new_v4().to_string();
        let skill = crate::library::skill::types::SkillRecord {
            id: id.clone(),
            name: result.name.clone(),
            description: result.description.clone(),
            source_type: "skillssh".to_string(),
            source_ref: Some(git_url.clone()),
            source_ref_resolved: None,
            source_subpath,
            source_branch: None,
            source_revision: revision,
            remote_revision: None,
            central_path: result.central_path.to_string_lossy().to_string(),
            content_hash: Some(result.content_hash),
            enabled: true,
            status: "ok".to_string(),
            update_status: "up_to_date".to_string(),
            last_checked_at: Some(now),
            last_check_error: None,
            created_at: now,
            updated_at: now,
        };
        store.insert_skill(&skill).map_err(|e| e.to_string())?;

        // Cleanup
        crate::library::skill::git_fetcher::cleanup_temp(&repo_path);

        // Emit progress: done
        let _ = app_handle.emit(
            "install-progress",
            serde_json::json!({
                "skill_id": skill_id,
                "phase": "done"
            }),
        );

        Ok(ManagedSkillDtoOut {
            id,
            name: result.name,
            description: result.description,
            source_type: "skillssh".to_string(),
            source_ref: Some(git_url),
            source_ref_resolved: None,
            source_subpath: None,
            source_branch: None,
            source_revision: None,
            remote_revision: None,
            central_path: result.central_path.to_string_lossy().to_string(),
            enabled: true,
            status: "ok".to_string(),
            update_status: "up_to_date".to_string(),
            last_checked_at: None,
            tags: vec![],
            created_at: now,
            updated_at: now,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
