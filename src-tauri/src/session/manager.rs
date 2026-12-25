//! Persistent storage for sessions, configs, and VCS settings.

use crate::common::agent::types::AgentConfig;
use crate::project::types::Project;
use crate::session::types::{ProjectSession, SessionStore};
use anyhow::Result;
use chrono::Local;
use std::fs;
use std::path::{Path, PathBuf};

/// Manages persistent storage for sessions, configs, and VCS settings.
#[derive(Clone)]
pub struct StorageManager {
    config_dir: PathBuf,
}

impl StorageManager {
    /// Creates a StorageManager with the default `~/.neeko` config directory.
    pub fn new() -> Result<Self> {
        let home_dir =
            dirs::home_dir().ok_or_else(|| anyhow::anyhow!("Failed to get home directory"))?;
        let config_dir = home_dir.join(".neeko");

        // 确保配置目录存在
        if !config_dir.exists() {
            fs::create_dir_all(&config_dir)?;
        }

        Ok(Self { config_dir })
    }

    /// Creates a StorageManager with a custom config directory.
    pub fn with_dir(config_dir: PathBuf) -> Result<Self> {
        if !config_dir.exists() {
            fs::create_dir_all(&config_dir)?;
        }
        Ok(Self { config_dir })
    }

    /// Returns the path to the config directory.
    #[allow(clippy::must_use_candidate)]
    pub fn get_config_dir(&self) -> &Path {
        &self.config_dir
    }

    /// Persists VCS settings for a project.
    pub fn save_vcs_settings(&self, project_id: &str, settings: &serde_json::Value) -> Result<()> {
        let file = self.config_dir.join(format!("vcs_{}.json", project_id));
        let json = serde_json::to_string_pretty(settings)?;
        fs::write(&file, json)?;
        Ok(())
    }

    /// Loads previously saved VCS settings for a project.
    pub fn load_vcs_settings(&self, project_id: &str) -> Result<serde_json::Value> {
        let file = self.config_dir.join(format!("vcs_{}.json", project_id));
        if file.exists() {
            let content = fs::read_to_string(&file)?;
            Ok(serde_json::from_str(&content)?)
        } else {
            Ok(serde_json::Value::Object(serde_json::Map::new()))
        }
    }

    /// Persists the full session store to disk.
    pub fn save_session(&self, session: &SessionStore) -> Result<()> {
        let session_file = self.config_dir.join("sessions.json");
        let mut session = session.clone();
        session.last_updated = Local::now().to_rfc3339();

        let json = serde_json::to_string_pretty(&session)?;
        fs::write(session_file, json)?;
        Ok(())
    }

    /// Loads the session store from disk, migrating old formats.
    pub fn load_session(&self) -> Result<SessionStore> {
        let session_file = self.config_dir.join("sessions.json");

        let mut session = if session_file.exists() {
            let json = fs::read_to_string(&session_file)?;
            serde_json::from_str::<SessionStore>(&json)?
        } else {
            SessionStore::new()
        };

        // 扁平化旧格式：wsl_entries / remote_entries → 统一的 projects 列表
        let had_old_format = !session.wsl_entries.is_empty() || !session.remote_entries.is_empty();
        session.flatten_old_format();

        // 迁移后立即保存统一格式
        if had_old_format {
            if let Err(e) = self.save_session(&session) {
                log::error!("Failed to save migrated session: {}", e);
            }
        }

        Ok(session)
    }

