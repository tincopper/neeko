//! LSP 跳转、引用、工作区符号与导航能力查询命令。

use serde_json::Value;
use tauri::State;

use crate::lsp::symbol::UnifiedLocation;
use crate::lsp::types::enforce_response_bytes;
use crate::AppError;
use crate::AppStateWrapper;

use super::preauthorized::is_jdt_class_uri;
use super::session::ensure_session_async;

/// Optimized go-to-definition: returns the LSP result plus preloaded target file content
/// so the frontend avoids a second `readFileContent` IPC round trip.
///
/// `probe` distinguishes best-effort decoration lookups (the Cmd/Ctrl+hover
/// link-highlight) from explicit user jumps: probes are single-flight among
/// themselves but can never cancel a real jump.
#[tauri::command]
pub async fn lsp_go_to_definition(
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
    probe: bool,
    state: State<'_, AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    let t0 = std::time::Instant::now();

    ensure_session_async(&state, &project_path, &language_id, Some(&uri)).await?;
    let t1 = t0.elapsed();
    log::info!("[perf] lsp_go_to_definition: session ready in {:?}", t1);

    // 代开统一走唯一入口（见 `document_open`）：jdt:// 虚拟文档自动跳过，已登记则 no-op。
    crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, &uri)
        .await;

    let params = serde_json::json!({
        "textDocument": { "uri": &uri },
        "position": { "line": line, "character": character },
    });

    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "textDocument/definition",
            params,
            probe,
        )
        .await?;
    let t2 = t0.elapsed();
    log::info!(
        "[perf] lsp_go_to_definition: LSP responded in {:?} (request took {:?})",
        t2,
        t2 - t1,
    );

    // 记录全部目标 uri 为预授权（供 lsp_read_preauthorized_file 读取项目外目标）
    state.lsp_manager.record_navigation_targets(
        &project_path,
        &language_id,
        &navigation_target_uris(&lsp_result),
    );

    let preload_target = state
        .lsp_manager
        .project_exec_target(&project_path)
        .unwrap_or(crate::common::executor::factory::ExecTarget::Local);
    let file_content = preload_navigation_target(&lsp_result, &preload_target).await;
    let t3 = t0.elapsed();
    log::info!(
        "[perf] lsp_go_to_definition: total {:?} (file read {:?})",
        t3,
        t3 - t2,
    );

    // fileContent 契约为纯文本（string | null）：组装逻辑抽为纯函数，契约由单元测试锁定
    navigation_response("textDocument/definition", lsp_result, file_content)
}

/// Go to the implementations of the symbol at a position
/// (`textDocument/implementation`) — the forward half of interface ↔ implementation.
///
/// 与 [`lsp_go_to_definition`] 共用同一条收尾路径（`UnifiedLocation` 归一 → preauth 记账 →
/// 首个目标内容预读），但**没有** `probe` 分支与「无结果时 hover 兜底」：本命令只由用户的
/// 显式跳转触发（键位 / 命令面板），一次查询就是一次用户意图。
///
/// 为什么必须是独立命令而不是前端直接 `lsp_request`：通用请求通道**不记账** preauth，
/// 项目外的实现目标（依赖源码 / `jdt://` 虚拟 uri）会被路径校验静默拒绝（红线 8）。
#[tauri::command]
pub async fn lsp_go_to_implementation(
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
    state: State<'_, AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    ensure_session_async(&state, &project_path, &language_id, Some(&uri)).await?;

    // 代开统一走唯一入口（见 `document_open`）：jdt:// 虚拟文档自动跳过，已登记则 no-op。
    crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, &uri)
        .await;

    let params = serde_json::json!({
        "textDocument": { "uri": &uri },
        "position": { "line": line, "character": character },
    });
    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "textDocument/implementation",
            params,
            false,
        )
        .await?;

    state.lsp_manager.record_navigation_targets(
        &project_path,
        &language_id,
        &navigation_target_uris(&lsp_result),
    );

    let preload_target = state
        .lsp_manager
        .project_exec_target(&project_path)
        .unwrap_or(crate::common::executor::factory::ExecTarget::Local);
    let file_content = preload_navigation_target(&lsp_result, &preload_target).await;
    navigation_response("textDocument/implementation", lsp_result, file_content)
}

