//! 文件写 / 建：按 ExecTarget 类型分发（Local: `std::fs` + `spawn_blocking`；
//! WSL/Remote: shell 命令），统一执行路径安全校验。
//!
//! 原 `crud.rs` 超 300 行，按职责拆分：本文件（写 / 建文件）与 `path_ops`（目录建 / 删 / 改名）。

use std::path::Path;

use crate::common::executor::factory::ExecTarget;
use crate::common::file::reader::join_remote_path;
use crate::common::runtime::run_blocking_result;
use crate::common::utils::command::local::base64_write_script;
use crate::core::exec::run;
use crate::AppError;

/// WSL/Remote：argv 形态创建父目录（`mkdir -p`），mkdir 失败忽略（与旧行为一致）。
///
/// 非 UTF-8 父路径无法转成 argv，显式报错而非静默跳过（静默会让后续写入报出更含糊的错）。
async fn ensure_parent_dir(target: &ExecTarget, full_path: &str) -> Result<(), AppError> {
    let Some(parent) = Path::new(full_path).parent() else {
        return Ok(());
    };
    let dir = parent.to_str().ok_or_else(|| {
        AppError::File(format!(
            "non-UTF-8 path is not supported: {}",
            parent.display()
        ))
    })?;
    let _ = run(target, "mkdir", &["-p", dir]).await;
    Ok(())
}

/// WSL/Remote：base64 管道写入文件（script 形态：确有管道 / 重定向）。
async fn write_remote_file(
    target: &ExecTarget,
    full_path: &str,
    content: &str,
) -> Result<(), AppError> {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(content.as_bytes());
    let script = base64_write_script(&encoded, full_path);
    let _ = crate::core::exec::collect_script(target, &script, None, &[])
        .await
        .map_err(|e| AppError::File(format!("Failed to write file: {e}")))?;
    Ok(())
}

/// WSL/Remote 写路径解析：在 `join_remote_path` 的形态规则之上加**范围约束**。
///
/// 两件事必须同时成立，否则不能用裸 `format!` 也不该裸调 `join_remote_path`：
///
/// 1. **形态**：`file_path` 可能已是 canonical 绝对路径（编辑器 tab 存的就是它），裸
///    `format!("{base}/{path}")` 会拼出 `base//abs/...` —— 远端不存在的路径，写入必失败。
///    这是本函数存在的直接原因。
/// 2. **范围**：`join_remote_path` 对绝对路径是**原样透传**（读路径要支持项目外只读打开）。
///    写入不能这样：`/etc/passwd` 直接落地就是越界。Local 分支靠 `canonicalize` +
///    `starts_with(root)` 拦住，远端没有 `realpath` 往返，改用**词法**等价判据：
///    绝对路径必须落在 `base` 内（路径段边界，`/root2` 不得命中 `/root`）。
///
/// 相对路径仍拒绝 `..`（与 Local 分支同一口径）；拒绝理由不用 `NotFound`，避免把
/// “越界”误诊成“文件不存在”。
pub(crate) fn resolve_remote_write_path(
    base_path: &str,
    file_path: &str,
) -> Result<String, AppError> {
    let normalized = file_path.replace('\\', "/");
    if normalized.starts_with('/') {
        let root = base_path.trim_end_matches('/');
        if root.is_empty() {
            return Err(AppError::File(
                "File path is outside root directory".to_string(),
            ));
        }
        let inside = normalized == root || normalized.starts_with(&format!("{root}/"));
        if !inside {
            return Err(AppError::File(
                "File path is outside root directory".to_string(),
            ));
        }
        return Ok(normalized);
    }
    if normalized.split('/').any(|segment| segment == "..") {
        return Err(AppError::File("Path traversal is not allowed".to_string()));
    }
    Ok(join_remote_path(base_path, &normalized))
}

/// 统一写入文件内容，按 ExecTarget 类型分发。
///
/// `content` 按值传入：本地分支要把它移进阻塞线程池闭包，避免大文件多复制一份。
pub async fn write_file_content(
    target: &ExecTarget,
    base_path: &str,
    file_path: &str,
    content: String,
) -> Result<(), AppError> {
    match target {
        ExecTarget::Local => {
            let base = base_path.to_owned();
            let rel = file_path.to_owned();
            run_blocking_result(move || write_file_content_local(&base, &rel, &content)).await
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let full_path = resolve_remote_write_path(base_path, file_path)?;
            write_file_content_remote(target, &full_path, &content).await
        }
    }
}

