//! 目录建 / 删 / 改名：按 ExecTarget 类型分发（Local: `std::fs` + `spawn_blocking`；
//! WSL/Remote: shell 命令），统一执行路径安全校验。
//!
//! 改名的「新相对路径怎么算」「源是不是目录」收在 [`plan_rename`]（唯一规则点）：
//! 跨域编排（文件系统改名 + DAP 断点路径迁移）从它取计划，不自己再拼一遍。
//! 普通改名**不覆盖目标**：目标已存在 → [`AppError::Conflict`]。
//!
//! 原 `crud.rs` 超 300 行，按职责拆分：`file_write`（写 / 建文件）与本文件（目录操作）。

use crate::common::executor::factory::ExecTarget;
use crate::common::runtime::run_blocking_result;
use crate::core::exec::run;
use crate::AppError;

/// 创建目录（包含父目录），按 ExecTarget 类型分发。
pub async fn create_directory(
    target: &ExecTarget,
    base_path: &str,
    dir_path: &str,
) -> Result<(), AppError> {
    // 归一化分隔符后再做穿越检查（防 Windows 反斜杠绕过）
    let normalized = dir_path.replace('\\', "/");
    if normalized.is_empty() {
        return Err(AppError::InvalidInput(
            "Directory path is empty".to_string(),
        ));
    }
    if normalized.split('/').any(|c| c == "..") {
        return Err(AppError::File("Path traversal is not allowed".to_string()));
    }
    match target {
        ExecTarget::Local => {
            // 阻塞 I/O（canonicalize/fs::*）物理隔离到 OS 阻塞线程池（维度 7）
            let base_path = base_path.to_owned();
            let dir_path = dir_path.to_owned();
            run_blocking_result(move || -> Result<(), AppError> {
                let base = std::path::Path::new(&base_path);
                let canonical_base = base
                    .canonicalize()
                    .map_err(|e| AppError::File(format!("Invalid base path: {}", e)))?;
                let full = canonical_base.join(&dir_path);
                // 目标可能尚不存在：校验其最深已存在祖先仍在根目录内（防绝对路径/符号链接逃逸）
                let mut probe: &std::path::Path = &full;
                loop {
                    if probe.exists() {
                        let canonical_probe = probe
                            .canonicalize()
                            .map_err(|e| AppError::File(format!("Invalid path: {}", e)))?;
                        if !canonical_probe.starts_with(&canonical_base) {
                            return Err(AppError::File(
                                "Path is outside root directory".to_string(),
                            ));
                        }
                        break;
                    }
                    probe = match probe.parent() {
                        Some(p) => p,
                        None => return Err(AppError::File("Invalid directory path".to_string())),
                    };
                }
                std::fs::create_dir_all(&full)
                    .map_err(|e| AppError::File(format!("Failed to create directory: {}", e)))?;
                Ok(())
            })
            .await
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let full_path = format!("{}/{}", base_path, dir_path);
            // argv 形态：`mkdir` 是独立可执行文件，不经 shell。
            run(target, "mkdir", &["-p", &full_path])
                .await
                .map_err(|e| AppError::File(format!("Failed to create directory: {}", e)))?;
            Ok(())
        }
    }
}