    /// Builds a SessionStore from the current project list.
    ///
    /// **凭据降级**：`environment.auth` 是运行期唯一凭据载体，但**不能**无条件落盘 ——
    /// 只有 `remember_credentials` 为真时才写真实凭据，否则写 [`AuthMethod::Unset`]。
    /// 这条判据必须在这里（唯一的落盘投影点），不能在 `save_session` 之后补写：
    /// 否则「前端忘了清」就成了一次明文落盘事故。
    ///
    /// **这是「从零构造」的投影**：`active_project_id` / `worktree_state` /
    /// `sidebar_width` 都回到空值。落盘时请用 [`Self::save_projects_preserving`] 或
    /// [`Self::save_session_from_client`] —— 它们先读现有会话再合并，不会把别人写的
    /// 字段一起清掉。
    #[must_use]
    pub fn create_session_from_projects(
        &self,
        projects: &[Project],
        sidebar_width: Option<u32>,
    ) -> SessionStore {
        SessionStore {
            projects: project_sessions_of(projects),
            active_project_id: None,
            last_updated: Local::now().to_rfc3339(),
            wsl_entries: Vec::new(),
            remote_entries: Vec::new(),
            sidebar_width,
            worktree_state: std::collections::HashMap::new(),
        }
    }

    /// 只替换会话里的项目列表，**其余字段原样保留**。
    ///
    /// 项目变更（重命名 / 排序 / 折叠 / 换 agent / 凭据）走这里。整份重建会把
    /// `active_project_id` / `worktree_state` / `sidebar_width` 一起清掉 —— 那些字段的
    /// 写者在别处（切换项目 / 选择 worktree / 拖侧栏），不该被一次无关变更顺带抹掉。
    pub fn save_projects_preserving(&self, projects: &[Project]) -> Result<()> {
        // 激活项目以**磁盘上的值**为准：`set_active_project` 自己会立刻落盘，
        // 所以这里读到的就是当前激活项；读不到（首次启动 / 文件损坏）时保持 None。
        let active_project_id = self
            .load_session()
            .ok()
            .and_then(|session| session.active_project_id);
        self.save_session_from_client(projects, active_project_id, None, None)
    }

    /// 前端整批保存的**合并写入**。
    ///
    /// - `projects`：全量替换（项目列表的权威在后端 `ProjectManager`）；
    /// - `active_project_id`：总是写入（后端内存槽是它的唯一权威）；
    /// - `sidebar_width` / `worktree_state`：`None` 表示「本次没改」，**保留磁盘上的值**
    ///   而不是清空。前端只传自己手上有的那半个字段，另一种情况不该被顺带重置。
    pub fn save_session_from_client(
        &self,
        projects: &[Project],
        active_project_id: Option<String>,
        sidebar_width: Option<u32>,
        worktree_state: Option<std::collections::HashMap<String, String>>,
    ) -> Result<()> {
        let mut session = self.load_session().unwrap_or_else(|e| {
            log::warn!("[session] existing session unreadable; starting from empty: {e}");
            SessionStore::new()
        });
        session.projects = project_sessions_of(projects);
        session.active_project_id = active_project_id;
        if sidebar_width.is_some() {
            session.sidebar_width = sidebar_width;
        }
        if worktree_state.is_some() {
            session.worktree_state = worktree_state.unwrap_or_default();
        }
        self.save_session(&session)
    }

    /// Persists user configuration to disk.
    pub fn save_config(&self, config: &serde_json::Value) -> Result<()> {
        let config_file = self.config_dir.join("config.json");
        let json = serde_json::to_string_pretty(config)?;
        fs::write(config_file, json)?;
        Ok(())
    }

    /// Loads previously saved user configuration.
    pub fn load_config(&self) -> Result<serde_json::Value> {
        let config_file = self.config_dir.join("config.json");

        if !config_file.exists() {
            return Ok(serde_json::json!({}));
        }

        let json = fs::read_to_string(config_file)?;
        let config: serde_json::Value = serde_json::from_str(&json)?;
        Ok(config)
    }

    /// 用户级文件监听排除（config.json `watcherExclude`，`string[]`）。
    ///
    /// 与 `load_config` 同源读取（配置路径的唯一事实源在 `StorageManager`），缺省/损坏
    /// 一律回空 —— 行为等价于「只遵循 .gitignore + 硬噪声」。watcher 域不再自行拼
    /// `~/.neeko/config.json` 路径，用户排除由组合根注入。
    #[must_use]
    pub fn watcher_excludes(&self) -> Vec<String> {
        self.load_config()
            .ok()
            .map(|c| watcher_excludes_from_config(&c))
            .unwrap_or_default()
    }