/// Search workspace symbols (`workspace/symbol`) and pre-authorize every locatable target.
///
/// 为什么必须是专用命令：通用 `lsp_request` 不记账 preauth（lsp-domain.md 契约 2），
/// 外部结果（标准库 / 依赖源码 / `jdt://`）点击后会被路径校验拒绝。本命令与
/// definition / implementation / references 同族：发请求后把**响应实际给出的**目标 URI
/// 记账，项目外结果才可读。
///
/// 返回 `{ symbols, truncated }`：只含可定位（有 uri + range）的符号，且不同 URI 数
/// 不超过 preauth 每会话容量（64），使 palette 中可见项仍可打开。无 range 的
/// `WorkspaceSymbol` 不是可跳转目标（未声明 `workspace.symbol.resolveSupport`），跳过。
#[tauri::command]
pub async fn lsp_workspace_symbols(
    project_path: String,
    language_id: String,
    query: String,
    state: State<'_, AppStateWrapper>,
) -> Result<Value, AppError> {
    let trimmed = crate::lsp::workspace_symbol::normalize_query(&query)
        .map_err(|reason| AppError::InvalidInput(reason.to_string()))?;

    // 只有 { query }，没有 textDocument/uri：不代开任何文档（workspace/symbol 是工作区级）。
    ensure_session_async(&state, &project_path, &language_id, None).await?;

    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "workspace/symbol",
            serde_json::json!({ "query": trimmed }),
            false,
        )
        .await?;

    // 红线 4：先对**原始**响应量长（超限 fail closed），再做可控筛选 —— 筛选不是截断。
    enforce_raw_response_bytes("workspace/symbol", &lsp_result)?;

    let extracted = crate::lsp::workspace_symbol::extract_workspace_symbols(&lsp_result);
    // 只记账返回结果中实际出现的不同 URI（≤ MAX_WORKSPACE_SYMBOL_URIS，与 preauth FIFO 容量一致）。
    // 判据单点在 `ExtractedWorkspaceSymbols::distinct_uris`，命令层不另写一份去重。
    let uris = extracted.distinct_uris();
    state
        .lsp_manager
        .record_navigation_targets(&project_path, &language_id, &uris);

    let response = serde_json::json!({
        "symbols": extracted.symbols,
        "truncated": extracted.truncated,
    });
    let bytes = serde_json::to_vec(&response).map_or(usize::MAX, |encoded| encoded.len());
    enforce_response_bytes("workspace/symbol", bytes)?;
    Ok(response)
}

/// Go to the references of the symbol at a position (`textDocument/references`).
///
/// 与 definition / implementation 同构的专用跳转命令：发请求后把响应中全部目标 uri
/// 记入 preauth（`navigation_target_uris` 同款归一），项目外引用（标准库/依赖源码）
/// 才可被 `lsp_read_preauthorized_file` 读取（Find Usages / References Peek 打开外部条目）。
/// 通用 `lsp_request` 仍不记账（lsp-domain.md 契约 2 不变）。
#[tauri::command]
pub async fn lsp_find_references(
    project_path: String,
    language_id: String,
    uri: String,
    line: u32,
    character: u32,
    state: State<'_, AppStateWrapper>,
) -> Result<serde_json::Value, AppError> {
    ensure_session_async(&state, &project_path, &language_id, Some(&uri)).await?;

    // 代开统一走唯一入口（见 `document_open`）：jdt:// 虚拟文档自动跳过，已登记则 no-op。
    crate::lsp::document_open::ensure_document_open(&state, &project_path, &language_id, &uri)
        .await;

    let params = serde_json::json!({
        "textDocument": { "uri": &uri },
        "position": { "line": line, "character": character },
        "context": { "includeDeclaration": true },
    });
    let lsp_result = state
        .lsp_manager
        .send_request_async(
            &project_path,
            &language_id,
            "textDocument/references",
            params,
            false,
        )
        .await?;

    // 与 definition / implementation 同一张 preauth 表：引用结果同样可能落在项目外。
    state.lsp_manager.record_navigation_targets(
        &project_path,
        &language_id,
        &navigation_target_uris(&lsp_result),
    );
    // 原样转发服务器响应也必须过红线 4 的字节预算（lsp-domain.md §7.9）。
    enforce_raw_response_bytes("textDocument/references", &lsp_result)?;
    Ok(lsp_result)
}

