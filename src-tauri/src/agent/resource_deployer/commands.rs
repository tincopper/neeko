//! Slash command 部署：markdown 文件的写入、列举与移除。

use std::path::Path;

use super::core::ResourceDeployer;
use super::paths::command_dir;
use super::types::ResourceDeployResult;
use crate::library::skill::types::PromptRecord;
use crate::AppError;

impl ResourceDeployer {
    // ── Command Deployment ──────────────────────────────────────────────────

    /// Deploy a command (kind='command' prompt) to an agent's commands directory.
    ///
    /// Writes a markdown file named `{slash}.md` containing the command content
    /// with optional YAML frontmatter for description.
    pub fn deploy_command(
        &self,
        command: &PromptRecord,
        agent_id: &str,
        project_path: Option<&Path>,
    ) -> Result<ResourceDeployResult, AppError> {
        let config = self.agent_config(agent_id)?;

        if !config.deploy.supports_commands() {
            return Err(AppError::InvalidInput(format!(
                "Agent '{agent_id}' does not support commands"
            )));
        }

        let commands_dir = command_dir(&config, project_path)?;

        // Ensure commands directory exists
        std::fs::create_dir_all(&commands_dir).map_err(|e| {
            AppError::Io(format!(
                "Failed to create commands dir {:?}: {}",
                commands_dir, e
            ))
        })?;

        let file_name = command.slash.as_deref().unwrap_or(&command.name).trim();
        if file_name.is_empty() {
            return Err(AppError::InvalidInput(
                "Command must have a slash name or display name".to_string(),
            ));
        }

        let file_path = commands_dir.join(format!("{file_name}.md"));
        let content = Self::build_command_markdown(command);

        // Remove existing file if present
        if file_path.exists() {
            std::fs::remove_file(&file_path).map_err(AppError::from)?;
        }

        std::fs::write(&file_path, content).map_err(AppError::from)?;

        Ok(ResourceDeployResult {
            success: true,
            target_path: file_path.to_string_lossy().to_string(),
            agent_id: agent_id.to_string(),
            resource_name: command.name.clone(),
            error: None,
        })
    }

    /// List deployed command files in an agent's commands directory.
    pub fn list_deployed_commands(
        &self,
        agent_id: &str,
        project_path: Option<&Path>,
    ) -> Result<Vec<String>, AppError> {
        let config = self.agent_config(agent_id)?;
        let commands_dir = command_dir(&config, project_path)?;

        if !commands_dir.exists() {
            return Ok(Vec::new());
        }

        let mut names = Vec::new();
        for entry in std::fs::read_dir(&commands_dir).map_err(AppError::from)? {
            let entry = entry.map_err(AppError::from)?;
            let path = entry.path();
            if path.is_dir() {
                // Skill-style command directory (contains a markdown file)
                if let Some(name) = path.file_name() {
                    names.push(name.to_string_lossy().to_string());
                }
            } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
                if let Some(stem) = path.file_stem() {
                    names.push(stem.to_string_lossy().to_string());
                }
            }
        }
        names.sort();
        Ok(names)
    }

    /// Remove a deployed command from an agent's commands directory.
    pub fn remove_command(
        &self,
        command_name: &str,
        agent_id: &str,
        project_path: Option<&Path>,
    ) -> Result<(), AppError> {
        let config = self.agent_config(agent_id)?;
        let commands_dir = command_dir(&config, project_path)?;

        // Try file form first: {name}.md
        let file_path = commands_dir.join(format!("{command_name}.md"));
        if file_path.exists() {
            std::fs::remove_file(&file_path).map_err(AppError::from)?;
            return Ok(());
        }

        // Try directory form: {name}/
        let dir_path = commands_dir.join(command_name);
        if dir_path.exists() && dir_path.is_dir() {
            std::fs::remove_dir_all(&dir_path).map_err(AppError::from)?;
        }

        Ok(())
    }
}

impl ResourceDeployer {
    /// Build the markdown content for a command file.
    fn build_command_markdown(command: &PromptRecord) -> String {
        let mut out = String::new();

        // YAML frontmatter
        out.push_str("---\n");
        if let Some(desc) = &command.description {
            out.push_str(&format!("description: {}\n", Self::escape_yaml(desc)));
        }
        out.push_str("---\n\n");

        out.push_str(&command.content);
        if !command.content.ends_with('\n') {
            out.push('\n');
        }
        out
    }

    /// Escape a string for YAML scalar (quote if it contains special chars).
    fn escape_yaml(s: &str) -> String {
        if s.contains(':')
            || s.contains('#')
            || s.contains('"')
            || s.contains('\'')
            || s.starts_with(' ')
            || s.ends_with(' ')
        {
            format!("\"{}\"", s.replace('"', "\\\""))
        } else {
            s.to_string()
        }
    }
}