/// 删除文件或目录（目录递归删除），按 ExecTarget 类型分发。
pub async fn delete_path(target: &ExecTarget, base_path: &str, path: &str) -> Result<(), AppError> {
    // 归一化分隔符后再做穿越检查（防 Windows 反斜杠绕过）
    let normalized = path.replace('\\', "/");
    if normalized.is_empty() || normalized == "." || normalized == "/" {
        return Err(AppError::InvalidInput(format!(
            "Refusing to delete path: {}",
            path
        )));
    }
    if normalized.split('/').any(|c| c == "..") {
        return Err(AppError::File("Path traversal is not allowed".to_string()));
    }
    match target {
        ExecTarget::Local => {
            // 阻塞 I/O（canonicalize/fs::*）物理隔离到 OS 阻塞线程池（维度 7）
            let base_path = base_path.to_owned();
            let path = path.to_owned();
            run_blocking_result(move || -> Result<(), AppError> {
                let base = std::path::Path::new(&base_path);
                let canonical_base = base
                    .canonicalize()
                    .map_err(|e| AppError::File(format!("Invalid base path: {}", e)))?;
                let full = canonical_base.join(&path);
                // 不允许删除根目录本身
                if full == canonical_base {
                    return Err(AppError::InvalidInput(
                        "Refusing to delete root".to_string(),
                    ));
                }
                // 目标必须位于根目录内（防绝对路径/符号链接逃逸）。
                // 校验最深已存在祖先，避免对不存在的目标误报 File 错误而破坏 NotFound 契约
                let mut probe: &std::path::Path = &full;
                loop {
                    if probe.exists() {
                        let canonical_probe = probe
                            .canonicalize()
                            .map_err(|e| AppError::File(format!("Invalid path: {}", e)))?;
                        if !canonical_probe.starts_with(&canonical_base) {
                            return Err(AppError::File(
                                "Path is outside root directory".to_string(),
                            ));
                        }
                        break;
                    }
                    probe = match probe.parent() {
                        Some(p) => p,
                        None => return Err(AppError::File("Invalid directory path".to_string())),
                    };
                }
                let metadata = std::fs::symlink_metadata(&full)
                    .map_err(|_| AppError::NotFound(format!("Path does not exist: {}", path)))?;
                if metadata.is_dir() {
                    std::fs::remove_dir_all(&full).map_err(|e| {
                        AppError::File(format!("Failed to delete directory: {}", e))
                    })?;
                } else {
                    std::fs::remove_file(&full)
                        .map_err(|e| AppError::File(format!("Failed to delete file: {}", e)))?;
                }
                Ok(())
            })
            .await
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let full_path = format!("{}/{}", base_path, path);
            // argv 形态：`test` / `rm` 均为独立可执行文件，不经 shell。
            // 与 Local 分支保持一致的 NotFound 契约：目标不存在时报错。
            if run(target, "test", &["-e", &full_path]).await.is_err() {
                return Err(AppError::NotFound(format!("Path does not exist: {}", path)));
            }
            run(target, "rm", &["-rf", &full_path])
                .await
                .map_err(|e| AppError::File(format!("Failed to delete path: {}", e)))?;
            Ok(())
        }
    }
}

/// 一次 Rename 的**前端可见计划**：校验后的新相对路径 + 源是否目录。
///
/// 由 [`plan_rename`] 铸造，唯一目的：让跨域编排（文件系统改名 + DAP 断点路径迁移）
/// 不必复制「新相对路径怎么算」「怎么判定目录」这两条规则。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenamePlan {
    /// 新相对路径（与 `old_path` 同目录）。
    pub new_relative_path: String,
    /// 源是否为目录（跟随符号链接）：决定资源迁移是否递归。
    pub was_dir: bool,
}

/// 校验 Rename 输入并算出 [`RenamePlan`]。
///
/// **这是 Rename 规则的唯一实现点**：[`rename_path`] 与组合根的资源迁移计划都从这里
/// 取新相对路径，禁止各自再拼一遍（拼错一处就是「文件搬了、断点/tab 还在旧路径」）。
///
/// 目录探测**跟随符号链接**（`metadata` 而非 `symlink_metadata`）：改名一个指向目录的
/// 链接后，用户经该路径访问的文件也换了地址，因此按目录处理才对得上「资源跟着搬」
/// 的语义。源不存在 / 不可读 → 按文件处理（真实错误由 [`rename_path`] 的 NotFound 给出）。
pub async fn plan_rename(
    target: &ExecTarget,
    base_path: &str,
    old_path: &str,
    new_name: &str,
) -> Result<RenamePlan, AppError> {
    let new_relative_path = renamed_relative_path(old_path, new_name)?;
    let was_dir = path_is_directory(target, base_path, old_path).await;
    Ok(RenamePlan {
        new_relative_path,
        was_dir,
    })
}

