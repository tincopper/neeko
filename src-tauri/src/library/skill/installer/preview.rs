//! Git preview cache: clone to a temp directory, list skills, confirm/cancel.

use anyhow::Result;
use std::path::PathBuf;
use std::sync::LazyLock;

use crate::core::exec::collect_blocking;

use super::super::{central_repo, skill_metadata};
use super::local::{install_from_local, InstallResult};

/// Global cache for git installation previews.
pub static GIT_PREVIEWS: LazyLock<std::sync::Mutex<GitPreviewCache>> =
    LazyLock::new(|| std::sync::Mutex::new(GitPreviewCache::new()));

/// In-memory cache for git installation previews.
pub struct GitPreviewCache {
    previews: Vec<GitPreview>,
}

impl Default for GitPreviewCache {
    fn default() -> Self {
        Self::new()
    }
}

impl GitPreviewCache {
    /// Create an empty preview cache.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            previews: Vec::new(),
        }
    }

    /// Insert a preview and return its generated ID.
    pub fn insert(&mut self, preview: GitPreview) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let preview = GitPreview {
            id: id.clone(),
            ..preview
        };
        self.previews.push(preview);
        id
    }

    /// Get a preview by ID.
    #[must_use]
    pub fn get(&self, id: &str) -> Option<&GitPreview> {
        self.previews.iter().find(|p| p.id == id)
    }

    /// Remove and return a preview by ID.
    pub fn remove(&mut self, id: &str) -> Option<GitPreview> {
        self.previews
            .iter()
            .position(|p| p.id == id)
            .map(|i| self.previews.remove(i))
    }
}

/// A snapshot of a cloned git repository for skill preview.
#[derive(Debug, Clone)]
pub struct GitPreview {
    /// Preview identifier.
    pub id: String,
    /// Cloned git URL.
    pub clone_url: String,
    /// Branch used for cloning.
    pub branch: Option<String>,
    /// Temporary clone path on disk.
    pub clone_path: PathBuf,
    /// Skill directories found in the repository.
    pub available_skills: Vec<GitSkillInfo>,
    /// Creation timestamp.
    pub created_at: i64,
}

/// Information about a skill directory within a git repository.
#[derive(Debug, Clone, serde::Serialize)]
pub struct GitSkillInfo {
    /// Relative path within the repository.
    pub path: String,
    /// Inferred or explicit skill name.
    pub name: String,
    /// Optional description from SKILL.md.
    pub description: Option<String>,
}

/// Clone a git repository to a temp directory and list available skills.
pub fn preview_git_install(
    clone_url: &str,
    branch: Option<&str>,
    subpath: Option<&str>,
) -> Result<String> {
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

    let repo = match git_clone_result {
        Ok(output) if output.exit_code == 0 => Repository::open(&clone_path)?,
        _ => {
            // Try 'master' branch if 'main' fails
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

    // Scan for skill directories
    let mut available_skills = Vec::new();
    if skill_base.is_dir() {
        if skill_metadata::is_valid_skill_dir(&skill_base) {
            let meta = skill_metadata::parse_skill_md(&skill_base);
            available_skills.push(GitSkillInfo {
                path: skill_base.to_string_lossy().to_string(),
                name: meta.name.unwrap_or_else(|| {
                    skill_base
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default()
                }),
                description: meta.description,
            });
        } else {
            // Scan subdirectories
            if let Ok(entries) = std::fs::read_dir(&skill_base) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() && skill_metadata::is_valid_skill_dir(&path) {
                        let meta = skill_metadata::parse_skill_md(&path);
                        available_skills.push(GitSkillInfo {
                            path: path.to_string_lossy().to_string(),
                            name: meta.name.unwrap_or_else(|| {
                                path.file_name()
                                    .map(|n| n.to_string_lossy().to_string())
                                    .unwrap_or_default()
                            }),
                            description: meta.description,
                        });
                    }
                }
            }
        }
    }

    // Get the current commit hash
    let head = repo.head()?;
    let _commit = head.peel_to_commit()?;

    let now = chrono::Utc::now().timestamp_millis();

    // Store in global cache
    let mut cache = GIT_PREVIEWS
        .lock()
        .map_err(|e| anyhow::anyhow!("Git previews lock poisoned: {}", e))?;
    let preview_id = cache.insert(GitPreview {
        id: String::new(),
        clone_url: clone_url.to_string(),
        branch: branch.map(String::from),
        clone_path,
        available_skills,
        created_at: now,
    });

    Ok(preview_id)
}

/// Get preview info by ID.
pub fn get_preview(preview_id: &str) -> Option<GitPreview> {
    let cache = GIT_PREVIEWS.lock().ok()?;
    cache.get(preview_id).cloned()
}

/// Result of confirming a git skill install, including source metadata for updates.
pub struct ConfirmGitInstallResult {
    /// Files copied into the central repository.
    pub install: InstallResult,
    /// Original clone URL (for update checks).
    pub clone_url: String,
    /// Branch used for the clone, if any.
    pub branch: Option<String>,
    /// Relative subpath of the skill within the clone (best-effort).
    pub source_subpath: Option<String>,
    /// Commit hash of the preview clone HEAD (if available).
    pub source_revision: Option<String>,
}

/// Confirm git install — copy selected skill to central repo.
///
/// Does **not** remove the preview from cache so the UI can install multiple
/// skills from the same clone. Call [`cancel_git_preview`] when finished.
pub fn confirm_git_install(
    preview_id: &str,
    selected_path: &str,
    name: Option<&str>,
) -> Result<ConfirmGitInstallResult> {
    let preview = {
        let cache = GIT_PREVIEWS
            .lock()
            .map_err(|e| anyhow::anyhow!("Git previews lock poisoned: {}", e))?;
        cache
            .get(preview_id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Preview not found"))?
    };

    let source_path = PathBuf::from(selected_path);
    if !source_path.exists() {
        anyhow::bail!("Selected skill path not found: {}", selected_path);
    }

    let source_subpath = source_path
        .strip_prefix(&preview.clone_path)
        .ok()
        .map(|p| p.to_string_lossy().to_string());

    let source_revision = {
        use git2::Repository;
        (|| -> Option<String> {
            let repo = Repository::open(&preview.clone_path).ok()?;
            let commit = repo.head().ok()?.peel_to_commit().ok()?;
            Some(commit.id().to_string())
        })()
    };

    let install = install_from_local(&source_path, name)?;

    Ok(ConfirmGitInstallResult {
        install,
        clone_url: preview.clone_url,
        branch: preview.branch,
        source_subpath,
        source_revision,
    })
}

/// Cancel git preview - cleanup temp clone.
pub fn cancel_git_preview(preview_id: &str) -> Result<()> {
    let preview = {
        let mut cache = GIT_PREVIEWS
            .lock()
            .map_err(|e| anyhow::anyhow!("Git previews lock poisoned: {}", e))?;
        cache
            .remove(preview_id)
            .ok_or_else(|| anyhow::anyhow!("Preview not found"))?
    };

    // Clean up clone directory
    if preview.clone_path.exists() {
        std::fs::remove_dir_all(&preview.clone_path).ok();
    }

    Ok(())
}
