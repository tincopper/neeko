//! LSP 命令层单元测试。

use super::navigation::{
    enforce_raw_response_bytes, navigation_response, navigation_target_uris,
    preload_navigation_target,
};
use super::preauthorized::{
    is_jdt_class_uri, read_preauthorized_target, JDT_CLASS_FILE_CONTENTS_METHOD,
};
use super::transport::did_change_full_text;

#[test]
fn navigation_response_file_content_is_plain_text() {
    let resp = navigation_response(
        "textDocument/definition",
        serde_json::json!([{ "uri": "file:///repo/src/lib.rs" }]),
        Some(crate::common::types::FileContent {
            path: "/repo/src/lib.rs".into(),
            content: "pub fn target() {}\n".into(),
            size: 19,
            is_binary: false,
        }),
    )
    .expect("encode");
    assert_eq!(
        resp["fileContent"],
        serde_json::Value::String("pub fn target() {}\n".into()),
        "fileContent 必须是纯文本字符串而非 FileContent 对象（对象会让 CodeMirror 渲染崩溃）"
    );
    assert_eq!(
        resp["lspResult"],
        serde_json::json!([{ "uri": "file:///repo/src/lib.rs" }])
    );
}

#[test]
fn navigation_response_without_target_is_null() {
    let resp = navigation_response("textDocument/definition", serde_json::json!([]), None)
        .expect("encode");
    assert!(
        resp["fileContent"].is_null(),
        "无预读目标时 fileContent 必须为 null 而非缺失或对象"
    );
    assert_eq!(resp["lspResult"], serde_json::json!([]));
}

/// 跳转目标 uri 的归一：`Location` / `LocationLink` 两种形态都要记账（否则项目外
/// 实现目标读不到 = 静默失败），单对象 / 数组 / `null` 三种容器形态都要收。
#[test]
fn navigation_target_uris_cover_location_and_location_link_shapes() {
    let range = serde_json::json!({
        "start": { "line": 0, "character": 0 },
        "end": { "line": 0, "character": 6 },
    });
    let locations = serde_json::json!([
        { "uri": "file:///deps/a.go", "range": range },
        {
            "targetUri": "file:///deps/b.go",
            "targetRange": range,
            "targetSelectionRange": range,
        }
    ]);
    assert_eq!(
        navigation_target_uris(&locations),
        vec!["file:///deps/a.go", "file:///deps/b.go"]
    );

    // 单个 Location（规范允许非数组）与空结果。
    assert_eq!(
        navigation_target_uris(&serde_json::json!({
            "uri": "file:///deps/one.go",
            "range": range,
        })),
        vec!["file:///deps/one.go"]
    );
    assert!(navigation_target_uris(&serde_json::json!(null)).is_empty());
    assert!(navigation_target_uris(&serde_json::json!([])).is_empty());
}

/// jdt:// 虚拟目标不得被当成路径读盘（无谓错误日志），且无目标时直接 `None`。
#[tokio::test]
async fn preload_navigation_target_skips_jdt_and_empty_results() {
    let jdt = serde_json::json!([{
        "uri": "jdt://contents/java.base/java.lang/String.class?=p1/=src/Main.java",
        "range": {
            "start": { "line": 0, "character": 0 },
            "end": { "line": 0, "character": 6 },
        }
    }]);
    let local = crate::common::executor::factory::ExecTarget::Local;
    assert!(preload_navigation_target(&jdt, &local).await.is_none());
    assert!(preload_navigation_target(&serde_json::json!([]), &local)
        .await
        .is_none());
}

/// 红线 4：跳转响应经**共享出口**过字节预算 —— definition 与 implementation 同一道门，
/// 新增跳转方法不可能绕开（与 `lsp_transport` 的 `transport_response` 同构）。
#[test]
fn navigation_response_rejects_payloads_over_the_ipc_budget() {
    let huge = serde_json::json!([{
        "uri": format!("file:///{}", "x".repeat(2 * 1024 * 1024)),
    }]);
    let err = navigation_response("textDocument/implementation", huge, None)
        .expect_err("超过 2 MiB 必须明确失败，而不是截断后返回半个结果");
    assert!(
        err.to_string().contains("IPC budget"),
        "错误文案必须点明预算（实际：{err}）"
    );
}