/// 同目录改名的**新相对路径**（`old_path` 的父目录 + `new_name`），并做全部输入校验。
///
/// 校验规则（不得放宽）：`old_path` 必须是根内相对路径（非空、非 `.`/`/`、不含 `..` 段，
/// 反斜杠先归一再判，防 Windows 绕过）；`new_name` 必须是纯名字（非空、不含分隔符、
/// 非 `.`/`..`）。
fn renamed_relative_path(old_path: &str, new_name: &str) -> Result<String, AppError> {
    // 归一化分隔符后再做穿越检查（防 Windows 反斜杠绕过）
    let normalized_old = old_path.replace('\\', "/");
    if normalized_old.is_empty() || normalized_old == "." || normalized_old == "/" {
        return Err(AppError::InvalidInput(format!(
            "Refusing to rename path: {old_path}"
        )));
    }
    if is_absolute_like(&normalized_old) {
        return Err(AppError::InvalidInput(format!(
            "Refusing to rename path outside the workspace: {old_path}"
        )));
    }
    if normalized_old.split('/').any(|c| c == "..") {
        return Err(AppError::File("Path traversal is not allowed".to_string()));
    }
    // 新名字必须是纯名字：非空、不含路径分隔符、不允许 "."/".."
    if new_name.is_empty()
        || new_name.contains('/')
        || new_name.contains('\\')
        || new_name == "."
        || new_name == ".."
    {
        return Err(AppError::InvalidInput(format!(
            "Invalid new name: {new_name}"
        )));
    }
    // 旧路径的父目录（'' 表示根目录）
    let parent = normalized_old
        .rfind('/')
        .map(|i| &normalized_old[..i])
        .unwrap_or("");
    Ok(if parent.is_empty() {
        new_name.to_string()
    } else {
        format!("{parent}/{new_name}")
    })
}

