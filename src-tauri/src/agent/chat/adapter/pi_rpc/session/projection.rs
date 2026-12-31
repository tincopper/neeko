//! Pi rpc 响应 → `StreamEvent` 的投影：会话统计 `Meta` 与配置项更新。
//!

use std::sync::Arc;

use serde_json::{json, Value};

use super::super::config::{
    levels_from_response, models_from_response, project_config_options, CurrentSelection,
};
use super::super::process::PiRpcProcess;
use crate::agent::chat::adapter::session_config::ConfigOptionsState;
use crate::agent::chat::events::{StreamEvent, Usage};
use crate::common::error::AppError;

/// `get_session_stats` 的 `data` → `Meta` 事件（纯函数，单独可测）。
///
/// 字段映射（pi docs `rpc-commands.md` §get_session_stats）：
///
/// | pi 字段 | `Usage` 字段 |
/// | --- | --- |
/// | `contextUsage.tokens` | `context_tokens`（当前占用估计） |
/// | `contextUsage.contextWindow` | `context_limit` |
/// | `tokens.input` / `output` | `input_tokens` / `output_tokens`（会话累计） |
/// | `tokens.cacheRead` / `cacheWrite` | `cache_read_tokens` / `cache_write_tokens` |
///
/// - `tokens` 缺失 → `None`：没有任何 token 计数的 stats 不值得发一条空 Meta。
/// - `contextUsage` 整体缺失仍产出 Meta（pi 在无模型/无窗口信息时省略它）。
/// - `contextUsage.tokens` / `percent` 为 `null` 是 compaction 后的正常降级
///   （到新 assistant 响应前 pi 给不出估计）—— `as_u64` 把 `null` 当缺失，
///   正好是要的语义。
/// - `percent` 不复用：前端自算百分比（单一真相，舍入口径不漂移）。
pub(super) fn meta_from_stats(session_id: &str, model: &str, data: &Value) -> Option<StreamEvent> {
    let tokens = data.get("tokens")?;
    let usage = Usage {
        input_tokens: tokens.get("input").and_then(Value::as_u64),
        output_tokens: tokens.get("output").and_then(Value::as_u64),
        context_tokens: data.pointer("/contextUsage/tokens").and_then(Value::as_u64),
        context_limit: data
            .pointer("/contextUsage/contextWindow")
            .and_then(Value::as_u64),
        cache_read_tokens: tokens.get("cacheRead").and_then(Value::as_u64),
        cache_write_tokens: tokens.get("cacheWrite").and_then(Value::as_u64),
    };
    Some(StreamEvent::Meta {
        session_id: session_id.to_string(),
        model: (!model.is_empty()).then(|| model.to_string()),
        usage: Some(usage),
    })
}

/// 重新拉取档位并产出 `ConfigOptionUpdate`。
///
/// **档位是动态的**：实测 `get_available_thinking_levels` 返回
/// `["low","high","max"]`，且当前模型的 `thinkingLevelMap` 决定哪些可用
///（不支持档位为 `null`）。所以每次切模型后必须重拉，不能缓存一次用到底。
pub(super) async fn refresh_configs(
    proc: &Arc<PiRpcProcess>,
    configs: &Arc<ConfigOptionsState>,
    session_id: &str,
) -> Result<Vec<StreamEvent>, AppError> {
    let models = {
        let data = proc
            .request(json!({"type": "get_available_models"}), None)
            .await?;
        models_from_response(&data)
    };
    let levels = {
        let data = proc
            .request(json!({"type": "get_available_thinking_levels"}), None)
            .await?;
        levels_from_response(&data)
    };
    let current = {
        let data = proc.request(json!({"type": "get_state"}), None).await?;
        CurrentSelection::from_state(&data)
    };

    let options = project_config_options(&models, &levels, Some(&current));
    configs.replace(options.clone());
    Ok(vec![StreamEvent::ConfigOptionUpdate {
        session_id: session_id.to_string(),
        config_options: options,
    }])
}
