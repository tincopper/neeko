//! LSP 预授权跳转目标（含 jdt:// 类文件）读取命令。

use serde_json::Value;
use tauri::State;

use crate::AppError;
use crate::AppStateWrapper;

/// jdtls 非标准类内容请求（`ClassfileContentHandler` 路由；`JDTLanguageServer`
/// 本体字符串表实测，`java/classContents` 不存在）。
pub(super) const JDT_CLASS_FILE_CONTENTS_METHOD: &str = "java/classFileContents";

/// 预授权跳转目标的读取（授权判定 + 寻址 + 读取）—— 命令体的可测部分。
///
/// 授权模型：uri 必须出现在该会话最近一次跳转响应中（`preauth` 表，definition 与
/// implementation 共用），前端无法伪造任意路径；读取前仍做 canonicalize + 大小上限防御。
pub(super) async fn read_preauthorized_target(
    manager: &crate::lsp::manager::LspManager,
    project_path: &str,
    language_id: &str,
    uri: &str,
) -> Result<crate::common::types::FileContent, AppError> {
    if !manager.is_preauthorized(project_path, language_id, uri) {
        log::debug!(
            "[preauth] deny project={} language={} uri={}",
            project_path,
            language_id,
            uri
        );
        return Err(AppError::InvalidInput(
            "uri is not a pre-authorized navigation target".to_string(),
        ));
    }

    let raw_path = uri.strip_prefix("file://").unwrap_or(uri).to_string();
    // 通道按项目执行环境分发（Local fs / WSL+Remote shell）——与文件读取
    // 统一核心一致，不再有本地-only 特例
    let target = manager
        .project_exec_target(project_path)
        .unwrap_or(crate::common::executor::factory::ExecTarget::Local);

    crate::common::file::reader::read_file(
        crate::common::file::reader::FileAccessScope::Trusted,
        crate::common::file::reader::FileReadRequest {
            address: crate::common::file::reader::FileAddress::absolute(target, raw_path),
            max_bytes: Some(crate::lsp::preauth::MAX_PREAUTH_READ_BYTES),
            oversize: crate::common::file::reader::OversizePolicy::Reject,
            detect_binary: false,
        },
    )
    .await
}

/// Read a file that was returned as a navigation target (definition /
/// implementation), even when it lives outside the project root (monorepo deps,
/// installed sources).
///
/// 授权与寻址在 [`read_preauthorized_target`]（可单测），本命令只做参数转发。
#[tauri::command]
pub async fn lsp_read_preauthorized_file(
    project_path: String,
    language_id: String,
    uri: String,
    state: State<'_, AppStateWrapper>,
) -> Result<crate::common::types::FileContent, AppError> {
    read_preauthorized_target(&state.lsp_manager, &project_path, &language_id, &uri).await
}

/// Whether a definition-target uri is a jdtls class-file uri (`jdt://…`).
///
/// jdtls reports JDK / dependency symbols as virtual `jdt://` class-file uris
/// instead of filesystem paths. Such uris must never be treated as paths —
/// their content is fetched on demand via the non-standard `java/classFileContents`
/// request (see [`lsp_read_class_file_contents`]). Pure so the gate is
/// unit-testable without session state.
#[must_use]
pub(super) fn is_jdt_class_uri(uri: &str) -> bool {
    uri.starts_with("jdt://")
}

/// Fetch jdtls class-file content (attached source or decompiled) for a
/// `jdt://` go-to-definition target.
///
/// 授权模型与 [`lsp_read_preauthorized_file`] 一致：uri 必须是 `jdt://` 类文件
/// uri，且出现在该会话最近一次跳转响应中（preauth 表），前端无法伪造
/// 任意 jdt uri。实现转发 jdtls 非标准请求 `java/classFileContents`
/// （`ClassfileContentHandler` 返回文件内容字符串）；命令体保持极薄——门控 +
/// 转发，协议细节归 manager/session。返回 `{"content": <string>}`；类文件是
/// 单个文本（远小于 2MB IPC 红线），无需分片。
#[tauri::command]
pub async fn lsp_read_class_file_contents(
    project_path: String,
    language_id: String,
    uri: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Value, AppError> {
    if !is_jdt_class_uri(&uri)
        || !state
            .lsp_manager
            .is_preauthorized(&project_path, &language_id, &uri)
    {
        log::debug!(
            "[preauth] deny jdt project={} language={} uri={}",
            project_path,
            language_id,
            uri
        );
        return Err(AppError::InvalidInput(
            "uri is not a pre-authorized jdt class-file target".to_string(),
        ));
    }

    let response = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            JDT_CLASS_FILE_CONTENTS_METHOD,
            serde_json::json!({ "uri": &uri }),
            false,
        )
        .await?;

    // jdtls 的 ClassfileContentHandler 响应为字符串（源码或反编译文本）；
    // null / 结构异常一律映射为 LSP 错误，前端按跳转失败提示。
    match response.as_str() {
        Some(content) => Ok(serde_json::json!({ "content": content })),
        None => Err(AppError::Lsp(format!(
            "jdtls returned no class-file content for {uri}"
        ))),
    }
}
