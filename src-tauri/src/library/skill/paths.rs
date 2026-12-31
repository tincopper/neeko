//! 技能部署的**路径推导**：从 agent 配置 / `deploy.skills` 模板 / `$HOME` 推出目标目录。
//!
//! 这一层是纯推导（输入字符串 → 输出路径）：不碰 store、不发命令、不落盘。它与编排层
//! （`service.rs`）分开的原因不是「函数短」，而是**数据所有权** —— 这里只拥有「路径怎么拼」，
//! 不拥有「什么时候拼、拼完做什么」。
//!
//! 分开带来的实际收益是测试成本：路径推导喂字符串即可断言，编排要 fixture store 与文件系统。

use std::path::PathBuf;

use crate::agent::builtin::builtin_configs;
use crate::agent::path_resolver::PathResolver;

/// A resolved skill deploy target: agent key + absolute skills directory.
#[derive(Debug, Clone)]
pub(super) struct SkillTargetDir {
    /// Agent / tool key (e.g. "claude-code", "opencode").
    pub(super) key: String,
    /// Absolute path to the skills directory.
    pub(super) dir: PathBuf,
}

/// Resolve skill directories from agent configs (`skill_path`).
///
/// Only enabled agents with a non-empty skill path are included.
pub(super) fn skill_targets_from_agents(
    agents: &[(String, bool, Option<String>)],
) -> Vec<SkillTargetDir> {
    let mut out = Vec::new();
    for (id, enabled, skill_path) in agents {
        if !enabled {
            continue;
        }
        let Some(path) = skill_path.as_ref() else {
            continue;
        };
        if path.trim().is_empty() {
            continue;
        }
        let resolver = PathResolver::new(None).with_agent_id(id);
        out.push(SkillTargetDir {
            key: id.clone(),
            dir: resolver.resolve_str(path),
        });
    }
    out
}

/// Normalize user input to a cloneable git URL (`owner/repo` → GitHub HTTPS).
pub(super) fn normalize_git_clone_url(input: &str) -> String {
    let t = input.trim();
    if t.starts_with("http://")
        || t.starts_with("https://")
        || t.starts_with("git@")
        || t.starts_with("ssh://")
    {
        return t.to_string();
    }
    // GitHub shorthand: owner/repo or owner/repo.git
    let bare = t.trim_end_matches(".git");
    if bare.chars().filter(|c| *c == '/').count() == 1 && !bare.contains(' ') && !bare.contains(':')
    {
        return format!("https://github.com/{}.git", bare);
    }
    t.to_string()
}

pub(super) fn project_tool_key(project_path: &str, agent_id: &str) -> String {
    format!("project:{}:{}", project_path, agent_id)
}

pub(super) fn agent_id_from_project_tool(tool: &str, project_path: &str) -> Option<String> {
    let prefix = format!("project:{}:", project_path);
    tool.strip_prefix(&prefix).map(|s| s.to_string())
}

/// Derive a project-relative skills segment from a home-level `skill_path`
/// (e.g. `~/.gork/skills` → `.gork/skills`).
pub(super) fn relative_skills_from_agent_path(skill_path: &str) -> Option<String> {
    let trimmed = skill_path.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Fast path: already looks like ~/...
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
        .or_else(|| trimmed.strip_prefix("\u{FF5E}/"))
        .or_else(|| trimmed.strip_prefix("\u{301C}/"))
    {
        let rest = rest.trim_start_matches('/').trim_start_matches('\\');
        if rest.is_empty() {
            return None;
        }
        return Some(rest.to_string());
    }

    let resolver = PathResolver::new(None);
    let expanded = resolver.resolve_str(trimmed);
    let home = dirs::home_dir()?;
    if let Ok(rel) = expanded.strip_prefix(&home) {
        let s = rel.to_string_lossy();
        let s = s.trim_start_matches('/').trim_start_matches('\\');
        if s.is_empty() {
            return None;
        }
        return Some(s.to_string());
    }
    None
}

/// 从 `deploy.skills` 模板剥 `{{projectPath}}/` 前缀（如 `{{projectPath}}/.claude/skills`
/// → `.claude/skills`）。
pub(super) fn relative_skills_from_deploy(template: &str) -> Option<String> {
    template
        .strip_prefix("{{projectPath}}/")
        .or_else(|| template.strip_prefix("{{projectPath}}\\"))
        .map(str::to_string)
}

/// Resolve the project-relative skills directory for an agent.
///
/// 1. Built-in config `deploy.skills` 项目级模板（e.g. `.claude/skills`）
/// 2. Else derive from the agent's configured `skill_path` under `$HOME`
/// 3. Else for custom agents: `.agents/{sanitized_id}/skills`
pub(super) fn project_agent_skills_dir(
    project_path: &std::path::Path,
    agent_id: &str,
    agent_skill_path: Option<&str>,
) -> Option<PathBuf> {
    let key = agent_id.strip_prefix("custom:").unwrap_or(agent_id);
    if let Some(config) = builtin_configs()
        .into_iter()
        .find(|c| c.id == agent_id || c.id == key)
    {
        if let Some(rel) = relative_skills_from_deploy(&config.deploy.skills) {
            return Some(project_path.join(rel));
        }
    }

    if let Some(sp) = agent_skill_path {
        if let Some(rel) = relative_skills_from_agent_path(sp) {
            return Some(project_path.join(rel));
        }
    }

    // Custom agents without a mappable path still get a project-local dir
    if agent_id.starts_with("custom:") || agent_skill_path.is_some() {
        let safe = key
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect::<String>();
        if !safe.is_empty() {
            return Some(project_path.join(".agents").join(safe).join("skills"));
        }
    }

    None
}