/// 服务器自述的导航能力（布尔投影，供前端门控 gutter / 层次视图）。
///
/// 无会话 / 缺字段 → `{ implementation: false, typeHierarchy: false }`，**不报错**：
/// 「不可用」是门控语义，不是失败。只读会话缓存，不唤醒 / 不重启服务器。
#[tauri::command]
pub fn lsp_server_capabilities(
    project_path: String,
    language_id: String,
    state: State<AppStateWrapper>,
) -> Result<crate::lsp::types::LspServerNavigationCapabilities, AppError> {
    Ok(state
        .lsp_manager
        .navigation_capabilities(&project_path, &language_id))
}

/// 跳转类响应（definition / implementation）的目标 uri 列表 —— preauth 记账的输入。
///
/// 两种跳转共用 `UnifiedLocation` 归一（`Location` / `LocationLink` 两种形态），因此
/// 新增跳转方法时不需要再写一份解析。去重 / 自身过滤是**前端语义层**的事（"接口"与
/// "实现"的关系判定），这里只报事实。
pub(super) fn navigation_target_uris(lsp_result: &Value) -> Vec<String> {
    UnifiedLocation::from_definition_response(lsp_result)
        .into_iter()
        .map(|loc| loc.uri)
        .collect()
}

/// 预读首个跳转目标的文件内容（definition / implementation 共用）。
///
/// `target` 是项目执行环境（Local / WSL / SSH）：预读与代开必须与项目同环境，
/// 否则远程项目的外部目标会在本机盘上落空（调用方经 `project_exec_target` 解析）。
pub(super) async fn preload_navigation_target(
    lsp_result: &Value,
    target: &crate::common::executor::factory::ExecTarget,
) -> Option<crate::common::types::FileContent> {
    let target_uri = UnifiedLocation::first_target_uri(lsp_result)?;
    // jdt:// 是 jdtls 的类文件虚拟 uri（JDK/依赖符号），不是文件路径——
    // 预读短路，避免把 uri 当路径读盘产生无谓错误日志；内容改由
    // `lsp_read_class_file_contents`（java/classFileContents）按需获取。
    if is_jdt_class_uri(&target_uri) {
        return None;
    }
    crate::common::file::reader::read_file(
        crate::common::file::reader::FileAccessScope::Trusted,
        crate::common::file::reader::FileReadRequest {
            address: crate::common::file::reader::FileAddress::absolute(
                target.clone(),
                target_uri.strip_prefix("file://").unwrap_or(&target_uri),
            ),
            // 预读内容随响应返回，512KB 对齐前端只读查看上限
            max_bytes: Some(crate::common::file::reader::MAX_EDITABLE_FILE_BYTES),
            oversize: crate::common::file::reader::OversizePolicy::Reject,
            detect_binary: false,
        },
    )
    .await
    .ok()
}

/// Assemble a navigation (definition / implementation) IPC response (pure, unit-testable).
///
/// `fileContent` 契约必须为纯文本（`string | null`）：前端 `lspApi.ts` 按此声明
/// 类型并直供 CodeMirror doc —— 整个 `FileContent` 对象误传会令 react-codemirror
/// 渲染崩溃。该契约由文件底部单元测试锁定。
///
/// 两种跳转共用**唯一出口**，红线 4 的字节预算也挂在这里：新增跳转方法时不可能
/// 绕开它（与 `lsp_transport` 的 `transport_response` 同构）。
/// 原样转发服务器响应的字节预算门（红线 4）：序列化后量长，超限直接失败不截断。
pub(super) fn enforce_raw_response_bytes(method: &str, value: &Value) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(value).map_or(usize::MAX, |encoded| encoded.len());
    enforce_response_bytes(method, bytes)
}

pub(super) fn navigation_response(
    method: &str,
    lsp_result: Value,
    file_content: Option<crate::common::types::FileContent>,
) -> Result<Value, AppError> {
    let response = serde_json::json!({
        "lspResult": lsp_result,
        "fileContent": file_content.map(|f| f.content),
    });
    // `Value` 的序列化不会失败；万一失败按超限处理（fail closed），绝不静默放行。
    let bytes = serde_json::to_vec(&response).map_or(usize::MAX, |encoded| encoded.len());
    enforce_response_bytes(method, bytes)?;
    Ok(response)
}
