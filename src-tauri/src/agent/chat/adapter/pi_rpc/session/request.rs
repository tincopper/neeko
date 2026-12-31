//! 页面 → 会话的请求分派：模型切换、配置项、审批回写。
//!

use std::sync::{Arc, Mutex as StdMutex};

use serde_json::{json, Value};

use super::super::config::{MODEL_CONFIG_ID, THINKING_LEVEL_CONFIG_ID};
use super::super::process::PiRpcProcess;
use super::super::translate::ApprovalKind;
use super::projection::refresh_configs;
use crate::agent::chat::adapter::session_config::{
    current_model_from_config, ConfigOptionsState, SessionConfigValue,
};
use crate::agent::chat::events::{SessionRequest, StreamEvent};
use crate::common::error::AppError;

/// 处理一条页面 → 会话的请求，返回要交给前端的额外事件。
///
/// 抽成自由函数（而非 `&mut self` 方法）：pump 在独立 task 里跑，
/// 只拿得到 `Arc` 共享的状态。
pub(super) async fn handle_request(
    proc: &Arc<PiRpcProcess>,
    configs: &Arc<ConfigOptionsState>,
    approvals: &Arc<StdMutex<std::collections::HashMap<String, ApprovalKind>>>,
    session_id: &str,
    req: SessionRequest,
) -> Result<Vec<StreamEvent>, AppError> {
    match req {
        // 不等响应：完成由 `agent_settled` 事件决定（见 translate.rs）。
        SessionRequest::Turn { prompt, model_id } => {
            // **先切模型，再发 prompt** —— 与 ACP 同契约（`acp/adapter.rs`）。
            //
            // `prompt` 没有 model 参数，所以「本轮换模型」只能是两步。
            // 忽略 `model_id` 会让用户选的模型静默失效：pi 用默认模型跑完这一轮，
            // 会话内 `configOptions` 回报的当前值是**真实**那个 —— 于是前端看到
            // 列表与选择都「变了」，看起来像数据不一致。
            let mut events = Vec::new();
            if let Some(model_id) = model_id {
                match set_model(proc, configs, session_id, &model_id).await {
                    Ok(evs) => events = evs,
                    // 切模型失败**不阻断本轮**：历史遗留的 `provider/model` 复合串
                    // 与 `set_model` 认的裸 id 不同源；真没法用的时候退回当前模型
                    // 继续跑，比让用户「发消息直接报错」更有用。但**必须告知**：
                    // 否则用户看到的是「选了模型却没用」，而 UI 上什么都没有。
                    Err(e) => {
                        log::warn!(
                            "[pi-rpc] cannot switch to model '{model_id}', keeping current: {e}"
                        );
                        events.push(StreamEvent::Error {
                            session_id: session_id.to_string(),
                            kind: crate::agent::chat::events::ErrorKind::Agent,
                            code: "E_MODEL_NOT_APPLIED".into(),
                            message: format!(
                                "模型 '{model_id}' 未生效，本轮沿用会话当前模型（{e}）"
                            ),
                        });
                    }
                }
            }
            proc.send(json!({"type": "prompt", "message": prompt}))
                .await?;
            Ok(events)
        }
        SessionRequest::Cancel => {
            proc.send(json!({"type": "abort"})).await?;
            Ok(Vec::new())
        }
        SessionRequest::SetConfigOption { config_id, value } => {
            apply_config_option(proc, configs, session_id, &config_id, &value).await
        }
        SessionRequest::Approve { call_id, allow } => {
            answer_ui_request(proc, approvals, &call_id, allow).await?;
            Ok(Vec::new())
        }
        // 其余请求在 Pi rpc 里没有对应动作。静默忽略而非报错 —— 调用方是通用
        // UI，它不知道各传输的能力差异，报错会变成「点了没用还弹错」。
        _ => Ok(Vec::new()),
    }
}

/// 把 `SetConfigOption` 翻成 pi 的具体命令。
async fn apply_config_option(
    proc: &Arc<PiRpcProcess>,
    configs: &Arc<ConfigOptionsState>,
    session_id: &str,
    config_id: &str,
    value: &SessionConfigValue,
) -> Result<Vec<StreamEvent>, AppError> {
    match config_id {
        MODEL_CONFIG_ID => {
            let Some(model_id) = value.as_text() else {
                return Err(AppError::InvalidInput(
                    "pi-rpc: model option expects a string".into(),
                ));
            };
            set_model(proc, configs, session_id, model_id).await
        }
        THINKING_LEVEL_CONFIG_ID => {
            let Some(level) = value.as_text() else {
                return Err(AppError::InvalidInput(
                    "pi-rpc: thinking level expects a string".into(),
                ));
            };
            proc.send(json!({"type": "set_thinking_level", "level": level}))
                .await?;
            refresh_configs(proc, configs, session_id).await
        }
        other => {
            // 未知配置项静默忽略：调用方（通用 UI）并不知道各传输的能力差异。
            log::debug!("[pi-rpc] unknown config option: {other}");
            Ok(Vec::new())
        }
    }
}

/// 切模型：先用当前状态判定「是否已经是要切的值」，再回查 provider。
async fn set_model(
    proc: &Arc<PiRpcProcess>,
    configs: &Arc<ConfigOptionsState>,
    session_id: &str,
    model_id: &str,
) -> Result<Vec<StreamEvent>, AppError> {
    // 已是当前值 → 不发。与 ACP 的 `ModelSwitch::AlreadySet` 同一判据，
    // 避免每次进会话都多一次无意义的往返。
    if current_model_from_config(&configs.snapshot()).as_deref() == Some(model_id) {
        return Ok(Vec::new());
    }

    // pi 的 `set_model` 要求 provider 与 modelId 分开传，而 provider 是模型
    // 条目的字段（不是从 id 里拆出来的 —— 实测 id 可能带 `/`，如 `auto/x`）。
    // `provider_of` 同时把会话外的复合串翻译成裸 id。
    let (provider, bare_id) = provider_of(proc, model_id).await?;
    proc.send(json!({"type": "set_model", "provider": provider, "modelId": bare_id}))
        .await?;
    refresh_configs(proc, configs, session_id).await
}