/// 根内相对路径判定：拒绝 POSIX 绝对路径与 Windows 盘符前缀。
///
/// 两种形态都要拒：同一份校验在 Unix 上看到 `C:/x` 会当成相对路径（`Path::is_absolute()`
/// 为 false），那会让"平台 A 拒绝、平台 B 放行"成为可能。
fn is_absolute_like(normalized: &str) -> bool {
    if normalized.starts_with('/') {
        return true;
    }
    let bytes = normalized.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// 源是否为目录（跟随符号链接）。
///
/// 调用方（[`plan_rename`]）已先过 [`renamed_relative_path`] 的校验，所以这里不再
/// 重复拒绝穿越 —— 但也不假设路径存在。
///
/// 目标不存在 / 不可读 → `false`：这是**探测**而不是校验，真实错误留给随后的
/// [`rename_path`]（NotFound 等）。
async fn path_is_directory(target: &ExecTarget, base_path: &str, path: &str) -> bool {
    match target {
        ExecTarget::Local => {
            let base_path = base_path.to_owned();
            let path = path.to_owned();
            // 阻塞 I/O（canonicalize/metadata）隔离到 OS 阻塞线程池（红线 3）
            run_blocking_result(move || -> Result<bool, AppError> {
                let base = std::path::Path::new(&base_path)
                    .canonicalize()
                    .map_err(|e| AppError::File(format!("Invalid base path: {e}")))?;
                Ok(base
                    .join(&path)
                    .metadata()
                    .is_ok_and(|metadata| metadata.is_dir()))
            })
            .await
            .unwrap_or(false)
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let full_path = format!("{base_path}/{path}");
            // argv 形态：`test` 是独立可执行文件，不经 shell。
            run(target, "test", &["-d", &full_path]).await.is_ok()
        }
    }
}

/// 远程目标是否**已被占用**（文件 / 目录 / dangling symlink）。
///
/// `test -e` 跟随符号链接，对 dangling 的链接返回非零 —— 只判它会让「目标是个坏链接」
/// 逃过冲突检查（随后 `mv` 会覆盖它）。故补 `test -L`（不跟随，只看链接本身）。
async fn remote_target_occupied(target: &ExecTarget, full_path: &str) -> bool {
    run(target, "test", &["-e", full_path]).await.is_ok()
        || run(target, "test", &["-L", full_path]).await.is_ok()
}

/// 重命名文件或目录（同目录内改名），按 ExecTarget 类型分发。
///
/// **普通 Rename 不覆盖目标**（VS Code 语义）：目标已存在 → [`AppError::Conflict`]，
/// 提示用户换名。覆盖是另一个显式动作，不属于本命令。
pub async fn rename_path(
    target: &ExecTarget,
    base_path: &str,
    old_path: &str,
    new_name: &str,
) -> Result<(), AppError> {
    let new_rel = renamed_relative_path(old_path, new_name)?;
    match target {
        ExecTarget::Local => {
            // 阻塞 I/O（canonicalize/fs::*）物理隔离到 OS 阻塞线程池（维度 7）
            let base_path = base_path.to_owned();
            let old_path = old_path.to_owned();
            let new_name = new_name.to_owned();
            run_blocking_result(move || -> Result<(), AppError> {
                let base = std::path::Path::new(&base_path);
                let canonical_base = base
                    .canonicalize()
                    .map_err(|e| AppError::File(format!("Invalid base path: {}", e)))?;
                let full_old = canonical_base.join(&old_path);
                // 校验最深已存在祖先在根目录内（防绝对路径/符号链接逃逸）
                let mut probe: &std::path::Path = &full_old;
                loop {
                    if probe.exists() {
                        let canonical_probe = probe
                            .canonicalize()
                            .map_err(|e| AppError::File(format!("Invalid path: {}", e)))?;
                        if !canonical_probe.starts_with(&canonical_base) {
                            return Err(AppError::File(
                                "Path is outside root directory".to_string(),
                            ));
                        }
                        break;
                    }
                    probe = match probe.parent() {
                        Some(p) => p,
                        None => return Err(AppError::File("Invalid directory path".to_string())),
                    };
                }
                // 旧路径必须真实存在
                std::fs::symlink_metadata(&full_old).map_err(|_| {
                    AppError::NotFound(format!("Path does not exist: {}", old_path))
                })?;
                let full_new = match full_old.parent() {
                    Some(p) => p.join(&new_name),
                    None => return Err(AppError::File("Invalid parent directory".to_string())),
                };
                // 目标已存在 → Conflict，绝不覆盖。
                // 用 `symlink_metadata` 而非 `exists()`：dangling symlink 也算「被占用」
                // （`exists()` 对它返回 false，`fs::rename` 却会把链接换掉）。
                if std::fs::symlink_metadata(&full_new).is_ok() {
                    return Err(AppError::Conflict(format!(
                        "Cannot rename to {new_name}: it already exists. Choose a different name."
                    )));
                }
                std::fs::rename(&full_old, &full_new)
                    .map_err(|e| AppError::File(format!("Failed to rename path: {}", e)))?;
                Ok(())
            })
            .await
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let old_full = format!("{}/{}", base_path, old_path);
            let new_full = format!("{}/{}", base_path, new_rel);
            // argv 形态：`test` / `mv` 均为独立可执行文件，不经 shell。
            // 与 Local 分支一致：旧路径不存在时报 NotFound。
            if run(target, "test", &["-e", &old_full]).await.is_err() {
                return Err(AppError::NotFound(format!(
                    "Path does not exist: {old_path}"
                )));
            }
            // 目标已存在 → Conflict（与 Local 分支同语义；文件 / 目录 / dangling
            // symlink 都算占用）。检查在这里是最终判据：前端预检不能代替它。
            if remote_target_occupied(target, &new_full).await {
                return Err(AppError::Conflict(format!(
                    "Cannot rename to {new_name}: it already exists. Choose a different name."
                )));
            }
            run(target, "mv", &[&old_full, &new_full])
                .await
                .map_err(|e| AppError::File(format!("Failed to rename path: {}", e)))?;
            Ok(())
        }
    }
}