/// 原样转发的 references 响应同样过红线 4 字节预算（超限直接失败、不截断）。
#[test]
fn raw_response_bytes_gate_rejects_payloads_over_the_ipc_budget() {
    let huge = serde_json::json!([{
        "uri": format!("file:///{}", "x".repeat(2 * 1024 * 1024)),
    }]);
    let err = enforce_raw_response_bytes("textDocument/references", &huge)
        .expect_err("超过 2 MiB 必须失败");
    assert!(err.to_string().contains("IPC budget"));

    let ok = serde_json::json!([]);
    enforce_raw_response_bytes("textDocument/references", &ok).expect("空响应放行");
}

/// 授权命中 → 可读（PRD AC 的另一侧；只钉「未命中被拒」等于只验了一半）。
/// 同一用例里先拒后放，顺序本身就是语义：记账是唯一的放行凭据。
#[tokio::test]
async fn preauthorized_target_is_readable_only_after_recording() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("impl.rs");
    std::fs::write(&path, "fn greet() {}\n").expect("write fixture");
    let uri = format!("file://{}", path.display());

    let manager = crate::lsp::manager::LspManager::new_default();

    match read_preauthorized_target(&manager, "/p", "rust", &uri).await {
        Ok(_) => panic!("未记账的 uri 必须被拒"),
        Err(err) => assert!(
            err.to_string().contains("pre-authorized"),
            "拒绝文案必须说明授权语义（实际：{err}）"
        ),
    }

    manager.record_navigation_targets("/p", "rust", std::slice::from_ref(&uri));
    let content = read_preauthorized_target(&manager, "/p", "rust", &uri)
        .await
        .expect("记账后项目外目标必须可读");
    assert_eq!(content.content, "fn greet() {}\n");
}

#[test]
fn jdt_class_uri_gate_requires_full_jdt_scheme() {
    // jdtls definition 目标（JDK / 依赖符号）的典型形态
    assert!(is_jdt_class_uri(
        "jdt://contents/java.base/java.lang/System.class?=p1/=src/Main.java"
    ));
    // file:// 与裸路径不是类文件 uri，必须走常规预读/预授权通道
    assert!(!is_jdt_class_uri("file:///repo/src/lib.rs"));
    assert!(!is_jdt_class_uri("/repo/src/lib.rs"));
    assert!(!is_jdt_class_uri(""));
    // 少一杠的近似 scheme 不匹配（门控只认完整 jdt:// 前缀）
    assert!(!is_jdt_class_uri("jdt:/contents/java.base/System.class"));
}

/// 全量同步：`contentChanges` 无 `range` ⇒ 文本可信（登记表可以替换）。
#[test]
fn did_change_full_text_detects_full_sync() {
    let params = serde_json::json!({
        "textDocument": { "uri": "file:///a.rs", "version": 2 },
        "contentChanges": [{ "text": "fn main() {}\n" }],
    });
    assert_eq!(did_change_full_text(&params), Some("fn main() {}\n"));
}

/// 增量同步（带 `range`）：后端重建不出全文 ⇒ `None`（只推版本，不伪造文本）。
#[test]
fn did_change_full_text_is_none_for_incremental() {
    let params = serde_json::json!({
        "textDocument": { "uri": "file:///a.rs", "version": 3 },
        "contentChanges": [{
            "range": {
                "start": { "line": 0, "character": 3 },
                "end": { "line": 0, "character": 6 },
            },
            "text": "foo",
        }],
    });
    assert_eq!(did_change_full_text(&params), None);

    // 混合（一条有 range、一条无）：整体按增量处理 —— 只推版本。
    let mixed = serde_json::json!({
        "contentChanges": [
            { "range": { "start": {}, "end": {} }, "text": "x" },
            { "text": "y" },
        ],
    });
    assert_eq!(did_change_full_text(&mixed), None);
}

/// 畸形 / 空载荷不得被当成「全文为空」：返回 `None`（文本保持旧值）。
#[test]
fn did_change_full_text_is_none_for_malformed_payloads() {
    assert_eq!(did_change_full_text(&serde_json::json!({})), None);
    assert_eq!(
        did_change_full_text(&serde_json::json!({ "contentChanges": [] })),
        None
    );
    assert_eq!(
        did_change_full_text(&serde_json::json!({ "contentChanges": [{ "rangeLength": 1 }] })),
        None
    );
    assert_eq!(
        did_change_full_text(&serde_json::json!({ "contentChanges": "nope" })),
        None
    );
}

#[test]
fn jdt_class_file_contents_method_name() {
    assert_eq!(
        JDT_CLASS_FILE_CONTENTS_METHOD, "java/classFileContents",
        "服务端路由的类内容请求是 java/classFileContents（JDTLanguageServer 字符串表实测）"
    );
}
