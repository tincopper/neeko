//! DAP 会话查询与响应投影：线程解析、控制、栈 / 源码 / 变量。

use serde_json::{json, Value};

use super::super::types::{ControlAction, StackFrameDto, VariableDto, MAX_SOURCE_BYTES};
use super::core::DapSession;
use crate::AppError;

impl DapSession {
    async fn resolve_thread_id(&self) -> i64 {
        let last = *self.last_thread_id.lock().await;
        let Ok(body) = self.client.request("threads", json!({})).await else {
            return last;
        };
        let Some(arr) = body.get("threads").and_then(|t| t.as_array()) else {
            return last;
        };

        let pick = |t: &Value| -> Option<(i64, String)> {
            let id = t.get("id").and_then(|i| i.as_i64())?;
            let name = t
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .to_string();
            if name.eq_ignore_ascii_case("Dummy") {
                return None;
            }
            Some((id, name))
        };

        for t in arr {
            if let Some((id, _)) = pick(t) {
                if id == last {
                    return id;
                }
            }
        }
        for t in arr {
            if let Some((id, name)) = pick(t) {
                if name.starts_with('*') {
                    *self.last_thread_id.lock().await = id;
                    return id;
                }
            }
        }
        for t in arr {
            if let Some((id, _)) = pick(t) {
                *self.last_thread_id.lock().await = id;
                return id;
            }
        }
        last
    }

    /// Send a debug control action (continue, next, stepIn, etc.) to the adapter.
    pub async fn control(&self, action: &str) -> Result<(), AppError> {
        let action = ControlAction::parse(action)?;
        let thread_id = self.resolve_thread_id().await;
        self.client
            .request(action.dap_command(), json!({ "threadId": thread_id }))
            .await?;
        Ok(())
    }

    /// Fetch the current thread's stack trace from the adapter.
    pub async fn stack_trace(&self) -> Result<Vec<StackFrameDto>, AppError> {
        let thread_id = self.resolve_thread_id().await;
        let body = self
            .client
            .request(
                "stackTrace",
                json!({ "threadId": thread_id, "startFrame": 0, "levels": 32 }),
            )
            .await?;
        Ok(parse_stack_frames(&body))
    }

    /// 按 `sourceReference` 取回虚拟源码内容（DAP `source` 请求）。
    ///
    /// 适配器不落盘源码时（远程调试 / 被调试进程侧提供源码）只有引用可用。
    /// 超过 [`MAX_SOURCE_BYTES`] 一律拒绝而不是截断：截断的源码会静默误导定位，
    /// 且守住 IPC 单次返回上限。
    pub async fn source_content(&self, source_reference: i64) -> Result<String, AppError> {
        if source_reference <= 0 {
            return Err(AppError::InvalidInput(
                "sourceReference must be a positive integer".into(),
            ));
        }
        let body = self
            .client
            .request("source", json!({ "sourceReference": source_reference }))
            .await?;
        parse_source_content(&body)
    }

    /// Fetch variables for a given `variablesReference`.
    ///
    /// Used to lazily expand child variables of a container reported by a
    /// previous `scopes`/`variables` response.
    pub async fn variables_by_reference(
        &self,
        reference: i64,
    ) -> Result<Vec<VariableDto>, AppError> {
        if reference <= 0 {
            return Ok(Vec::new());
        }
        let vbody = self
            .client
            .request("variables", json!({ "variablesReference": reference }))
            .await?;
        Ok(parse_variable_list(&vbody))
    }

    /// Fetch scopes and variables for a given stack frame.
    pub async fn scopes_variables(&self, frame_id: i64) -> Result<Vec<VariableDto>, AppError> {
        let scopes_body = self
            .client
            .request("scopes", json!({ "frameId": frame_id }))
            .await?;
        let mut vars = Vec::new();
        if let Some(scopes) = scopes_body.get("scopes").and_then(|s| s.as_array()) {
            for scope in scopes.iter().take(2) {
                let reference = scope
                    .get("variablesReference")
                    .and_then(|r| r.as_i64())
                    .unwrap_or(0);
                if reference <= 0 {
                    continue;
                }
                let vbody = self
                    .client
                    .request("variables", json!({ "variablesReference": reference }))
                    .await?;
                vars.extend(parse_variable_list(&vbody));
            }
        }
        Ok(vars)
    }

    /// Evaluate an expression in the current debug context.
    pub async fn evaluate(
        &self,
        expression: &str,
        frame_id: Option<i64>,
    ) -> Result<String, AppError> {
        let mut args = json!({
            "expression": expression,
            "context": "repl",
        });
        if let Some(fid) = frame_id {
            if let Some(obj) = args.as_object_mut() {
                obj.insert("frameId".into(), json!(fid));
            }
        }
        let body = self.client.request("evaluate", args).await?;
        Ok(body
            .get("result")
            .and_then(|r| r.as_str())
            .unwrap_or("")
            .to_string())
    }
}

/// Parse a DAP `stackTrace` body into frames.
///
/// `source` 三字段（`path` / `name` / `sourceReference`）同源解析：`path` 是
/// 磁盘路径，`sourceReference > 0` 表示源码归适配器所有、需走 `source` 请求；
/// 二者可同时缺失（native 帧）。纯函数，便于单测。
pub(super) fn parse_stack_frames(body: &Value) -> Vec<StackFrameDto> {
    let Some(arr) = body.get("stackFrames").and_then(|s| s.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .map(|f| {
            let source = f.get("source");
            let text = |key: &str| {
                source
                    .and_then(|s| s.get(key))
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            };
            StackFrameDto {
                id: f.get("id").and_then(|i| i.as_i64()).unwrap_or(0),
                name: f
                    .get("name")
                    .and_then(|n| n.as_str())
                    .unwrap_or("?")
                    .to_string(),
                source_path: text("path"),
                line: f
                    .get("line")
                    .and_then(|l| l.as_u64())
                    .and_then(|l| u32::try_from(l).ok())
                    .unwrap_or(0),
                column: f
                    .get("column")
                    .and_then(|c| c.as_u64())
                    .and_then(|c| u32::try_from(c).ok())
                    .unwrap_or(0),
                source_name: text("name"),
                // 0 / 负数 / 缺失一律视为「无虚拟源码」。
                source_reference: source
                    .and_then(|s| s.get("sourceReference"))
                    .and_then(Value::as_i64)
                    .filter(|r| *r > 0),
            }
        })
        .collect()
}

/// 从 DAP `source` 响应体取内容并施加上限（纯函数，便于单测）。
///
/// 超限**拒绝而非截断**：截断的源码会静默误导定位；上限同时守住 IPC 返回红线。
pub(super) fn parse_source_content(body: &Value) -> Result<String, AppError> {
    let content = body
        .get("content")
        .and_then(|c| c.as_str())
        .unwrap_or_default();
    if content.len() as u64 > MAX_SOURCE_BYTES {
        return Err(AppError::Dap(format!(
            "source content exceeds the {MAX_SOURCE_BYTES} byte limit"
        )));
    }
    Ok(content.to_string())
}

/// Extract `variables` from a DAP `variables` response body.
fn parse_variable_list(body: &Value) -> Vec<VariableDto> {
    body.get("variables")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(VariableDto::from_dap_json).collect())
        .unwrap_or_default()
}
