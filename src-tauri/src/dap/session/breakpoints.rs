//! DAP 会话断点装载与投影。

use std::collections::HashMap;

use serde_json::{json, Value};

use super::super::types::BreakpointSpec;
use super::core::DapSession;
use crate::AppError;

impl DapSession {
    pub(super) async fn apply_breakpoints(
        &self,
        breakpoints: &[BreakpointSpec],
        entry_function: Option<&str>,
    ) {
        for (path, lines) in group_breakpoints(breakpoints) {
            let source = json!({ "path": path });
            let bps: Vec<Value> = lines.iter().map(|l| json!({ "line": l })).collect();
            match self
                .client
                .request(
                    "setBreakpoints",
                    json!({ "source": source, "breakpoints": bps }),
                )
                .await
            {
                Ok(body) => {
                    let unresolved = unresolved_breakpoint_lines(&body);
                    if !unresolved.is_empty() {
                        log::warn!(
                            "[DAP] adapter did not resolve {} breakpoint(s) in {path}: lines {}",
                            unresolved.len(),
                            unresolved.join(", ")
                        );
                        // 同时落到 Debug Console（category=console → 前端按 sys 渲染）：
                        // 「断点没生效」若只在日志里，用户无从判断原因。
                        //
                        // 文案保持语言中立且**不臆测原因**：适配器未解析既可能是"该行没有
                        // 可执行代码"，也可能是"源码/类对不上"。历史文案举了 `fn main`（Delve
                        // 场景）并把 Java 的路径形态问题归因成"代码没编进去"，把用户引向错方向。
                        self.emit_output(
                            "console",
                            &format!(
                                "Breakpoint(s) not resolved by the adapter in {path}: lines {}. \
                                 The adapter found no executable code matching those lines — \
                                 check that the file belongs to the debugged program, that the \
                                 build is current, and that the source matches the running code.",
                                unresolved.join(", ")
                            ),
                        );
                    }
                }
                Err(e) => log::warn!("[DAP] setBreakpoints failed for {path}: {e}"),
            }
        }
        if let Some(func) = entry_function {
            if let Err(e) = self
                .client
                .request(
                    "setFunctionBreakpoints",
                    json!({ "breakpoints": [{ "name": func }] }),
                )
                .await
            {
                log::warn!("[DAP] setFunctionBreakpoints({func}) failed: {e}");
            } else {
                log::info!("[DAP] entry function breakpoint: {func}");
            }
        } else {
            let _ = self
                .client
                .request("setFunctionBreakpoints", json!({ "breakpoints": [] }))
                .await;
        }
        let _ = self
            .client
            .request("setExceptionBreakpoints", json!({ "filters": [] }))
            .await;
    }

    /// Send updated breakpoints for a file to the adapter.
    pub async fn set_breakpoints_for_file(
        &self,
        file_path: &str,
        lines: &[u32],
    ) -> Result<Vec<BreakpointSpec>, AppError> {
        let bps: Vec<Value> = lines.iter().map(|l| json!({ "line": l })).collect();
        let body = self
            .client
            .request(
                "setBreakpoints",
                json!({
                    "source": { "path": file_path },
                    "breakpoints": bps,
                }),
            )
            .await?;
        let mut out = Vec::new();
        if let Some(arr) = body.get("breakpoints").and_then(|b| b.as_array()) {
            for b in arr {
                let line = b
                    .get("line")
                    .and_then(|l| l.as_u64())
                    .and_then(|l| u32::try_from(l).ok())
                    .unwrap_or(0);
                let verified = b.get("verified").and_then(|v| v.as_bool()).unwrap_or(false);
                out.push(BreakpointSpec {
                    file_path: file_path.to_string(),
                    line,
                    verified,
                    // 适配器回显只对应**有效行**（enabled && !muted 已过滤）——恒为已启用。
                    enabled: true,
                });
            }
        }
        Ok(out)
    }
}

fn group_breakpoints(bps: &[BreakpointSpec]) -> Vec<(String, Vec<u32>)> {
    let mut map: HashMap<String, Vec<u32>> = HashMap::new();
    for b in bps {
        map.entry(b.file_path.clone()).or_default().push(b.line);
    }
    map.into_iter().collect()
}

/// 从 DAP `setBreakpoints` 响应体提取**未解析**断点的行号（`verified != true`；
/// 适配器可能不回 `line`，此时记 `?`）。返回空 = 全部解析成功。
///
/// 用于给出「断点没生效」的显式证据：例如断点落在 `fn main`，但调试目标是测试
/// 二进制（`main` 不参与编译）时，适配器会回 `verified:false` —— 不记录则用户
/// 只看到「没停在断点上」，无从判断原因。
pub(super) fn unresolved_breakpoint_lines(body: &Value) -> Vec<String> {
    body.get("breakpoints")
        .and_then(|b| b.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|b| b.get("verified").and_then(|v| v.as_bool()) != Some(true))
                .map(|b| {
                    b.get("line")
                        .and_then(|l| l.as_u64())
                        .map_or_else(|| "?".to_string(), |l| l.to_string())
                })
                .collect()
        })
        .unwrap_or_default()
}
