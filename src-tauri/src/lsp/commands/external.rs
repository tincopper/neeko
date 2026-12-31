//! LSP 外部根、归档条目与源码包下载命令。

use tauri::State;

use crate::AppError;
use crate::AppStateWrapper;

use super::session::bind_project_exec_target;

/// 外部根快照（子任务 1）：探针在项目目标环境执行，结果按 (project, language) 缓存。
///
/// 薄命令（红线 6）：只绑定项目执行目标并调度 manager；`force=true` 时重探刷新。
#[tauri::command]
pub async fn lsp_external_roots(
    project_path: String,
    language_id: String,
    force: Option<bool>,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::ExternalRootSnapshot, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .external_root_snapshot(&project_path, &language_id, force.unwrap_or(false))
        .await
}

/// 列举外部根文件/目录（子任务 3/4）：门控命中后按项目目标环境列举。
///
/// 薄命令（红线 6）：绑定项目执行目标后调度 manager；`root_path` 必须在
/// 该项目该语言的注册表快照中 available（否则 InvalidInput，红线 8）。
#[tauri::command]
pub async fn lsp_list_external_root_files(
    project_path: String,
    language_id: String,
    root_path: String,
    subpath: Option<String>,
    max_depth: Option<u32>,
    // 是否按语言源码扩展名过滤：缺省 true（Quick Open 既有语义），
    // 文件树传 false 以显示库内全部文件。
    filter_extensions: Option<bool>,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::ExternalRootListing, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .list_external_root_files(
            &project_path,
            &language_id,
            &root_path,
            subpath.as_deref(),
            max_depth,
            filter_extensions.unwrap_or(true),
        )
        .await
}

/// 读归档根内的一个条目（JDK `src.zip` / Maven `-sources.jar` 源码）。
///
/// 薄命令（红线 6）：绑定项目执行目标后调度 manager。门控与列举同源
/// （`root_path` 必须命中该语言快照中 available 的归档根，红线 8）；条目落盘布局由
/// 插件声明（红线 15），因此返回的 `path` 与定义跳转打开的是同一文件身份。
#[tauri::command]
pub async fn lsp_read_external_archive_entry(
    project_path: String,
    language_id: String,
    root_path: String,
    entry: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::external_archive::ArchiveEntryContent, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .read_external_archive_entry(&project_path, &language_id, &root_path, &entry)
        .await
}

/// 下载一个二进制归档的源码包（IDEA 的 Download Sources）。
///
/// 薄命令（红线 6）：绑定项目执行目标后调度 manager。门控与归档列举同源
/// （`archive_path` 必须是注册根之下的可浏览归档文件，红线 8）；「源码在哪」由插件
/// 声明的下载实现回答（红线 15）。仅 Local（远程落盘属独立工作）。
#[tauri::command]
pub async fn lsp_download_archive_sources(
    project_path: String,
    language_id: String,
    archive_path: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::lsp::source_download::SourceDownloadOutcome, AppError> {
    bind_project_exec_target(&state, &project_path)?;
    state
        .lsp_manager
        .download_archive_sources(&project_path, &language_id, &archive_path)
        .await
}