    /// Load user-defined custom agents（config.json `customAgents` 数组，缺省为空）。
    #[must_use]
    pub fn load_custom_agents(&self) -> Vec<serde_json::Value> {
        self.load_config()
            .ok()
            .and_then(|c| c.get("customAgents").cloned())
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
    }

    /// Persist user-defined custom agents（upsert 整个 `customAgents` 数组）。
    pub fn save_custom_agents(&self, agents: &[serde_json::Value]) -> Result<()> {
        let mut config = self.load_config()?;
        if let Some(obj) = config.as_object_mut() {
            obj.insert("customAgents".into(), serde_json::json!(agents));
        }
        self.save_config(&config)
    }

    /// Load built-in agent overrides（config.json `agentOverrides` 对象，缺省为空）。
    #[must_use]
    pub fn load_agent_overrides(&self) -> serde_json::Map<String, serde_json::Value> {
        self.load_config()
            .ok()
            .and_then(|c| c.get("agentOverrides").cloned())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default()
    }

    /// 用户通知设置（config.json `notification` 对象，缺省/损坏一律回默认值 ——
    /// 与 [`watcher_excludes`] 同源的「损坏回默认」哲学；serde 反序列化即字段校验，
    /// 未知字段忽略、缺失字段取默认；数值越界经 `normalized()` 回默认）。
    #[must_use]
    pub fn notification_settings(&self) -> crate::notification::types::NotificationSettings {
        self.load_config()
            .ok()
            .and_then(|c| c.get("notification").cloned())
            .and_then(|v| {
                serde_json::from_value::<crate::notification::types::NotificationSettings>(v).ok()
            })
            .unwrap_or_default()
            .normalized()
    }

    /// 持久化通知设置（整体替换 `notification` 键）。
    pub fn save_notification_settings(
        &self,
        settings: &crate::notification::types::NotificationSettings,
    ) -> Result<()> {
        let mut config = self.load_config()?;
        if let Some(obj) = config.as_object_mut() {
            obj.insert("notification".into(), serde_json::to_value(settings)?);
        }
        self.save_config(&config)
    }

    /// Upsert a single built-in agent override into `agentOverrides`（空值 = 删除）。
    pub fn save_agent_override(&self, agent_id: &str, agent: Option<&AgentConfig>) -> Result<()> {
        let mut config = self.load_config()?;
        if let Some(obj) = config.as_object_mut() {
            let overrides = obj
                .entry("agentOverrides")
                .or_insert_with(|| serde_json::json!({}));
            if let Some(overrides_obj) = overrides.as_object_mut() {
                match agent {
                    Some(a) => {
                        overrides_obj.insert(agent_id.into(), serde_json::to_value(a)?);
                    }
                    None => {
                        overrides_obj.remove(agent_id);
                    }
                }
            }
        }
        self.save_config(&config)
    }
}

/// `Project` → `ProjectSession` 的**唯一投影点**（含凭据降级）。
///
/// `create_session_from_projects`（从零构造）与 `save_session_from_client`（合并写入）
/// 共用同一份映射 —— 两处各写一遍必然在「新增一个项目字段」时漂移。
fn project_sessions_of(projects: &[Project]) -> Vec<ProjectSession> {
    projects
        .iter()
        .map(|p| ProjectSession {
            id: p.id.clone(),
            name: p.name.clone(),
            path: p.path.clone(),
            environment: persisted_environment(p),
            selected_agents: p.selected_agents.clone(),
            selected_ide: p.selected_ide.clone(),
            terminal_history: p.terminal.history.clone(),
            last_status: p.terminal.status.clone(),
            collapsed: p.collapsed,
            avatar_color: p.avatar_color.clone(),
            primary_language: p.primary_language.clone(),
            remember_credentials: p.remember_credentials,
        })
        .collect()
}

