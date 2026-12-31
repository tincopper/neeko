//! Skill installation from local paths, git repositories, and archives.

mod git;
mod local;
mod preview;

pub use git::{check_skill_update, install_from_git, update_skill};
pub use local::{install_from_local, InstallResult};
pub use preview::{
    cancel_git_preview, confirm_git_install, get_preview, preview_git_install,
    ConfirmGitInstallResult, GitPreview, GitPreviewCache, GitSkillInfo, GIT_PREVIEWS,
};

#[cfg(test)]
mod tests;
