use std::time::Duration;

use crate::agent::chat::adapter::{AgentCommand, AgentContext};
use crate::common::agent::types::ModelInfo;
use crate::common::error::AppError;

use super::super::config_options::{self, ConfigState};
use super::super::connection::{fetch_json, shared_serve_connection, ServeConnection};
use super::super::protocol::ServeProtocol;

/// ephemeral 会话在拿到 native id 后立即登记静音（早于任何 prompt / hook 可能到达）。
///
/// 由 `create` 在发首轮 prompt / SSE 订阅**之前**调用，关闭 hook 上报窗口。
pub(in crate::agent::chat::adapter::opencode) fn note_ephemeral_serve_session(
    ctx: &AgentContext,
    serve_sid: &str,
) {
    if ctx.ephemeral {
        crate::agent::chat::translation::mute_native_session(serve_sid);
    }
}

/// 删除一个 serve 侧会话（无会话翻译的临时会话收尾）。5s 超时 + HTTP / HTML 回落校验。
///
/// 走**已启动**的共享连接：调用方必然先 `create` 过，serve 一定在跑；未启动时报错，
/// 而不是拿空 `cmd` / `env` 去 `get_or_try_init`（那会把「没启动」伪装成「启动失败」）。
pub(crate) async fn delete_session_by_id(session_id: &str) -> Result<(), AppError> {
    let conn = shared_serve_connection().ok_or_else(|| {
        AppError::Agent("opencode serve is not running; cannot delete session".into())
    })?;
    delete_session_on(conn, session_id).await
}

const DELETE_SESSION_TIMEOUT: Duration = Duration::from_secs(5);

pub(in crate::agent::chat::adapter::opencode) fn delete_session_url(
    base_url: &str,
    protocol: ServeProtocol,
    session_id: &str,
) -> String {
    format!("{base_url}{}", protocol.session_path(session_id))
}

/// 分类 DELETE 响应：非 2xx 或 SPA HTML 回落都视为删除失败。
pub(in crate::agent::chat::adapter::opencode) fn evaluate_delete_response(
    session_id: &str,
    status: reqwest::StatusCode,
    content_type: Option<&str>,
) -> Result<(), AppError> {
    let html_fallback = content_type.is_some_and(|v| v.contains("text/html"));
    if !status.is_success() || html_fallback {
        return Err(AppError::Agent(format!(
            "serve DELETE session {session_id}: HTTP {status} html_fallback={html_fallback}"
        )));
    }
    Ok(())
}

pub(in crate::agent::chat::adapter::opencode) async fn run_delete_with_timeout<T, Fut>(
    url: &str,
    timeout: Duration,
    fut: Fut,
) -> Result<T, AppError>
where
    Fut: std::future::Future<Output = Result<T, AppError>>,
{
    tokio::time::timeout(timeout, fut)
        .await
        .map_err(|_| AppError::Io(format!("serve DELETE session timed out: {url}")))?
}

async fn delete_session_on(conn: &ServeConnection, session_id: &str) -> Result<(), AppError> {
    let url = delete_session_url(&conn.base_url, conn.protocol, session_id);
    let request = async {
        let resp = conn
            .client
            .delete(&url)
            .send()
            .await
            .map_err(|e| AppError::Io(format!("serve DELETE session failed: {e}")))?;
        let status = resp.status();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        evaluate_delete_response(session_id, status, content_type.as_deref())
    };
    run_delete_with_timeout(&url, DELETE_SESSION_TIMEOUT, request).await
}

/// 从建会话响应里取 session id。
///
/// V1: `{"id": "..."}`；V2: `{"data": {"id": "..."}}`。
pub(super) fn extract_session_id(
    protocol: ServeProtocol,
    json: &serde_json::Value,
) -> Option<&str> {
    let node = match protocol {
        ServeProtocol::V1 => json,
        ServeProtocol::V2 => json.get("data").unwrap_or(json),
    };
    node.get("id").and_then(|v| v.as_str())
}