/// 项目的落盘环境：按 `remember_credentials` 决定凭据是原样还是降级为 `Unset`。
///
/// 纯函数（无 I/O、无 store）：落盘语义的唯一实现点，可直接断言。
#[must_use]
pub fn persisted_environment(p: &Project) -> crate::core::ProjectEnvironment {
    match &p.environment {
        crate::core::ProjectEnvironment::Remote {
            host,
            port,
            username,
            auth,
        } => crate::core::ProjectEnvironment::Remote {
            host: host.clone(),
            port: *port,
            username: username.clone(),
            auth: if p.remember_credentials {
                auth.clone()
            } else {
                crate::common::connection::types::AuthMethod::Unset
            },
        },
        other => other.clone(),
    }
}

/// `watcherExclude` 字段的纯解析（配置读取的可测内核）。
///
/// 缺失 / 非数组 → 空；非字符串项与空串被过滤；合法项保序。
#[must_use]
pub fn watcher_excludes_from_config(config: &serde_json::Value) -> Vec<String> {
    config
        .get("watcherExclude")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::connection::types::AuthMethod;
    use crate::common::terminal::types::{TerminalSession, TerminalStatus};
    use crate::core::{ProjectEnvironment, ViewMode};

    fn remote_project() -> Project {
        remote_project_with(ProjectEnvironment::Remote {
            host: "build.example.com".to_string(),
            port: 2222,
            username: "dev".to_string(),
            auth: AuthMethod::KeyFile("/home/dev/.ssh/id_ed25519".to_string()),
        })
    }

    /// 记住凭据的远程项目：落盘时凭据必须原样保留（AC6 的「勾了就能免密重连」）。
    fn remembered_remote_project() -> Project {
        let mut project = remote_project();
        project.remember_credentials = true;
        project
    }

    fn remote_project_with(environment: ProjectEnvironment) -> Project {
        Project {
            id: "p-remote".to_string(),
            name: "app".to_string(),
            path: PathBuf::from("/srv/app"),
            environment,
            git_info: None,
            terminal: TerminalSession {
                id: "t-1".to_string(),
                pid: None,
                status: TerminalStatus::Idle,
                history: Vec::new(),
                agent: None,
            },
            selected_agents: Vec::new(),
            selected_ide: None,
            active_view: ViewMode::Terminal,
            collapsed: true,
            avatar_color: None,
            primary_language: None,
            remember_credentials: false,
        }
    }

    /// 添加 → 保存 → 重启 → 读回：环境必须原样往返（AC2 的落盘面）。
    ///
    /// 事故形态：`save_session` 由 `project_manager` 重建会话并恒写
    /// `remote_entries: Vec::new()` ⇒ 非 Local 项目只有写在 `projects` 里才活得过重启。
    #[test]
    fn a_remote_project_survives_a_save_load_round_trip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let storage = StorageManager::with_dir(dir.path().to_path_buf()).expect("storage");

        let session = storage.create_session_from_projects(&[remembered_remote_project()], None);
        storage.save_session(&session).expect("save session");
        let loaded = storage.load_session().expect("load session");

        assert_eq!(loaded.projects.len(), 1, "项目必须留在 projects 里");
        assert!(
            loaded.projects[0].remember_credentials,
            "「记住凭据」开关必须随会话往返，否则重启后无从判断该不该免密重连"
        );
        assert_eq!(loaded.projects[0].path, PathBuf::from("/srv/app"));
        assert!(
            loaded.remote_entries.is_empty(),
            "新格式不得回填旧 entries 字段"
        );
        match &loaded.projects[0].environment {
            ProjectEnvironment::Remote {
                host,
                port,
                username,
                auth,
            } => {
                assert_eq!(host, "build.example.com");
                assert_eq!(*port, 2222);
                assert_eq!(username, "dev");
                assert!(
                    matches!(auth, AuthMethod::KeyFile(path) if path == "/home/dev/.ssh/id_ed25519"),
                    "凭据必须随环境往返：{auth:?}"
                );
            }
            other => panic!("读回的环境不是 Remote：{other:?}"),
        }
    }

    /// B1 回归：**未勾「记住凭据」时真实凭据绝不能落盘**。
    ///
    /// 事故形态：`create_session_from_projects` 原样 `p.environment.clone()` ⇒ 无论用户
    /// 是否勾选，密码 / 私钥路径都明文写进 `~/.neeko/sessions.json`。
    #[test]
    fn credentials_are_downgraded_to_unset_when_not_remembered() {
        let dir = tempfile::tempdir().expect("tempdir");
        let storage = StorageManager::with_dir(dir.path().to_path_buf()).expect("storage");

        let session = storage.create_session_from_projects(&[remote_project()], None);
        storage.save_session(&session).expect("save session");

        // 断言落盘**字节**：内存里降级了、文件里没降级同样是一次凭据泄漏。
        let raw = std::fs::read_to_string(dir.path().join("sessions.json")).expect("read");
        assert!(
            !raw.contains("id_ed25519"),
            "未勾「记住凭据」时私钥路径不得出现在 sessions.json：{raw}"
        );

        let loaded = storage.load_session().expect("load session");
        match &loaded.projects[0].environment {
            ProjectEnvironment::Remote {
                host,
                port,
                username,
                auth,
            } => {
                assert_eq!(
                    (host.as_str(), *port, username.as_str()),
                    ("build.example.com", 2222, "dev"),
                    "降级只影响凭据，连接身份必须原样保留（否则项目变成不可寻址）"
                );
                assert_eq!(auth, &AuthMethod::Unset, "凭据必须降级为 Unset");
            }
            other => panic!("读回的环境不是 Remote：{other:?}"),
        }
        assert!(
            !loaded.projects[0].remember_credentials,
            "开关本身也要往返（false = 下次仍按「需输入凭据」处理）"
        );
    }

    /// 勾了「记住凭据」⇒ 真实凭据原样落盘（免密重连的前提）。
    #[test]
    fn credentials_survive_the_round_trip_when_remembered() {
        let dir = tempfile::tempdir().expect("tempdir");
        let storage = StorageManager::with_dir(dir.path().to_path_buf()).expect("storage");

        let session = storage.create_session_from_projects(&[remembered_remote_project()], None);
        storage.save_session(&session).expect("save session");
        let loaded = storage.load_session().expect("load session");

        match &loaded.projects[0].environment {
            ProjectEnvironment::Remote { auth, .. } => assert_eq!(
                auth,
                &AuthMethod::KeyFile("/home/dev/.ssh/id_ed25519".to_string())
            ),
            other => panic!("读回的环境不是 Remote：{other:?}"),
        }
        assert!(loaded.projects[0].remember_credentials);
    }

    /// 降级是**纯函数**语义，可直接对单元断言（Local 不受影响）。
    #[test]
    fn persisted_environment_leaves_non_remote_environments_untouched() {
        let mut project = remote_project();
        project.environment = ProjectEnvironment::Local;
        project.remember_credentials = false;
        assert!(matches!(
            persisted_environment(&project),
            ProjectEnvironment::Local
        ));
    }

    /// `watcherExclude` 纯解析：缺失 / 非数组 → 空；非字符串与空串被过滤；合法项保序。
    #[test]
    fn watcher_excludes_from_config_filters_invalid_entries() {
        use serde_json::json;
        assert!(watcher_excludes_from_config(&json!({})).is_empty());
        assert!(watcher_excludes_from_config(&json!({ "watcherExclude": "not-array" })).is_empty());
        assert!(watcher_excludes_from_config(
            &json!({ "watcherExclude": [1, null, "", "target/"] })
        )
        .eq(&vec!["target/".to_string()]));
        assert_eq!(
            watcher_excludes_from_config(&json!({ "watcherExclude": ["a/", "**/b/**"] })),
            vec!["a/".to_string(), "**/b/**".to_string()]
        );
    }
}
