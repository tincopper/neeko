//! Commands for projects backed by a remote or WSL connection.

use crate::project::types::{Project, ProjectEnvironment};
use crate::{AppError, AppStateWrapper};
use std::path::{Component, Path, PathBuf};
use tauri::State;

/// Adds a project for a non-local environment (SSH / WSL) to the project list.
///
/// 存在的唯一入口是 `project_manager`：前端只送环境与项目元数据，项目 id 由后端铸。
/// 命令层只做形态校验 + 调度（红线 6）。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn add_connection_project(
    name: String,
    path: String,
    environment: ProjectEnvironment,
    agent_id: Option<String>,
    ide: Option<String>,
    avatar_color: Option<String>,
    remember_credentials: Option<bool>,
    state: State<AppStateWrapper>,
) -> Result<Project, AppError> {
    validate_connection_project(&name, &path, &environment)?;

    state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .add_project_with_env_credentials(
            name,
            PathBuf::from(path),
            environment,
            agent_id,
            ide,
            avatar_color,
            remember_credentials.unwrap_or(false),
        )
        .map_err(AppError::from)
}

/// 写回远程项目的凭据（「输入凭据」对话框成功后的唯一落点）。
///
/// 凭据只有一份表示：`environment.auth`。`remember` 决定它是否会被写进 `sessions.json`
/// （见 `StorageManager::create_session_from_projects` 的降级语义）。
#[tauri::command]
pub fn set_remote_project_auth(
    project_id: String,
    auth: crate::common::connection::types::AuthMethod,
    remember: bool,
    state: State<AppStateWrapper>,
) -> Result<Project, AppError> {
    if auth.is_unset() {
        return Err(AppError::InvalidInput(
            "Refusing to store unset credentials; provide a password or key file".to_string(),
        ));
    }

    state
        .project_manager
        .lock()
        .map_err(AppError::from)?
        .set_remote_project_auth(&project_id, auth, remember)
        .map_err(AppError::from)
}

/// `add_connection_project` 的形态校验（红线 8 的「形态」而非「存在」）。
///
/// 远端路径在本机不存在 ⇒ **不能** `canonicalize`（必失败），只能校验形态：
///
/// - 非 Local 环境是 POSIX 语义（WSL / SSH）：绝对路径不能用宿主 `Path::is_absolute`
///   判定（Windows 宿主上 `/home/u/x` 不是 absolute），统一按「以 `/` 开头」；
/// - Local 用宿主语义；
/// - `..` 一律拒绝（穿越）。
///
/// 判据与宿主平台无关 —— 同一份输入在 macOS / Windows 上给出同一结论。
pub(super) fn validate_connection_project(
    name: &str,
    path: &str,
    environment: &ProjectEnvironment,
) -> Result<(), AppError> {
    if name.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Project name must not be empty".to_string(),
        ));
    }
    if path.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Project path must not be empty".to_string(),
        ));
    }
    if Path::new(path)
        .components()
        .any(|c| c == Component::ParentDir)
    {
        return Err(AppError::InvalidInput(format!(
            "Project path must not contain '..': {path}"
        )));
    }

    let absolute = match environment {
        ProjectEnvironment::Local => Path::new(path).is_absolute(),
        _ => path.starts_with('/'),
    };
    if !absolute {
        return Err(AppError::InvalidInput(format!(
            "Project path must be absolute: {path}"
        )));
    }

    if let ProjectEnvironment::Remote {
        host,
        port,
        username,
        ..
    } = environment
    {
        if host.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "Remote host must not be empty".to_string(),
            ));
        }
        if username.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "Remote username must not be empty".to_string(),
            ));
        }
        if *port == 0 {
            return Err(AppError::InvalidInput(
                "Remote port must not be 0".to_string(),
            ));
        }
    }

    Ok(())
}
