use async_trait::async_trait;

use crate::agent::chat::adapter::{
    AgentAdapter, AgentCommand, AgentContext, AgentKind, AgentSession,
};
use crate::agent::chat::capabilities::{ChatCapabilities, ConfigCapability};
use crate::common::agent::types::{AgentConfig, ModelInfo};
use crate::common::error::AppError;

use super::super::connection::{fetch_json, serve_connection};
use super::super::protocol::{session_create_body, session_create_url, ServeProtocol};
use super::super::request::attach_streaming;
use super::helpers::{
    extract_session_id, fetch_commands_with_retry, missing_session_message,
    models_from_api_response, note_ephemeral_serve_session, probe_config_state,
    session_exists_from_status, verify_v2_session,
};

/// Serve-backed adapter for opencode (`serve` REST + SSE transport).
///
/// 一个进程级的 `opencode serve` 被所有会话共享（见 `../connection.rs` 的
/// `OnceCell`）。模型切换走**每轮请求参数**，不产生 `config_option_update`。
///
/// # `cmd` / `env` 只对首次生成的 serve 进程生效
///
/// serve 是进程级单例：第一个会话触发的 spawn 决定了程序名、参数与环境变量，
/// 后续会话复用同一个 server。见 `connection::serve_connection`。
///
/// **不派生 `Default`**：空 `cmd` 的 adapter 永远起不了 serve，而 `Default` 会让
/// 「随手 `ServeAdapter::default()`」看起来合法（曾用于删除会话，实为伪启动）。
pub struct ServeAdapter {
    /// 完整的 serve 启动命令（`argv[0]` + `serve` 子命令等）。
    cmd: Vec<String>,
    /// 注入给 serve 进程的环境变量（内部密码在其后覆盖）。
    env: std::collections::BTreeMap<String, String>,
}

impl ServeAdapter {
    /// Create a serve-backed adapter.
    #[must_use]
    pub const fn new(cmd: Vec<String>, env: std::collections::BTreeMap<String, String>) -> Self {
        Self { cmd, env }
    }
}

/// `opencode models --verbose` 快速路径。
#[async_trait]
impl AgentAdapter for ServeAdapter {
    fn kind(&self) -> AgentKind {
        AgentKind::Opencode
    }

    /// serve 的模型切换靠 **每轮 HTTP 请求参数**（`Turn { model_id }`），
    /// 不走 `set_config_option`，也不产生 `config_option_update`。
    ///
    /// 这正是 P1 的例子：旧 `supports_model_selection` 对它返回 true，
    /// 前端据此以为「可以切模型」，但点选后走 `set_config_option` 是空实现 ——
    /// 静默无操作。`PerTurn` 把机制差异表达出来。
    /// `commands` 为 `true`：`/api/command` 与 `/api/model` 同属 `/api/*`
    /// 共享层，两版都按同一路径实现（证据表见 `ServeProtocol::commands_path`）。
    ///
    /// **「端点可能不存在」由运行时回答，不由静态声明兜底**：真没有该端点的
    /// 版本会让查询失败（前端显示空态，`useAgentCommands` 已按「失败 → 空数组
    /// 降级、不打断输入」处理），而不是让 `/` 入口永久消失。
    ///
    /// 这是对早先「静态 false + 会话期派生」那版实现的修正：那版把**未取证**
    /// 当成了**不支持**，代价是 V1 用户失去整个功能。判据写在
    /// `commands_path` 的文档里。
    fn chat_capabilities(&self) -> ChatCapabilities {
        ChatCapabilities {
            config: ConfigCapability::PerTurn,
            approvals: true,
            commands: true,
            resume: true,
            multi_turn: true,
        }
    }

    /// 会话外模型列表，**两版都可用**。
    ///
    /// # 三条路径，按可靠性排序
    ///
    /// 1. `GET {prefix}/model` —— 两版都有、结构化、且**复用已经建好的连接与探测**。
    ///    这是主路径：不需要再 spawn 一次 `opencode`。
    /// 2. `opencode models --verbose` —— 仅 V1。NDJSON 带 `limit.context`。
    /// 3. `opencode models` —— V2 的唯一 CLI 形式（`--verbose` 在 2.0 被移除）。
    ///
    /// # 为什么 2.0 上调用 `--verbose` 是 bug 而不是低效
    ///
    /// 实测 2.0.32：`ERROR Unrecognized flag: --verbose`、exit 1。后果不是
    /// 「少一点信息」，而是**整个列表为空** + 每次刷新刷一条 ERROR 日志。
    /// 错误版本上甚至还会尝试拉起 managed service（无外部 service 时端口冲突 → exit 1）。
    async fn list_models(&self, config: &AgentConfig) -> Result<Vec<ModelInfo>, AppError> {
        // 主路径：HTTP，两版通用。
        if let Ok(conn) = serve_connection(&self.cmd, &self.env).await {
            let url = format!("{}{}", conn.base_url, conn.protocol.models_path());
            if let Some(json) = fetch_json(&conn.client, &url).await {
                let models = models_from_api_response(&json);
                if !models.is_empty() {
                    return Ok(models);
                }
                log::warn!("[ServeAdapter] /model returned no usable entries; falling back to CLI");
            }
        }

        // 回落：CLI。参数按协议选（V2 不带 --verbose）。
        //
        // 拿不到连接时按 V1 处理：这是既有用户盘面，且 1.x 的 --verbose 路径
        // 是历史上唯一可用的那条。
        let protocol = match serve_connection(&self.cmd, &self.env).await {
            Ok(conn) => conn.protocol,
            Err(_) => ServeProtocol::V1,
        };
        let binary = (!config.command.is_empty()).then(|| config.command.clone());
        let args = protocol.cli_models_args();
        crate::agent::model_discovery::discover_opencode_models_with_args(binary, &args).await
    }

