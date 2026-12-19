//! 外部文件（项目根之外）只读访问 —— Console / Debug 路径跳转（VS Code 式）的后端通道。
//!
//! 为什么独立于 `InProject` 的 `read_file_content`：调试/运行输出里的标准库、依赖源路径
//! 在项目根之外，`InProject` scope 必然拒绝。本通道只接受**绝对路径**、**只读**，并且
//! 读取复用统一 `read_file` 核心（Local / WSL / SSH 目标环境由 `ExecTarget` 决定），
//! 文件大小上限与 DAP 虚拟源码 / 编辑器可编辑阈值一致（512 KiB，红线 4）。

use std::path::Path;

use crate::common::executor::factory::ExecTarget;
use crate::common::file::reader::{read_file, FileAccessScope, FileAddress, FileReadRequest};
use crate::core::exec::collect;
use crate::project::types::FileContent;
use crate::AppError;

/// 外部只读读取上限：单次 IPC JSON 载荷远低于红线 4 的 2MB 边界。
pub const MAX_EXTERNAL_READ_BYTES: u64 = 512 * 1024;

/// 绝对路径判定（平台无关）：POSIX `/…` 或 Windows 盘符 `C:\` / `C:/`。
///
/// 相对路径不得进入外部通道：调用方必须先把相对路径按 Workspace 根归一到项目内路径。
#[must_use]
pub const fn is_absolute_external_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    (!bytes.is_empty() && bytes[0] == b'/') || has_windows_drive_prefix(bytes)
}

/// Windows 风格路径：盘符（`C:\` / `C:/`）或 UNC（`\\server\share`）。
///
/// 只看**路径自身的语法**，不看宿主平台 —— 路径是目标环境语义：WSL/SSH 的路径恒为 POSIX
/// （`/…`），两种前缀都不可能命中。消费点据此决定「`\` 在这条路径里是不是分隔符」
/// （`lsp::external_root_list::is_within_registered_root` 的根边界、
/// `lsp::external_roots::join_suffix` 的后缀拼接）。
#[must_use]
pub const fn is_windows_style_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    has_windows_drive_prefix(bytes) || (bytes.len() >= 2 && bytes[0] == b'\\' && bytes[1] == b'\\')
}