/// 从可用模型列表回查 provider。
///
/// # 两套 id 命名空间
///
/// | 来源 | 形态 | 例子 |
/// | --- | --- | --- |
/// | 会话内 `configOptions` / rpc 列表 | 裸 id | `deepseek-flash` |
/// | 历史遗留（旧版 tab 持久化、旧会话记录） | `provider/model` | `ark-coding-plan/ark-code-latest` |
///
/// 第一行是当下的**唯一活来源**。第二行不再是活列表 —— `pi --list-models`
/// 的表格解析器已删除（它的复合串 id 写不回去），但用户机器上可能还存着旧版
/// 持久化的 `modelId`，所以这条翻译路径必须留着。
///
/// 这里统一把复合串翻译成裸 id —— 翻译放在**唯一的回查入口**，而不是让每个
/// 调用方自己拆（拆法不一致就是静默失效）。
///
/// 注意不能用 `split('/')` 取第一段当 provider：实测存在 `auto/x` 这种
/// **带 `/` 的裸 id**（provider 是 `magpie`）。所以只能按「整串命中 → 拆尾段命中」
/// 的顺序在真实列表里试，不能从字符串形状推断。
async fn provider_of(
    proc: &Arc<PiRpcProcess>,
    model_id: &str,
) -> Result<(String, String), AppError> {
    let data = proc
        .request(json!({"type": "get_available_models"}), None)
        .await?;
    let models = data
        .get("models")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            AppError::InvalidInput("pi-rpc: get_available_models returned no list".into())
        })?;

    let find = |candidate: &str| {
        models
            .iter()
            .find(|m| m.get("id").and_then(Value::as_str) == Some(candidate))
    };

    // ① 整串命中（会话内裸 id，包括 `auto/x` 这种自带 `/` 的）
    // ② 拆尾段命中（`provider/model` 复合串）；只在①失败时试，避免把 `auto/x`
    //    误拆成 provider=`auto` / model=`x`。
    let bare = [
        Some(model_id),
        model_id.rsplit_once('/').map(|(_, tail)| tail),
    ]
    .into_iter()
    .flatten()
    .find_map(|candidate| find(candidate).map(|m| (candidate, m)));

    let Some((bare_id, entry)) = bare else {
        return Err(AppError::InvalidInput(format!(
            "pi-rpc: model '{model_id}' is not in the agent's model list"
        )));
    };
    let provider = entry
        .get("provider")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AppError::InvalidInput(format!("pi-rpc: model '{bare_id}' has no provider field"))
        })?;
    Ok((provider.to_string(), bare_id.to_string()))
}

/// 回答一个 `extension_ui_request`。
///
/// pi 没有「审批专用」方法 —— 审批体现为 `select`（选项列表）与 `confirm`
/// （是/否）。两者用**同一个响应信封**，但字段不同：
///
/// | 请求 method | 响应 |
/// | --- | --- |
/// | `select` | `{ id, value: "<选中项>" }`，取消用 `{ id, cancelled: true }` |
/// | `confirm` | `{ id, confirmed: bool }` |
///
/// Neeko 的 `Approve { allow: bool }` 只有一个布尔，而 `select` 可能有多个
/// 非布尔选项。取舍：**allow 走 `select` 的第一项**，拒绝一律 `cancelled`。
async fn answer_ui_request(
    proc: &Arc<PiRpcProcess>,
    approvals: &Arc<StdMutex<std::collections::HashMap<String, ApprovalKind>>>,
    request_id: &str,
    allow: bool,
) -> Result<(), AppError> {
    // 该请求是 `confirm` 还是 `select`？由我们缓存的形状决定。
    // 缓存不存在说明这条审批已被回答过、或根本不是审批 —— 静默忽略，
    // 因为重复回答会让 pi 侧收到一个无法匹配的响应。
    let kind = approvals.lock().ok().and_then(|mut m| m.remove(request_id));
    let Some(kind) = kind else {
        log::debug!("[pi-rpc] approve for unknown request {request_id}, ignoring");
        return Ok(());
    };

    // 字段名由请求形状决定（pi 没有统一的审批信封）：
    // - `confirm` → `{confirmed: bool}`，拒绝就是 `false`（pi-acp 同样如此）；
    // - `select`   → `{value: "<选中项>"}`，拒绝用 `cancelled`。
    //
    // **不能**把 confirm 的拒绝也写成 `cancelled`：pi 把 `cancelled` 读作
    // 「用户关掉了弹窗、没做选择」，与「明确拒绝」是两种状态。
    let response = match (kind, allow) {
        (ApprovalKind::Confirm, allow) => json!({
            "type": "extension_ui_response",
            "id": request_id,
            "confirmed": allow,
        }),
        (ApprovalKind::Select { first_option }, true) => json!({
            "type": "extension_ui_response",
            "id": request_id,
            "value": first_option,
        }),
        // `select` 的拒绝：没有「否」的语义槽位，只能整体取消。
        (ApprovalKind::Select { .. }, false) => json!({
            "type": "extension_ui_response",
            "id": request_id,
            "cancelled": true,
        }),
    };

    proc.send(response).await
}
