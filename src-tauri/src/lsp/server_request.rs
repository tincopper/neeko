//! Handling of server → client LSP requests.
//!
//! Language servers (especially gopls) send requests that the client must

#![allow(clippy::unwrap_used, clippy::expect_used)]
//! answer. Silently ignoring them can stall the server (e.g. gopls waits on
//! `window/workDoneProgress/create` and never answers hover/definition).

use lsp_server::{ErrorCode, Request, Response};
use serde_json::{json, Value};

use super::transport::LspTransport;

/// 回答服务端请求所需的会话侧上下文。
///
/// 之所以收成一个结构：`respond_to_server_request` 要保持"每个请求必定被应答"
/// 这一不变量在**一个**可脱离 Tauri 运行时测试的纯单元里（transport 是 trait，
/// 测试传桩即可）。把 forwarding 挪到 instance.rs 会把这份不变量拆散到 reader 线程里。
#[derive(Clone, Copy)]
pub struct ServerRequestCtx<'a> {
    /// 工作区根 URI（`workspace/workspaceFolders` 用）。
    pub workspace_folder_uri: Option<&'a str>,
    /// 会话所属项目路径（事件名拼接用）。
    pub project_path: &'a str,
    /// 语言 ID（前端按语言分流用）。
    pub language_id: &'a str,
    /// 转发面 —— 只有它碰 Tauri 运行时。
    pub transport: &'a dyn LspTransport,
    /// 该会话的**生效设置**（三层合并结果）。
    ///
    /// `workspace/configuration` 的唯一数据源（红线 14：声明即契约）。
    pub settings: &'a crate::lsp::settings_model::SettingsModel,
}

/// Build a client Response for a server-initiated LSP request.
///
/// Always returns a Response — never drop a request without answering.
#[must_use]
pub fn respond_to_server_request(req: &Request, ctx: &ServerRequestCtx<'_>) -> Response {
    match req.method.as_str() {
        "window/workDoneProgress/create" => Response::new_ok(req.id.clone(), Value::Null),
        "client/registerCapability" | "client/unregisterCapability" => {
            Response::new_ok(req.id.clone(), Value::Null)
        }
        "workspace/configuration" => {
            // 红线 14：声明了 `workspace.configuration: true` 就必须**真答**。
            //
            // 取值语义全在 [`crate::lsp::settings_model`]：三层合并 + 按点分 section 下钻。
            // 关键一点：取不到 ⇒ `null`，**不得** `{}` —— 空对象会被服务器当成
            // 「用户显式设为空」，覆盖它自己的默认值（jdtls 的
            // `Preferences.updateFrom` 就是按 map 键存在与否判定的）。
            let items = req
                .params
                .get("items")
                .and_then(|i| i.as_array())
                .cloned()
                .unwrap_or_default();
            Response::new_ok(
                req.id.clone(),
                crate::lsp::settings_model::configuration_response(ctx.settings, &items),
            )
        }
        // 服务端请客户端落一个 WorkspaceEdit（典型来源：codeAction 的 command 执行后、
        // 或 source.organizeImports）。转发给前端编辑，**不能**回 MethodNotFound ——
        // 那是"功能缺失"而非"不支持"，且会让部分服务器停在这一步。
        //
        // 回执用乐观 `applied: true`：`push_apply_edit` 返回 `()`，感知不到 emit 是否
        // 成功，而"等前端 ack"需要新命令 + 关联 id + 超时，一旦前端不应答就会重演
        // 「服务端卡住」——正是本模块存在的理由。代价是极端情况下 applied 为真而编辑
        // 未落地（静默无操作），优于整个会话停滞。
        "workspace/applyEdit" => {
            let edit = req.params.get("edit").cloned().unwrap_or(Value::Null);
            ctx.transport
                .push_apply_edit(ctx.project_path, ctx.language_id, &edit);
            Response::new_ok(req.id.clone(), json!({ "applied": true }))
        }
        "workspace/workspaceFolders" => {
            let folders = ctx
                .workspace_folder_uri
                .map(|uri| {
                    json!([{
                        "uri": uri,
                        "name": folder_name_from_uri(uri),
                    }])
                })
                .unwrap_or(Value::Null);
            Response::new_ok(req.id.clone(), folders)
        }
        "window/showMessageRequest" => {
            // No UI action — accept default (null = dismissed).
            Response::new_ok(req.id.clone(), Value::Null)
        }
        _ => Response::new_err(
            req.id.clone(),
            ErrorCode::MethodNotFound as i32,
            format!("Method not found: {}", req.method),
        ),
    }
}