    /// 查命令列表（`GET /api/command`，两版共用路径）。
    ///
    /// # 两个必须处理的现实
    ///
    /// 1. **命令发现是异步的**：实测同一 server 连续三次请求拿到
    ///    `0 → 2 → 5` 条。server 启动后才开始扫配置与项目目录，
    ///    所以「第一次拿到空数组」不等于「没有命令」。这里做有界重试。
    /// 2. **端点是否存在由运行时回答**：1.x 上该端点没有一手取证，路径按
    ///    `/api/*` 共享层实现（见 `ServeProtocol::commands_path` 的证据表）。
    ///    真没有的版本会在请求上失败 → 走失败路径，而不是靠静态假设藏功能。
    ///
    /// # 为什么带 `?directory=`
    ///
    /// 项目级命令（`<project>/.opencode/commands/**`）只在请求带上项目目录时
    /// 才被纳入。不带参时 serve 用它自己的 cwd，拿到的是用户级命令的子集。
    async fn list_commands(
        &self,
        _config: &AgentConfig,
        directory: Option<&str>,
    ) -> Result<Vec<AgentCommand>, AppError> {
        let conn = serve_connection(&self.cmd, &self.env).await?;
        fetch_commands_with_retry(conn, conn.protocol.commands_path(), directory).await
    }

    async fn create(&self, ctx: &AgentContext) -> Result<Box<dyn AgentSession>, AppError> {
        let conn = serve_connection(&self.cmd, &self.env).await?;
        let protocol = conn.protocol;

        // ── 1. Create the serve session ───────────────────────────────────
        let resp = conn
            .client
            .post(session_create_url(protocol, &conn.base_url, ctx))
            .json(&session_create_body(protocol, ctx))
            .send()
            .await
            .map_err(|e| AppError::Io(format!("serve POST /session failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(AppError::Agent(format!(
                "serve POST /session: HTTP {}",
                resp.status()
            )));
        }
        let session_json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| AppError::Io(format!("serve session response parse: {e}")))?;
        // V1 的响应是裸对象 `{id}`；V2 包了一层 `{data:{id}}`。
        let serve_sid = extract_session_id(protocol, &session_json)
            .ok_or_else(|| {
                AppError::Agent(format!(
                    "serve session response missing id ({protocol:?}): {session_json}"
                ))
            })?
            .to_string();
        log::info!(
            "[ServeAdapter] session created: {} (serve id {serve_sid}, {protocol:?})",
            ctx.session_id
        );
        // ephemeral：在发首轮 prompt / SSE 订阅之前就登记静音，关闭 hook 上报窗口。
        note_ephemeral_serve_session(ctx, &serve_sid);

        // V2：回读校验目录与权限规则。2.0 对错误字段名返回 200 并静默丢弃，
        // 所以「建成功」不等于「建对了」。
        if protocol == ServeProtocol::V2 {
            verify_v2_session(conn, &serve_sid, ctx).await;
        }

        // 会话级配置项：模式 + 思考等级。
        //
        // 失败不阻断建会话（用户至少能对话）—— 与 ACP 的降级语义一致：
        // 可选能力缺失不该让整条链路失效。
        let config_state = probe_config_state(conn, ctx, &serve_sid).await;

        attach_streaming(conn, ctx, serve_sid, self.chat_capabilities(), config_state).await
    }

    async fn resume(
        &self,
        ctx: &AgentContext,
        native_session_id: &str,
    ) -> Result<Box<dyn AgentSession>, AppError> {
        if native_session_id.is_empty() {
            return Err(AppError::InvalidInput(
                "resume requires a non-empty native session id".into(),
            ));
        }
        let conn = serve_connection(&self.cmd, &self.env).await?;

        // resume 前探测存在性：1.x 老会话在 2.0 下是 404（迁移单向，不可 resume）。
        // 不探测的话 `attach_streaming` 只会在 SSE 上静默等待一条永不到来的事件。
        let probe_url = format!(
            "{}{}",
            conn.base_url,
            conn.protocol.session_path(native_session_id)
        );
        let status = conn
            .client
            .get(&probe_url)
            .send()
            .await
            .map(|r| r.status().as_u16())
            .unwrap_or(0);
        if !session_exists_from_status(conn.protocol, status) {
            return Err(AppError::NotFound(missing_session_message(
                conn.protocol,
                native_session_id,
            )));
        }

        log::info!(
            "[ServeAdapter] resuming native session {native_session_id} as {}",
            ctx.session_id
        );
        let config_state = probe_config_state(conn, ctx, native_session_id).await;
        attach_streaming(
            conn,
            ctx,
            native_session_id.to_string(),
            self.chat_capabilities(),
            config_state,
        )
        .await
    }

    fn supports_chat_resume(&self) -> bool {
        true
    }
}
