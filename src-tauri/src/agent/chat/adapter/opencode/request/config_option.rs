use tokio::sync::mpsc;

use crate::agent::chat::adapter::session_config::SessionConfigValue;
use crate::agent::chat::events::StreamEvent;

use super::super::config_options::{ConfigKind, ConfigState};
use super::super::protocol::{model_slug_split, model_switch_body_with_variant, ServeProtocol};
use super::scope::{LoopState, ServeScope, SessionIds};
use super::transport::post_serve;

/// 处理 `SetConfigOption`：模式与思考等级各有各的通道。
///
/// # 写成功后必须回推 `ConfigOptionUpdate`
///
/// serve 没有配置项推送机制（不像 ACP 会发 `config_option_update`），而前端
/// `useSessionConfigOptions` 只在该事件里 `replace()`。不回推的话 `currentValue`
/// 永远停在握手时的值 —— 用户选 plan、下拉仍显示 build，表现是「根本切换不了」，
/// 而后端其实已经切了（2026-10-23 真实故障）。
///
/// 载荷是**全量**：协议要求整体替换，所以保留原始选项集合、只改被写那一项的
/// `currentValue`。
pub(super) async fn handle_config_option(
    client: &reqwest::Client,
    scope: ServeScope<'_>,
    ids: SessionIds<'_>,
    config_id: &str,
    value: &SessionConfigValue,
    state: &mut LoopState,
    event_tx: &mpsc::Sender<StreamEvent>,
) {
    let text = match value {
        SessionConfigValue::Text(t) => t.as_str(),
        // 这两项都是 select；boolean 形态不适用。
        SessionConfigValue::Flag(_) => return,
    };
    let ServeScope {
        base_url, protocol, ..
    } = scope;
    let SessionIds {
        serve_sid,
        session_id,
    } = ids;
    // ── 1. 解析成类型化的配置项 ────────────────────────────────────────
    //
    // `kind_of` 返回 `None` = 这个 configId 不属于本模块（例如 ACP 的
    // `model_config` 项）。直接返回，**不 panic** —— 调用方是通用 UI，
    // 它不知道各传输的能力差异。
    let Some(kind) = ConfigState::kind_of(config_id) else {
        log::debug!("[ServeAdapter] unknown config option '{config_id}' ignored");
        return;
    };

    // ── 2. 更新状态并取走快照 ──────────────────────────────────────────
    //
    // 锁在 `apply` + `to_options` 之间不释放（两者必须看同一份状态），
    // 但必须在**任何 `await` 之前 drop** —— `MutexGuard` 不是 `Send`，
    // 跨 await 持锁既过不了编译（红线：禁止跨 await 持锁），也会阻塞 pump task。
    //
    // 顺手取走当前 model：`ThoughtLevel` 的 V2 即时写需要它。
    let (options, current_model) = {
        let Ok(mut cfg) = state.config.lock() else {
            log::warn!("[ServeAdapter] config state poisoned; skipping update");
            return;
        };
        cfg.apply(kind, text);
        (cfg.to_options(), cfg.model.clone())
    };

    // ── 3. 按协议写真实通道 ────────────────────────────────────────────
    //
    // `match` 的是**枚举**，不是 `&str`：新增配置项时编译器会指出这里未处理。
    //
    // | kind | V1 | V2 |
    // | --- | --- | --- |
    // | `Mode` | 随下一轮 prompt 的 `agent` 字段 | `POST .../agent`（立即） |
    // | `ThoughtLevel` | 随下一轮 prompt 的 `model.variant` | `POST .../model` 带 variant（立即） |
    match kind {
        ConfigKind::Mode => {
            if protocol == ServeProtocol::V2 {
                let url = format!("{base_url}{}", protocol.agent_switch_path(serve_sid));
                let body = serde_json::json!({ "agent": text });
                post_serve(client, &url, Some(&body), &format!("switch agent {text}")).await;
            }
            // 两版都记下：下一轮 prompt 也带上 `agent`（2.0 只是优先用会话状态）。
            state.pending.agent = Some(text.to_string());
        }
        ConfigKind::ThoughtLevel => {
            // V2：**立即生效**。档位是 `Model.Ref.variant`，必须连模型一起
            // `POST .../model`（没有「只改档位」的端点）。
            //
            // 实测（2.0.32）：同模型只改 variant 返回 204，下一轮
            // `step.started.model.variant` 立即是新值。
            // 原实现误以为「只能等下次切模型」，于是用户点档位后不发任何请求。
            if protocol == ServeProtocol::V2 {
                match current_model.as_deref() {
                    Some(model) if !model.is_empty() => {
                        let (provider, bare) = model_slug_split(model);
                        if !provider.is_empty() {
                            let url =
                                format!("{base_url}{}", protocol.model_switch_path(serve_sid));
                            let body = model_switch_body_with_variant(&provider, &bare, Some(text));
                            post_serve(
                                client,
                                &url,
                                Some(&body),
                                &format!("switch level {text} on {provider}/{bare}"),
                            )
                            .await;
                        }
                    }
                    // 不知道当前模型 → 只能记下来等下一轮。不该发生
                    //（`probe_config_state` 总会带上 ctx.model_id），但要留痕。
                    _ => log::warn!(
                        "[ServeAdapter] thinking level '{text}' deferred: current model unknown"
                    ),
                }
            }
            // V1：没有独立端点，只能随下一轮 prompt 的 `model.variant` 下发。
            state.pending.variant = Some(text.to_string());
        }
    }

    // 回推：前端 `useSessionConfigOptions` 只认 `config_option_update`，
    // 不回推则 `currentValue` 永远停在握手时的值 —— 用户选 plan、下拉仍显示
    // build，表现是「根本切换不了」（2026-10-23 真实故障）。
    //
    // 载荷是**全量**（协议要求整体替换），由 `to_options()` 从状态重建 ——
    // 单一构造入口，避免「options 与 currentValue 来自不同快照」。
    let _ = event_tx
        .send(StreamEvent::ConfigOptionUpdate {
            session_id: session_id.into(),
            config_options: options,
        })
        .await;
}