fn folder_name_from_uri(uri: &str) -> String {
    let path = uri.strip_prefix("file://").unwrap_or(uri);
    let trimmed = path.trim_end_matches('/');
    trimmed
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("workspace")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use lsp_server::RequestId;
    use parking_lot::Mutex;
    use serde_json::json;

    fn req(method: &str, params: Value) -> Request {
        Request {
            id: RequestId::from(1i32),
            method: method.to_string(),
            params,
        }
    }

    /// 只捕获 `push_apply_edit` 的桩（其余走 trait 默认空实现）。
    /// `LspTransport: Send + Sync`，故用 `parking_lot::Mutex`（与 `RecordingTransport` 同款）。
    #[derive(Default)]
    struct CapturingTransport {
        apply_edits: Mutex<Vec<Value>>,
    }

    impl CapturingTransport {
        fn take_apply_edits(&self) -> Vec<Value> {
            self.apply_edits.lock().clone()
        }
    }

    impl LspTransport for CapturingTransport {
        fn push_diagnostics(&self, _: &str, _: &str, _: Value, _: Option<i64>) {}
        fn push_apply_edit(&self, _project_path: &str, _language_id: &str, edit: &Value) {
            self.apply_edits.lock().push(edit.clone());
        }
    }

    fn ctx<'a>(
        transport: &'a dyn LspTransport,
        workspace_folder_uri: Option<&'a str>,
    ) -> ServerRequestCtx<'a> {
        ServerRequestCtx {
            workspace_folder_uri,
            project_path: "/proj",
            language_id: "go",
            transport,
            settings: &EMPTY_SETTINGS,
        }
    }

    /// 测试默认：三层皆空 ⇒ 所有 section 都取不到 ⇒ 应答全是 `null`。
    static EMPTY_SETTINGS: std::sync::LazyLock<crate::lsp::settings_model::SettingsModel> =
        std::sync::LazyLock::new(crate::lsp::settings_model::SettingsModel::default);

    #[test]
    fn should_return_null_ok_when_work_done_progress_create() {
        let t = CapturingTransport::default();
        let r = req("window/workDoneProgress/create", json!({"token": "t1"}));
        let resp = respond_to_server_request(&r, &ctx(&t, None));

        assert_eq!(resp.id, RequestId::from(1i32));
        assert!(resp.error.is_none());
        assert_eq!(resp.result, Some(Value::Null));
    }

    #[test]
    fn should_return_method_not_found_when_unknown_server_request() {
        let t = CapturingTransport::default();
        let r = req("foo/bar", json!({}));
        let resp = respond_to_server_request(&r, &ctx(&t, None));

        assert!(resp.result.is_none());
        let err = resp.error.expect("expected MethodNotFound error");
        assert_eq!(err.code, ErrorCode::MethodNotFound as i32);
        assert!(err.message.contains("foo/bar"));
    }

    #[test]
    fn should_forward_apply_edit_to_transport_and_reply_applied_true() {
        let t = CapturingTransport::default();
        let edit = json!({
            "changes": {
                "file:///proj/main.go": [{
                    "range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 0}},
                    "newText": "import \"fmt\"\n"
                }]
            }
        });
        let r = req(
            "workspace/applyEdit",
            json!({"label": "Add import", "edit": edit.clone()}),
        );

        let resp = respond_to_server_request(&r, &ctx(&t, None));

        // ① 必须应答（否则服务端停在这一步）
        assert!(resp.error.is_none());
        assert_eq!(resp.result, Some(json!({ "applied": true })));
        // ② 原始 WorkspaceEdit 原样转发
        let forwarded = t.take_apply_edits();
        assert_eq!(forwarded.len(), 1);
        assert_eq!(forwarded[0], edit);
    }

    #[test]
    fn should_reply_applied_true_even_when_edit_missing() {
        // 畸形请求也要应答：宁可"编辑为空"也不能不回
        let t = CapturingTransport::default();
        let r = req("workspace/applyEdit", json!({}));

        let resp = respond_to_server_request(&r, &ctx(&t, None));

        assert!(resp.error.is_none());
        assert_eq!(resp.result, Some(json!({ "applied": true })));
        assert_eq!(t.take_apply_edits(), vec![Value::Null]);
    }

    /// AC2：空设置模型下每个 section 都取不到 ⇒ 应答全是 `null`。
    ///
    /// **不能回 `{}`**：空对象会被服务器当成「用户显式设为空」，覆盖它自己的默认值
    ///（jdtls 的 `Preferences.updateFrom` 按 map 键存在与否判定）。
    #[test]
    fn workspace_configuration_answers_null_for_unknown_sections() {
        let t = CapturingTransport::default();
        let r = req(
            "workspace/configuration",
            json!({"items": [{"section": "gopls"}, {"section": "go"}]}),
        );
        let resp = respond_to_server_request(&r, &ctx(&t, None));

        assert!(resp.error.is_none());
        let result = resp.result.expect("ok result");
        let arr = result.as_array().expect("array of configs");
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0], Value::Null);
        assert_eq!(arr[1], Value::Null);
    }

    /// AC2（真实消费点）：已知 section 必须回**生效值**，而不是桩的 `{}`。
    ///
    /// 这是红线 14 的正向证据 —— `workspace.configuration: true` 的声明只有在
    /// 这条路径真的答出用户设置时才成立。
    #[test]
    fn workspace_configuration_answers_effective_values_for_known_sections() {
        let t = CapturingTransport::default();
        let settings = crate::lsp::settings_model::SettingsModel {
            plugin_default: json!({
                "java": {
                    "format": { "tabSize": 4 },
                    "references": { "includeDecompiledSources": false }
                }
            }),
            ..crate::lsp::settings_model::SettingsModel::default()
        };
        let r = req(
            "workspace/configuration",
            json!({"items": [
                {"section": "java.format.tabSize", "scopeUri": "file:///proj"},
                {"section": "java.references.includeDecompiledSources"},
                {"section": "java.unknown"}
            ]}),
        );
        let ctx = ServerRequestCtx {
            workspace_folder_uri: None,
            project_path: "/proj",
            language_id: "java",
            transport: &t,
            settings: &settings,
        };
        let resp = respond_to_server_request(&r, &ctx);

        assert!(resp.error.is_none());
        let arr = resp.result.expect("ok result");
        assert_eq!(arr, json!([4, false, null]));
    }

    #[test]
    fn should_return_null_ok_when_register_capability() {
        let t = CapturingTransport::default();
        let r = req("client/registerCapability", json!({"registrations": []}));
        let resp = respond_to_server_request(&r, &ctx(&t, None));

        assert!(resp.error.is_none());
        assert_eq!(resp.result, Some(Value::Null));
    }

    #[test]
    fn should_return_workspace_folder_when_uri_provided() {
        let t = CapturingTransport::default();
        let r = req("workspace/workspaceFolders", json!(null));
        let resp = respond_to_server_request(
            &r,
            &ctx(&t, Some("file:///Users/tomgs/workspaces/go_space/codeant")),
        );

        assert!(resp.error.is_none());
        let result = resp.result.expect("ok result");
        assert_eq!(
            result,
            json!([{
                "uri": "file:///Users/tomgs/workspaces/go_space/codeant",
                "name": "codeant",
            }])
        );
    }

    #[test]
    fn should_return_null_workspace_folders_when_no_uri() {
        let t = CapturingTransport::default();
        let r = req("workspace/workspaceFolders", json!(null));
        let resp = respond_to_server_request(&r, &ctx(&t, None));

        assert!(resp.error.is_none());
        assert_eq!(resp.result, Some(Value::Null));
    }
}
