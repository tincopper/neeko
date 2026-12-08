//! `ProjectManager`：项目列表、生命周期与持久化回调的管理器。
//!
//! 抽自 `mod.rs`（Slim mod.rs 红线：业务实现不留在模块入口文件），
//! 经 `mod.rs` 的 `pub use manager::*` 在 `crate::project` 下 re-export，
//! 对外路径 `crate::project::ProjectManager` 保持不变，引用方零改动。

use crate::common::connection::types::AuthMethod;
use crate::common::terminal::types::{TerminalSession, TerminalStatus};
use crate::git;
use crate::project::types::{Project, ProjectEnvironment, ViewMode};
use crate::session::types::ProjectSession;
use anyhow::Result;
use std::path::PathBuf;
use uuid::Uuid;

/// Manages the project list, lifecycle, and persistence callbacks.
#[allow(clippy::type_complexity)]
pub struct ProjectManager {
    projects: Vec<Project>,
    persist: Box<dyn Fn(&[Project]) + Send>,
}

impl ProjectManager {
    /// Creates a new ProjectManager with a persistence callback.
    pub fn new(persist: impl Fn(&[Project]) + Send + 'static) -> Self {
        Self {
            projects: Vec::new(),
            persist: Box::new(persist),
        }
    }

    fn notify_persist(&self) {
        (self.persist)(&self.projects);
    }

    /// Adds a local project, detecting Git info automatically.
    pub fn add_project(
        &mut self,
        path: PathBuf,
        agent_id: Option<String>,
        ide: Option<String>,
        avatar_color: Option<String>,
    ) -> Result<Project> {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();

        self.add_project_with_env(
            name,
            path,
            ProjectEnvironment::Local,
            agent_id,
            ide,
            avatar_color,
        )
    }

    /// 按环境添加项目 —— **唯一**的项目字段装配点。
    ///
    /// `Local` 保留原有契约（路径必须存在 + 本地 git 探测）；其他环境两件事都跳过：
    /// 远端路径在本机必然不存在，其 git 数据由激活后的 watcher/命令填充（与
    /// [`Self::add_project_from_session`] 的既有语义对齐）。
    ///
    /// 存在性只由 `environment` 决定，不由本机文件系统决定 —— 这是「连接条目」不再是
    /// 第二份真相的前提。
    pub fn add_project_with_env(
        &mut self,
        name: String,
        path: PathBuf,
        environment: ProjectEnvironment,
        agent_id: Option<String>,
        ide: Option<String>,
        avatar_color: Option<String>,
    ) -> Result<Project> {
        self.add_project_with_env_credentials(
            name,
            path,
            environment,
            agent_id,
            ide,
            avatar_color,
            false,
        )
    }

    /// 同 [`Self::add_project_with_env`]，额外声明「是否记住凭据」（D1 默认不记住）。
    ///
    /// 拆成两层的理由：`remember_credentials` 只对 `Remote` 有意义，绝大多数调用点
    /// （本地添加、会话恢复之外的路径）不该被迫传一个恒为 `false` 的参数。
    #[allow(clippy::too_many_arguments)]
    pub fn add_project_with_env_credentials(
        &mut self,
        name: String,
        path: PathBuf,
        environment: ProjectEnvironment,
        agent_id: Option<String>,
        ide: Option<String>,
        avatar_color: Option<String>,
        remember_credentials: bool,
    ) -> Result<Project> {
        let is_local = matches!(environment, ProjectEnvironment::Local);
        if is_local && !path.exists() {
            anyhow::bail!("Project path does not exist");
        }

        let git_info = if is_local && git::is_git_repo(&path) {
            git::get_git_info(&path).ok()
        } else {
            None
        };

        let terminal_session = TerminalSession {
            id: Uuid::new_v4().to_string(),
            pid: None,
            status: TerminalStatus::Idle,
            history: Vec::new(),
            agent: None,
        };

        let project = Project {
            id: Uuid::new_v4().to_string(),
            name,
            path,
            environment,
            git_info,
            terminal: terminal_session,
            selected_agents: agent_id.map(|id| vec![id]).unwrap_or_default(),
            selected_ide: ide,
            active_view: ViewMode::Terminal,
            collapsed: true,
            avatar_color,
            primary_language: None,
            remember_credentials,
        };

        self.projects.push(project.clone());
        self.notify_persist();
        Ok(project)
    }

