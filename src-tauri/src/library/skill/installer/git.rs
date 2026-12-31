//! Direct git installation and update checks.

use anyhow::Result;

use crate::core::exec::collect_blocking;

use super::super::central_repo;
use super::super::types::{SkillRecord, UpdateStatus};
use super::local::{install_from_local, InstallResult};

/// Install directly from git URL (for atomic operations).
pub fn install_from_git(
    clone_url: &str,
    branch: Option<&str>,
    subpath: Option<&str>,
    name: Option<&str>,
) -> Result<InstallResult> {
    use git2::Repository;

    let temp_dir = tempfile::tempdir_in(central_repo::skills_dir())?;
    let clone_path = temp_dir.path().to_path_buf();

    // Clone using git CLI
    let branch_name = branch.unwrap_or("main");
    let git_clone_result = collect_blocking(
        &crate::common::executor::factory::ExecTarget::Local,
        "git",
        &[
            "clone",
            "--depth",
            "1",
            "-b",
            branch_name,
            clone_url,
            clone_path.to_str().unwrap_or("."),
        ],
    );

    let _repo = match git_clone_result {
        Ok(output) if output.exit_code == 0 => Repository::open(&clone_path)?,
        _ => {
            let _ = collect_blocking(
                &crate::common::executor::factory::ExecTarget::Local,
                "git",
                &[
                    "clone",
                    "--depth",
                    "1",
                    "-b",
                    "master",
                    clone_url,
                    clone_path.to_str().unwrap_or("."),
                ],
            )?;
            Repository::open(&clone_path)?
        }
    };

    // Determine effective path
    let skill_base = if let Some(p) = subpath {
        clone_path.join(p)
    } else {
        clone_path.clone()
    };

    // Install from the directory
    let result = install_from_local(&skill_base, name)?;

    // Cleanup temp directory
    std::fs::remove_dir_all(&clone_path).ok();

    Ok(result)
}

/// Check if a skill has updates available from its source.
pub fn check_skill_update(skill: &SkillRecord) -> Result<UpdateStatus> {
    let source_type = &skill.source_type;
    let source_ref = skill
        .source_ref
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("No source reference"))?;

    // Git clones and marketplace (skillssh → GitHub) support update checks
    if source_type != "git" && source_type != "skillssh" {
        return Ok(UpdateStatus::Unsupported);
    }

    let branch = skill.source_branch.as_deref();

    // Clone to temp and compare
    use git2::Repository;

    let temp_dir = tempfile::tempdir_in(central_repo::skills_dir())?;
    let clone_path = temp_dir.path().to_path_buf();

    let branch_name = branch.unwrap_or("main");
    let git_clone_result = collect_blocking(
        &crate::common::executor::factory::ExecTarget::Local,
        "git",
        &[
            "clone",
            "--depth",
            "1",
            "-b",
            branch_name,
            source_ref,
            clone_path.to_str().unwrap_or("."),
        ],
    );

    let repo = match git_clone_result {
        Ok(output) if output.exit_code == 0 => Repository::open(&clone_path)?,
        _ => {
            let _ = collect_blocking(
                &crate::common::executor::factory::ExecTarget::Local,
                "git",
                &[
                    "clone",
                    "--depth",
                    "1",
                    "-b",
                    "master",
                    source_ref,
                    clone_path.to_str().unwrap_or("."),
                ],
            )?;
            Repository::open(&clone_path)?
        }
    };

    // Get remote revision
    let head = repo.head()?.peel_to_commit()?;
    let remote_revision = head.id().to_string();

    let current_revision = skill.source_revision.as_deref();

    let status = match current_revision {
        Some(rev) if rev == remote_revision => UpdateStatus::UpToDate,
        Some(_) => UpdateStatus::UpdateAvailable { remote_revision },
        // Never recorded a revision — treat as updatable so the user can pin one
        None => UpdateStatus::UpdateAvailable { remote_revision },
    };

    Ok(status)
}

/// Apply update to a skill by re-installing from its source.
pub fn update_skill(skill: &SkillRecord) -> Result<SkillRecord> {
    // Re-install from source
    let source_ref = skill
        .source_ref
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("No source reference"))?;
    let branch = skill.source_branch.as_deref();
    let subpath = skill.source_subpath.as_deref();
    let current_name = &skill.name;

    let result = install_from_git(source_ref, branch, subpath, Some(current_name))?;

    // Get new revision
    use git2::Repository;

    let temp_dir = tempfile::tempdir_in(central_repo::skills_dir())?;
    let clone_path = temp_dir.path().to_path_buf();

    let branch_name = branch.unwrap_or("main");
    let git_clone_result = collect_blocking(
        &crate::common::executor::factory::ExecTarget::Local,
        "git",
        &[
            "clone",
            "--depth",
            "1",
            "-b",
            branch_name,
            source_ref,
            clone_path.to_str().unwrap_or("."),
        ],
    );

    let repo = match git_clone_result {
        Ok(output) if output.exit_code == 0 => Repository::open(&clone_path)?,
        _ => {
            let _ = collect_blocking(
                &crate::common::executor::factory::ExecTarget::Local,
                "git",
                &[
                    "clone",
                    "--depth",
                    "1",
                    "-b",
                    "master",
                    source_ref,
                    clone_path.to_str().unwrap_or("."),
                ],
            )?;
            Repository::open(&clone_path)?
        }
    };

    let head = repo.head()?.peel_to_commit()?;
    let new_revision = head.id().to_string();

    // Return updated record
    let now = chrono::Utc::now().timestamp_millis();
    Ok(SkillRecord {
        id: skill.id.clone(),
        name: result.name,
        description: result.description,
        source_type: skill.source_type.clone(),
        source_ref: skill.source_ref.clone(),
        source_ref_resolved: skill.source_ref_resolved.clone(),
        source_subpath: skill.source_subpath.clone(),
        source_branch: skill.source_branch.clone(),
        source_revision: Some(new_revision.clone()),
        remote_revision: Some(new_revision),
        central_path: result.central_path.to_string_lossy().to_string(),
        content_hash: Some(result.content_hash),
        enabled: skill.enabled,
        status: "ok".to_string(),
        update_status: "up_to_date".to_string(),
        last_checked_at: Some(now),
        last_check_error: None,
        created_at: skill.created_at,
        updated_at: now,
    })
}