/// Windows 盘符前缀判定：`X:\` / `X:/`。
const fn has_windows_drive_prefix(bytes: &[u8]) -> bool {
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

/// 探测绝对路径是否是指定形态（`is_kind`：文件 / 目录）；不存在或形态不符一律 false。
///
/// 按目标环境分发：Local 走宿主文件系统 API（`spawn_blocking`，红线 3）—— Windows 没有
/// POSIX `test`，远端那套在 Local 上跑不了；WSL/SSH 走远端 `test <flag>`（argv 直传经
/// 统一 exec，绝不拼 shell 串）。
async fn probe_path_kind(
    target: &ExecTarget,
    path: &str,
    flag: &str,
    is_kind: fn(&std::fs::Metadata) -> bool,
) -> bool {
    if !is_absolute_external_path(path) {
        return false;
    }
    match target {
        ExecTarget::Local => {
            let owned = path.to_string();
            tokio::task::spawn_blocking(move || {
                // 先 canonicalize（红线 8）再取 metadata；失败视为不存在。
                std::fs::canonicalize(Path::new(&owned))
                    .and_then(std::fs::metadata)
                    .map(|meta| is_kind(&meta))
                    .unwrap_or(false)
            })
            .await
            .unwrap_or(false)
        }
        ExecTarget::Wsl { .. } | ExecTarget::Remote { .. } => {
            collect(target, "test", &[flag, path], None)
                .await
                .map(|out| out.exit_code == 0)
                .unwrap_or(false)
        }
    }
}

/// 探测绝对路径是否是**普通文件**（不存在 / 目录 / 非法路径一律 false，不抛错）。
///
/// 供前端在渲染可点击链接前做存在性校验：不读内容，仅 stat / 远端 `test -f`。
pub async fn probe_regular_file(target: &ExecTarget, path: &str) -> bool {
    probe_path_kind(target, path, "-f", std::fs::Metadata::is_file).await
}

/// 探测绝对路径是否是**目录**（不存在 / 文件 / 非法路径一律 false，不抛错）。
///
/// 外部根注册表用它判定目录根是否存在（`lsp::external_roots::path_exists`）；与
/// [`probe_regular_file`] 同一分发与同一失败语义。
pub async fn probe_directory(target: &ExecTarget, path: &str) -> bool {
    probe_path_kind(target, path, "-d", std::fs::Metadata::is_dir).await
}

/// 只读读取项目根之外的绝对路径。
///
/// 路径非绝对直接拒绝（不落盘、不探测）；存在性/文本/二进制由统一 reader 决定。
pub async fn read_external_file(target: ExecTarget, path: String) -> Result<FileContent, AppError> {
    if !is_absolute_external_path(&path) {
        return Err(AppError::InvalidInput(format!(
            "External file path must be absolute: {path}"
        )));
    }
    read_file(
        FileAccessScope::Trusted,
        FileReadRequest {
            address: FileAddress::absolute(target, path),
            max_bytes: Some(MAX_EXTERNAL_READ_BYTES),
            oversize: crate::common::file::reader::OversizePolicy::Reject,
            detect_binary: true,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    use tempfile::TempDir;

    #[test]
    fn accepts_posix_and_windows_absolute_paths() {
        assert!(is_absolute_external_path(
            "/usr/local/go/src/testing/testing.go"
        ));
        assert!(is_absolute_external_path("C:\\repo\\std\\testing.go"));
        assert!(is_absolute_external_path("c:/repo/std/testing.go"));
        assert!(!is_absolute_external_path("src/main.rs"));
        assert!(!is_absolute_external_path("C:relative.go"));
        assert!(!is_absolute_external_path(""));
    }

    /// Windows 风格 = 盘符或 UNC；POSIX 绝对路径（含双斜杠开头）不算。
    #[test]
    fn windows_style_paths_cover_drive_and_unc_but_not_posix() {
        assert!(is_windows_style_path("C:\\repo"));
        assert!(is_windows_style_path("c:/repo"));
        assert!(is_windows_style_path("\\\\server\\share\\repo"));
        assert!(!is_windows_style_path("/repo"));
        assert!(!is_windows_style_path("//repo"));
        assert!(!is_windows_style_path("src/main.rs"));
        assert!(!is_windows_style_path("C:relative.go"));
    }

    #[tokio::test]
    async fn local_probe_detects_dir_but_rejects_file_missing_and_relative() {
        let dir = TempDir::new().unwrap();
        let nested = dir.path().join("registry");
        std::fs::create_dir(&nested).unwrap();
        let file = dir.path().join("external.rs");
        std::fs::write(&file, "fn main() {}\n").unwrap();

        assert!(probe_directory(&ExecTarget::Local, nested.to_str().unwrap()).await);
        assert!(!probe_directory(&ExecTarget::Local, file.to_str().unwrap()).await);
        let missing = dir.path().join("missing");
        assert!(!probe_directory(&ExecTarget::Local, missing.to_str().unwrap()).await);
        assert!(!probe_directory(&ExecTarget::Local, "relative/dir").await);
    }

    #[tokio::test]
    async fn local_probe_detects_file_but_rejects_dir_missing_and_relative() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("external.rs");
        std::fs::write(&file, "fn main() {}\n").unwrap();

        let file_str = file.to_str().unwrap();
        assert!(probe_regular_file(&ExecTarget::Local, file_str).await);
        assert!(!probe_regular_file(&ExecTarget::Local, dir.path().to_str().unwrap()).await);
        let missing = dir.path().join("missing.rs");
        assert!(!probe_regular_file(&ExecTarget::Local, missing.to_str().unwrap()).await);
        assert!(!probe_regular_file(&ExecTarget::Local, "relative.rs").await);
    }

    #[tokio::test]
    async fn local_read_reads_text_file() {
        let dir = TempDir::new().unwrap();
        let file = dir.path().join("external.rs");
        std::fs::write(&file, "fn main() {}\n").unwrap();

        let content = read_external_file(ExecTarget::Local, file.to_str().unwrap().to_string())
            .await
            .unwrap();
        assert_eq!(content.content, "fn main() {}\n");
        assert!(!content.is_binary);
    }

    #[tokio::test]
    async fn read_rejects_relative_path_without_touching_fs() {
        let err = read_external_file(ExecTarget::Local, "relative.rs".to_string())
            .await
            .unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)));
    }
}