    /// Restores a project from a saved session entry.
    pub fn add_project_from_session(&mut self, session: &ProjectSession) -> Result<Project> {
        let name = session
            .path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| session.name.clone());

        // 只有 Local 项目需要检查路径是否存在
        if matches!(session.environment, ProjectEnvironment::Local) && !session.path.exists() {
            anyhow::bail!("Project path does not exist: {}", session.path.display());
        }

        let terminal_session = TerminalSession {
            id: Uuid::new_v4().to_string(),
            pid: None,
            status: TerminalStatus::Idle,
            history: session.terminal_history.clone(),
            agent: None,
        };
        // 恢复时重建 git_info：持久化类型 ProjectSession 不含 git_info（易变状态不入盘），
        // 若留空则前端 bootstrap 会把 null 误判为「非 git 项目」，跳过 changed_files 与
        // ignored_files 拉取 —— 文件树 git 状态色与忽略灰化将失效（直到首个 git 事件到来）。
        // 语义与 add_project 对齐：Local 项目 git_info 非 null ⟺ 是 git 仓库；
        // WSL/Remote 不做本地路径检测（其 git 数据由激活后的 watcher/命令填充）。
        let git_info = if matches!(session.environment, ProjectEnvironment::Local)
            && git::is_git_repo(&session.path)
        {
            git::get_git_info(&session.path).ok()
        } else {
            None
        };
        let project = Project {
            id: session.id.clone(),
            name,
            path: session.path.clone(),
            environment: session.environment.clone(),
            git_info,
            terminal: terminal_session,
            selected_agents: session.selected_agents.clone(),
            selected_ide: session.selected_ide.clone(),
            active_view: ViewMode::Terminal,
            collapsed: session.collapsed,
            avatar_color: session.avatar_color.clone(),
            primary_language: session.primary_language.clone(),
            remember_credentials: session.remember_credentials,
        };
        self.projects.push(project.clone());
        Ok(project)
    }

    /// Sets the selected IDE for a project.
    pub fn set_selected_ide(&mut self, project_id: &str, ide: Option<String>) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.selected_ide = ide;
        }
        self.notify_persist();
    }

    /// Sets the primary LSP language override for a project.
    pub fn set_primary_language(&mut self, project_id: &str, language: Option<String>) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.primary_language = language.and_then(|s| {
                let t = s.trim().to_string();
                if t.is_empty() {
                    None
                } else {
                    Some(t)
                }
            });
        }
        self.notify_persist();
    }

    /// Renames a project.
    pub fn rename_project(&mut self, project_id: &str, new_name: &str) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.name = new_name.to_string();
        }
        self.notify_persist();
    }

    /// Changes the filesystem path of a project.
    pub fn change_path(&mut self, project_id: &str, new_path: &str) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.path = PathBuf::from(new_path);
            project.git_info = None;
        }
        self.notify_persist();
    }

    /// Removes a project by ID.
    pub fn remove_project(&mut self, project_id: &str) {
        self.projects.retain(|p| p.id != project_id);
        self.notify_persist();
    }

    /// Returns a reference to a project by ID.
    #[must_use]
    pub fn get_project(&self, project_id: &str) -> Option<&Project> {
        self.projects.iter().find(|p| p.id == project_id)
    }

    /// Returns a copy of all projects.
    #[must_use]
    pub fn list_projects(&self) -> Vec<Project> {
        self.projects.clone()
    }

    /// Refreshes Git repository information for a project.
    pub fn refresh_git_info(&mut self, project_id: &str) -> Result<()> {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            if git::is_git_repo(&project.path) {
                project.git_info = git::get_git_info(&project.path).ok();
            }
        }
        Ok(())
    }

    /// Sets the selected AI agents for a project.
    pub fn set_selected_agents(&mut self, project_id: &str, agent_ids: Vec<String>) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.selected_agents = agent_ids;
        }
        self.notify_persist();
    }

    /// Switches the project to terminal view mode.
    pub fn set_view_terminal(&mut self, project_id: &str) {
        self.set_active_view(project_id, ViewMode::Terminal);
    }

    /// Switches the project to diff view mode for a specific file.
    pub fn set_view_diff(&mut self, project_id: &str, file_path: PathBuf) {
        self.set_active_view(project_id, ViewMode::Diff { file_path });
    }

    /// Sets the collapsed state of a project in the sidebar.
    pub fn set_collapsed(&mut self, project_id: &str, collapsed: bool) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.collapsed = collapsed;
        }
        self.notify_persist();
    }

    /// Sets the avatar color for a project.
    pub fn set_avatar_color(&mut self, project_id: &str, color: Option<String>) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.avatar_color = color;
        }
        self.notify_persist();
    }

    /// 写回远程项目的凭据（凭据的唯一表示是 `environment.auth`）。
    ///
    /// 只对 `Remote` 环境生效：对 `Local` / `WSL` 调用是**编程错误**（它们的建连信息里
    /// 没有凭据位），因此 `bail!` 而不是静默忽略 —— 静默会让「凭据写丢了」在运行期
    /// 表现为「每次都要重输」，而没有任何地方报错。
    ///
    /// `remember` 只影响落盘降级（见 [`Project::remember_credentials`]），不影响本次
    /// 运行期的可用性。
    pub fn set_remote_project_auth(
        &mut self,
        project_id: &str,
        auth: AuthMethod,
        remember: bool,
    ) -> Result<Project> {
        let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) else {
            anyhow::bail!("Project not found: {project_id}");
        };

        match &mut project.environment {
            ProjectEnvironment::Remote { auth: slot, .. } => *slot = auth,
            _ => anyhow::bail!(
                "Credentials only apply to remote projects: {project_id} is not remote"
            ),
        }

        project.remember_credentials = remember;
        let updated = project.clone();
        self.notify_persist();
        log::info!(
            "[project] credentials updated for {} (remember={remember})",
            updated.id
        );
        Ok(updated)
    }

    /// Reorders projects to match the given ID sequence.
    pub fn reorder_projects(&mut self, ordered_ids: &[String]) {
        let mut ordered: Vec<Project> = Vec::with_capacity(self.projects.len());
        for id in ordered_ids {
            if let Some(pos) = self.projects.iter().position(|p| p.id == *id) {
                ordered.push(self.projects.remove(pos));
            }
        }
        ordered.append(&mut self.projects);
        self.projects = ordered;
        self.notify_persist();
    }

    fn set_active_view(&mut self, project_id: &str, view: ViewMode) {
        if let Some(project) = self.projects.iter_mut().find(|p| p.id == project_id) {
            project.active_view = view;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::connection::types::AuthMethod;

    fn manager() -> ProjectManager {
        ProjectManager::new(|_| {})
    }

    fn remote_env() -> ProjectEnvironment {
        ProjectEnvironment::Remote {
            host: "build.example.com".to_string(),
            port: 2222,
            username: "dev".to_string(),
            auth: AuthMethod::Password("secret".to_string()),
        }
    }

    /// 远端路径在本机必然不存在 —— 存在性由环境决定，不由本机文件系统决定。
    ///
    /// 事故形态：`add_project` 只构造 `Local` 且强制 `path.exists()` ⇒ SSH / WSL 项目在
    /// 运行期**无法诞生**，侧栏只能靠第二份 `remote_entries` 内存状态伪造。
    #[test]
    fn a_remote_project_is_created_without_a_local_path() {
        let dir = tempfile::tempdir().expect("tempdir");
        let remote_path = dir.path().join("srv").join("app");
        assert!(
            !remote_path.exists(),
            "夹具必须真的不存在，否则测不到「跳过本地路径校验」"
        );

        let mut manager = manager();
        let project = manager
            .add_project_with_env(
                "app".to_string(),
                remote_path.clone(),
                remote_env(),
                None,
                None,
                None,
            )
            .expect("非 Local 环境不得要求本地路径存在");

        assert_eq!(project.path, remote_path);
        assert_eq!(project.name, "app");
        assert!(
            matches!(project.environment, ProjectEnvironment::Remote { .. }),
            "环境必须原样落库：{:?}",
            project.environment
        );
        assert!(
            project.git_info.is_none(),
            "远端项目不做本地 git 探测（git 数据由激活后的 watcher/命令填充）"
        );
        assert_eq!(manager.list_projects().len(), 1);
    }

    /// 凭据写回只对 `Remote` 生效：唯一载体是 `environment.auth`，没有第二份 map。
    #[test]
    fn setting_remote_auth_updates_the_environment_in_place() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut manager = manager();
        let project = manager
            .add_project_with_env(
                "app".to_string(),
                dir.path().join("srv").join("app"),
                remote_env(),
                None,
                None,
                None,
            )
            .expect("create remote project");

        let updated = manager
            .set_remote_project_auth(
                &project.id,
                AuthMethod::KeyFile("/home/dev/.ssh/id_ed25519".to_string()),
                true,
            )
            .expect("set auth");

        assert!(updated.remember_credentials, "remember 必须落进项目");
        match &updated.environment {
            ProjectEnvironment::Remote { auth, host, .. } => {
                assert_eq!(
                    auth,
                    &AuthMethod::KeyFile("/home/dev/.ssh/id_ed25519".into())
                );
                assert_eq!(host, "build.example.com", "连接身份不得被凭据写回改动");
            }
            other => panic!("环境被改成了 {other:?}"),
        }
        assert_eq!(
            manager.get_project(&project.id).expect("project").id,
            project.id
        );
    }

    /// 对非 `Remote` 项目写凭据是编程错误：`bail!` 而不是静默忽略 ——
    /// 静默会让「凭据写丢了」在运行期表现为「每次都要重输」而无处报错。
    #[test]
    fn setting_auth_on_a_local_project_is_refused() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut manager = manager();
        let project = manager
            .add_project(dir.path().to_path_buf(), None, None, None)
            .expect("create local project");

        let err = manager
            .set_remote_project_auth(&project.id, AuthMethod::Password("x".into()), true)
            .expect_err("Local 项目没有凭据位");
        assert!(
            err.to_string().contains("only apply to remote"),
            "错误必须点明原因：{err}"
        );
    }

    /// 未知项目 id ⇒ 明确 `NotFound` 语义的错误（不是静默成功）。
    #[test]
    fn setting_auth_for_an_unknown_project_is_refused() {
        let mut manager = manager();
        let err = manager
            .set_remote_project_auth("nope", AuthMethod::Password("x".into()), true)
            .expect_err("未知项目");
        assert!(err.to_string().contains("Project not found"), "{err}");
    }

    /// 回归：Local 仍然要求路径存在，且失败不留半截项目。
    #[test]
    fn a_local_project_still_requires_an_existing_path() {
        let dir = tempfile::tempdir().expect("tempdir");
        let missing = dir.path().join("missing");

        let mut manager = manager();
        let err = manager
            .add_project_with_env(
                "missing".to_string(),
                missing,
                ProjectEnvironment::Local,
                None,
                None,
                None,
            )
            .expect_err("Local 项目必须拒绝不存在的路径");

        assert!(err.to_string().contains("does not exist"), "{err}");
        assert!(manager.list_projects().is_empty(), "失败不得留下半截项目");
    }
}