/// V2 建会话后的回读校验。
///
/// 2.0 有两个「200 但什么都没做」的陷阱：
/// - `?directory=` 被忽略 → 会话落到 serve cwd，工具在错误目录里跑；
/// - V1 的 `permission` 字段被丢弃 → confirm 模式变成 auto。
///
/// 两者都不会报错，只能回读。校验失败**不阻断**建会话（用户至少能对话），
/// 但必须 WARN —— 否则故障表现为「模型好像不太懂这个项目」或「没人审批就改了文件」。
pub(super) async fn verify_v2_session(conn: &ServeConnection, serve_sid: &str, ctx: &AgentContext) {
    let url = format!("{}{}", conn.base_url, conn.protocol.session_path(serve_sid));
    let Some(json) = fetch_json(&conn.client, &url).await else {
        log::warn!("[ServeAdapter] v2 session read-back failed for {serve_sid}");
        return;
    };
    let node = json.get("data").unwrap_or(&json);

    let dir = node
        .get("location")
        .and_then(|l| l.get("directory"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !dir.is_empty() && dir != ctx.cwd {
        log::warn!(
            "[ServeAdapter] v2 session directory mismatch: got {dir:?}, expected {:?}",
            ctx.cwd
        );
    }

    if ctx.mode == "confirm" {
        let has_perms = node
            .get("permissions")
            .and_then(|v| v.as_array())
            .is_some_and(|a| !a.is_empty());
        if !has_perms {
            log::warn!(
                "[ServeAdapter] v2 session has no permission rules; \
                 confirm mode is NOT enforced (approvals will not fire)"
            );
        }
    }
}

/// 会话存在性判据：只看状态码。
///
/// - `200` → 存在；
/// - `404` → 明确不存在（V1 老会话在 V2 下的真实处境）；
/// - 其余（401 / 500 / 连接失败用 0）→ **判为不存在**。
///
/// 最后一条是刻意的：探测本身失败时继续 attach，用户会等一条永不到来的
/// SSE 流，现象是「一直转圈」且没有任何可定位的日志。宁可报错让他重开会话。
///
/// 判据与协议无关（两版的「存在」都是 200），但**保留协议参数**是为了让调用点
/// 不必自己判断版本 —— 将来若某版改用别的成功码，改这里一处即可。
pub(in crate::agent::chat::adapter::opencode) const fn session_exists_from_status(
    _protocol: ServeProtocol,
    status: u16,
) -> bool {
    status == 200
}

/// 会话不存在时的错误文案。
///
/// 必须说清「不是网络问题」：1.x 老会话在 2.0 下 404 是**迁移单向**导致的，
/// 用户要做的是在新版里重开会话，而不是查网络。
pub(in crate::agent::chat::adapter::opencode) fn missing_session_message(
    protocol: ServeProtocol,
    session_id: &str,
) -> String {
    match protocol {
        ServeProtocol::V1 => format!(
            "native session '{session_id}' was not found on the opencode serve instance. \
             It may have been deleted, or it belongs to a different project directory."
        ),
        ServeProtocol::V2 => format!(
            "native session '{session_id}' was not found on this opencode instance. \
             Sessions created by opencode 1.x are migrated one-way into 2.0's storage and \
             cannot be resumed through the 2.x API -- start a new chat instead. \
             This is not a network error."
        ),
    }
}

/// `GET {prefix}/model` 响应 → `Vec<ModelInfo>`。
///
/// # 两版的字段名不同，但语义相同
///
/// | 版本 | 模型 id 字段 | 备注 |
/// | --- | --- | --- |
/// | 1.19 | `id` | |
/// | 2.0 | `modelID` | 另带 `package` / `capabilities` / `limit` |
///
/// 两个都接受（而不是按协议分两个函数）：字段存在性本身就是形状信息，
/// 而「按协议选字段名」会让一个协议新增字段时另一侧静默失效。
///
/// 产出 `id = "provider/model"` 复合串 —— 与前端 `model_slug_split` 的约定一致，
/// 也是 V1 的 `models --verbose` 路径一直在用的形状。
///
/// `limit.context` 等富字段**不再解析**：它们属于 ACP 的 `model_config` 配置项，
/// 不是模型条目属性（见 `.trellis/spec/backend/agent-acp-model-selection.md`）。
pub(in crate::agent::chat::adapter::opencode) fn models_from_api_response(
    json: &serde_json::Value,
) -> Vec<ModelInfo> {
    json.get("data")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let provider = item.get("providerID")?.as_str()?;
                    // 2.0 用 `modelID`，1.19 用 `id`；两个都认。
                    let model = item
                        .get("modelID")
                        .and_then(|v| v.as_str())
                        .or_else(|| item.get("id").and_then(|v| v.as_str()))?;
                    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or(model);
                    Some(ModelInfo {
                        id: format!("{provider}/{model}"),
                        name: name.to_string(),
                        description: None,
                        group: Some(provider.to_string()),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 探测会话的初始配置项状态（模式 + 思考等级的候选值）。
///
/// # 只做「初值」，不做「维护」
///
/// 这里的产物是 `ConfigState` 的**起点**：agent 用默认值，档位候选按当前模型取。
/// 之后的演进有两条路，都不经过这里：
///
/// - 用户点选 → `ConfigState::apply`（`../request/`）
/// - agent 自述 → `ConfigState::learn_from_step`（`session.step.started`）
///
/// 分开的理由：本函数需要 HTTP（拉 `/api/model`），而另外两条是纯内存更新。
/// 把「取候选值」这个 IO 留在 adapter，状态演进保持纯函数 —— 后者可测、无副作用。
pub(super) async fn probe_config_state(
    conn: &ServeConnection,
    ctx: &AgentContext,
    serve_sid: &str,
) -> ConfigState {
    let mut state = ConfigState::default();

    // 档位候选值必须按**当前模型**取 —— 用固定清单会让
    // 「这个模型不支持 high」变成运行期静默失败。
    let Some(model_id) = ctx.model_id.as_deref() else {
        return state;
    };
    let Some(variants) = config_options::fetch_variants(
        &conn.client,
        conn.protocol.models_path(),
        &conn.base_url,
        model_id,
    )
    .await
    else {
        log::warn!(
            "[ServeAdapter] cannot read model variants for {serve_sid}; \
             thinking level will not be offered"
        );
        return state;
    };
    // `refresh_variants` 同时负责「当前值不在候选里就回落第一个」。
    state.refresh_variants(variants, model_id);
    state
}

/// 命令发现的重试预算：实测 server 启动后 `0 → 2 → 5` 条会持续数秒。
///
/// 取 8 次 × 250ms ≈ 2s：足够覆盖实测的最坏情况（约 2s 内稳定），
/// 又不会让用户点开 `/` 时干等。超过预算仍为空 → 返回空列表
/// （真的没有命令），**不是** `Unsupported`（协议是支持的）。
const COMMAND_DISCOVERY_ATTEMPTS: usize = 8;
const COMMAND_DISCOVERY_INTERVAL: std::time::Duration = std::time::Duration::from_millis(250);

/// 查命令，带「空结果重试」—— 命令发现是异步的（见 [`COMMAND_DISCOVERY_ATTEMPTS`]）。
///
/// 与 `list_commands` 拆开是为了可注入假连接做单测（同 `pi_rpc` 的
/// `list_commands_with`）。
pub(super) async fn fetch_commands_with_retry(
    conn: &ServeConnection,
    path: &str,
    directory: Option<&str>,
) -> Result<Vec<AgentCommand>, AppError> {
    let url = commands_url(path, &conn.base_url, directory);
    for attempt in 0..COMMAND_DISCOVERY_ATTEMPTS {
        let Some(json) = fetch_json(&conn.client, &url).await else {
            // 端点不可用（HTTP 非 2xx / 解析失败）：协议声称支持却拿不到数据 →
            // 视为本轮失败，交给下一次重试；最终仍失败则报错（不是 Unsupported：
            // 能力位已声明支持，静默空列表会让「支持但坏了」看起来像「不支持」）。
            if attempt + 1 == COMMAND_DISCOVERY_ATTEMPTS {
                return Err(AppError::Agent(format!(
                    "serve GET {path} failed after {COMMAND_DISCOVERY_ATTEMPTS} attempts"
                )));
            }
            tokio::time::sleep(COMMAND_DISCOVERY_INTERVAL).await;
            continue;
        };
        let commands = commands_from_response(&json);
        if !commands.is_empty() {
            return Ok(commands);
        }
        tokio::time::sleep(COMMAND_DISCOVERY_INTERVAL).await;
    }
    // 预算用尽仍为空：真的没有命令（协议是支持的），返回空列表而不是错误。
    Ok(Vec::new())
}

/// 拼命令端点 URL（含 `?directory=`）—— 项目级命令要靠它才被发现。
#[must_use]
pub(in crate::agent::chat::adapter::opencode) fn commands_url(
    path: &str,
    base_url: &str,
    directory: Option<&str>,
) -> String {
    match directory {
        Some(dir) if !dir.is_empty() => {
            format!("{base_url}{path}?directory={}", urlencoding::encode(dir))
        }
        _ => format!("{base_url}{path}"),
    }
}

/// `GET /api/command` 响应 → 命令列表（纯函数，独立单测）。
///
/// 实测形状：`{"location":{"directory":...},"data":[{"name":"init",
/// "description":"guided AGENTS.md setup",…}]}`。
///
/// 容忍两种包装：`{data:[…]}`（V2 实测）与裸数组（防御未来变化）。
/// 缺 `name` 的条目直接丢弃 —— 没有名字的命令无法插入文本。
#[must_use]
pub(in crate::agent::chat::adapter::opencode) fn commands_from_response(
    json: &serde_json::Value,
) -> Vec<AgentCommand> {
    let entries = json
        .get("data")
        .and_then(serde_json::Value::as_array)
        .or_else(|| json.as_array());
    let Some(entries) = entries else {
        return Vec::new();
    };
    entries
        .iter()
        .filter_map(|entry| {
            let name = entry.get("name").and_then(serde_json::Value::as_str)?;
            if name.is_empty() {
                return None;
            }
            Some(AgentCommand {
                name: name.to_string(),
                description: entry
                    .get("description")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string),
                // opencode 的命令没有 pi 那种 source 分类；用 agent 自己的
                // 命令来源（若给出）而不是编一个。
                source: entry
                    .get("source")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string),
            })
        })
        .collect()
}