/// Local 分支：校验父目录未逃出根目录后写入（同步 I/O，**只在阻塞线程池调用**）。
fn write_file_content_local(
    base_path: &str,
    file_path: &str,
    content: &str,
) -> Result<(), AppError> {
    let base = Path::new(base_path);
    let full = base.join(file_path);
    let canonical_root = base
        .canonicalize()
        .map_err(|e| AppError::File(format!("Invalid root path: {e}")))?;
    if let Some(parent) = full.parent() {
        if parent.exists() {
            let canonical_parent = parent
                .canonicalize()
                .map_err(|e| AppError::File(format!("Invalid parent path: {e}")))?;
            if !canonical_parent.starts_with(&canonical_root) {
                return Err(AppError::File(
                    "File path is outside root directory".to_string(),
                ));
            }
        }
    }
    std::fs::write(&full, content.as_bytes())
        .map_err(|e| AppError::File(format!("Failed to write file: {e}")))
}

/// 创建新文件（包含父目录），按 ExecTarget 类型分发。
pub async fn create_new_file(
    target: &ExecTarget,
    base_path: &str,
    file_path: &str,
) -> Result<(), AppError> {
    match target {
        ExecTarget::Local => {
            let base = base_path.to_owned();
            let rel = file_path.to_owned();
            run_blocking_result(move || create_new_file_local(&base, &rel)).await
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let full_path = resolve_remote_write_path(base_path, file_path)?;
            create_new_file_remote(target, &full_path).await
        }
    }
}

/// Local 分支：建父目录 + 落空文件（同步 I/O，**只在阻塞线程池调用**）。
fn create_new_file_local(base_path: &str, file_path: &str) -> Result<(), AppError> {
    let base = Path::new(base_path);
    let canonical_base = base
        .canonicalize()
        .map_err(|e| AppError::File(format!("Invalid base path: {e}")))?;

    if file_path.split('/').any(|c| c == "..") {
        return Err(AppError::File("Path traversal is not allowed".to_string()));
    }

    let full = canonical_base.join(file_path);
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::File(format!("Failed to create parent dirs: {e}")))?;
    }
    std::fs::write(&full, "").map_err(|e| AppError::File(format!("Failed to create file: {e}")))
}

/// Create or overwrite a file at `directory/filename` with the given content.
/// Returns the relative path `directory/filename`.
pub async fn save_new_file(
    target: &ExecTarget,
    base_path: &str,
    directory: &str,
    filename: &str,
    content: String,
) -> Result<String, AppError> {
    let rel_path = if directory.is_empty() || directory == "." {
        filename.to_string()
    } else {
        format!("{}/{}", directory.trim_end_matches('/'), filename)
    };

    match target {
        ExecTarget::Local => {
            let base = base_path.to_owned();
            let rel = rel_path.clone();
            run_blocking_result(move || save_new_file_local(&base, &rel, &content)).await?;
            Ok(rel_path)
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            let full_path = resolve_remote_write_path(base_path, &rel_path)?;
            ensure_parent_dir(target, &full_path).await?;
            write_remote_file(target, &full_path, &content).await?;
            Ok(rel_path)
        }
    }
}

/// Local 分支：建父目录 + 写入内容（同步 I/O，**只在阻塞线程池调用**）。
fn save_new_file_local(base_path: &str, rel_path: &str, content: &str) -> Result<(), AppError> {
    let base = Path::new(base_path);
    let canonical_base = base
        .canonicalize()
        .map_err(|e| AppError::File(format!("Invalid base path: {e}")))?;

    if rel_path.split('/').any(|c| c == "..") {
        return Err(AppError::File("Path traversal is not allowed".to_string()));
    }

    let full = canonical_base.join(rel_path);
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::File(format!("Failed to create parent dirs: {e}")))?;
    }
    std::fs::write(&full, content).map_err(|e| AppError::File(format!("Failed to write file: {e}")))
}

/// 通过 argv 创建新文件（WSL / Remote）
async fn create_new_file_remote(target: &ExecTarget, full_path: &str) -> Result<(), AppError> {
    ensure_parent_dir(target, full_path).await?;
    run(target, "touch", &[full_path])
        .await
        .map_err(|e| AppError::File(format!("Failed to create file: {e}")))?;
    Ok(())
}

/// 通过 base64 管道写入文件内容（WSL / Remote）
async fn write_file_content_remote(
    target: &ExecTarget,
    full_path: &str,
    content: &str,
) -> Result<(), AppError> {
    ensure_parent_dir(target, full_path).await?;
    write_remote_file(target, full_path, content).await
}
