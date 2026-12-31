use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use tokio::io::{AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use crate::agent::chat::adapter::acp_config;
use crate::agent::chat::adapter::{AgentAdapter, AgentContext, AgentKind, AgentSession};
use crate::agent::chat::capabilities::{ChatCapabilities, ConfigCapability};
use crate::agent::chat::events::{
    Capabilities, ContextManifest, DoneReason, SessionRequest, StreamEvent,
};
use crate::agent::chat::mock;
use crate::common::agent::chat_launch::WireFormat;
use crate::common::error::AppError;
use crate::common::executor::factory::ExecTarget;
use crate::core::exec;

use super::framing::{encode_frame, next_rpc_id, try_decode_frame};
use super::session::{handle_inbound, wait_for_response, AcpSession};
use super::translate::request_to_jsonrpc;

/// ACP protocol version this client speaks.
const ACP_PROTOCOL_VERSION: i64 = 1;

// ── Adapter ─────────────────────────────────────────────────────────────────

/// IO shape of the ACP endpoint.
pub enum AcpIo {
    /// Spawn a CLI that speaks ACP over stdio.
    Spawn(Vec<String>),
    /// Run the in-process mockAgent over a duplex pipe (dev/test).
    Mock,
}

/// ACP adapter. Bridges the unified [`StreamEvent`] protocol to an ACP
/// endpoint: a spawned child process, or the in-process mockAgent.
pub struct AcpAdapter {
    io: AcpIo,
    /// Wire format override. `None` = auto-detect based on command name.
    wire_format: Option<WireFormat>,
    /// 注入给子进程的环境变量（追加，不替换继承）。
    env: std::collections::BTreeMap<String, String>,
}

impl AcpAdapter {
    /// 测试探针：当前是否解析 NDJSON 帧。
    #[cfg(test)]
    pub(super) const fn uses_ndjson_for_tests(&self) -> bool {
        matches!(self.resolved_wire_format(), WireFormat::Ndjson)
    }

    /// 解析后的帧格式（`None` → 协议默认 `ContentLength`）。
    #[must_use]
    pub const fn resolved_wire_format(&self) -> WireFormat {
        match self.wire_format {
            Some(f) => f,
            None => WireFormat::ContentLength,
        }
    }

    /// Create an ACP adapter that spawns the given command.
    ///
    /// `wire_format` 由调用方给出（源自 `ChatLaunch::wire_format` 配置项）。
    ///
    /// # 为什么不在这里推断
    ///
    /// 这里曾用 `cmd[0].contains("opencode") || contains("kilo")` 猜 NDJSON。
    /// 三个致命点：① 用户把二进制改名或包一层 wrapper 就静默换协议；
    /// ② 猜错没有报错，只有服务端解析失败；③ 用户无法覆盖。
    /// 现在它是**配置**的一部分（含无此字段旧配置的迁移），adapter 只执行。
    #[must_use]
    pub const fn new(
        cmd: Vec<String>,
        env: std::collections::BTreeMap<String, String>,
        wire_format: Option<WireFormat>,
    ) -> Self {
        Self {
            io: AcpIo::Spawn(cmd),
            env,
            wire_format,
        }
    }

    /// Create an ACP adapter backed by the in-process mockAgent.
    #[must_use]
    pub const fn mock() -> Self {
        Self {
            io: AcpIo::Mock,
            wire_format: None,
            env: std::collections::BTreeMap::new(),
        }
    }
}

#[async_trait]
impl AgentAdapter for AcpAdapter {
    /// ACP 的模型/档位/模式全部经 `configOptions`，变更是全量
    /// `config_option_update` —— 这是协议级保证，不是本仓的约定。
    ///
    /// 模型列表也来自 `session/new` 响应的 `configOptions`（协议没有独立的
    /// 「列模型」方法，见 `.trellis/spec/backend/agent-acp-model-selection.md` §7），
    /// 所以 `SessionConfig` 同时回答了「能不能选模型」。
    fn chat_capabilities(&self) -> ChatCapabilities {
        ChatCapabilities {
            config: ConfigCapability::SessionConfig,
            // ACP 有 `session/request_permission`。
            approvals: true,
            // ACP 的 `available_commands_update` 是**会话内**的推送通告（agent
            // 在 session/update 里主动下发命令表），没有会话外的「列命令」查询
            // ——`list_commands` 的契约是会话外独立查询，故维持 false。若要接，
            // 属会话内增量（缓存通告内容），不在 slash-palette 任务范围。
            commands: false,
            // `AgentAdapter::resume` 未覆写（ACP 的会话恢复不在本期范围）。
            resume: false,
            // ACP 的 `session/prompt` 走同一条 live 会话，请求通道存在。
            multi_turn: true,
        }
    }

    fn kind(&self) -> AgentKind {
        AgentKind::Custom
    }

    async fn create(&self, ctx: &AgentContext) -> Result<Box<dyn AgentSession>, AppError> {
        let wire_format = self.wire_format.unwrap_or(WireFormat::ContentLength);
        log::info!(
            "[AcpAdapter::create] agent_id={}, wire_format={:?}",
            ctx.session_id,
            wire_format
        );
        match &self.io {
            AcpIo::Spawn(cmd) => {
                let target = ExecTarget::Local;
                let program = &cmd[0];
                let args: Vec<&str> = cmd[1..].iter().map(|s| s.as_str()).collect();
                log::info!("[AcpAdapter::create] Spawning: {} {:?}", program, args);
                // 每会话独占进程：用户 env 之后写入本会话身份（边界权威）。
                let env_ref = crate::agent::chat::adapter::chat_process_env(ctx, &self.env);
                let mut child = exec::spawn(
                    &target,
                    program,
                    &args,
                    exec::SpawnSpec::new().with_env(&env_ref).kill_tree(),
                )
                .await
                .map_err(|e| {
                    log::error!("[AcpAdapter::create] Failed to spawn: {e}");
                    AppError::Io(format!("failed to spawn acp agent: {e}"))
                })?;
                // 先拆 stdio（`take_stdio` 按变异取，不会部分移动），再把 wait/kill 交出去。
                //
                // wait **必须有归属**，否则进程退出后无人 reap（僵尸）。退出码对
                // ACP 协议无用 —— stdout 关闭已是「进程没了」的信号。kill 句柄同样
                // 要活到会话结束：它保住退出收敛登记（应用退出时 kill_all_live 驱动它）。
                let (stdin, stdout, _stderr) = child.take_stdio();
                let (wait, kill_fn) = child.into_wait_and_kill();
                tokio::spawn(async move {
                    let _ = wait.await;
                    drop(kill_fn);
                });
                let stdout = stdout
                    .map(BufReader::new)
                    .ok_or_else(|| AppError::Io("acp child has no stdout".into()))?;
                let stdin = stdin.ok_or_else(|| AppError::Io("acp child has no stdin".into()))?;
                log::info!("[AcpAdapter::create] Child spawned successfully, setting up session");
                Self::create_with_io(ctx, stdout, stdin, wire_format, self.chat_capabilities())
                    .await
            }
            AcpIo::Mock => {
                // In-process: a duplex pipe; one end drives run_mock_loop, the
                // other end is the ACP stdio pair seen by the session.
                let (client, mock) = tokio::io::duplex(65536);
                let (mock_reader, mock_writer) = tokio::io::split(mock);
                tokio::spawn(mock::run_mock_loop(mock_reader, mock_writer));
                let (client_reader, client_writer) = tokio::io::split(client);
                Self::create_with_io(
                    ctx,
                    BufReader::new(client_reader),
                    client_writer,
                    wire_format,
                    self.chat_capabilities(),
                )
                .await
            }
        }
    }
}

impl AcpAdapter {
    /// (initialize → session/new), initial prompt, event pump, request channel.
    async fn create_with_io<R, W>(
        ctx: &AgentContext,
        stdout: BufReader<R>,
        stdin: W,
        wire_format: WireFormat,
        caps: ChatCapabilities,
    ) -> Result<Box<dyn AgentSession>, AppError>
    where
        R: tokio::io::AsyncRead + Unpin + Send + 'static,
        W: tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let session_id = ctx.session_id.clone();

        // ── Handshake: initialize → session/new ───────────────────────────
        let (req_tx, mut req_rx) = mpsc::channel::<SessionRequest>(64);
        let pending = Arc::new(Mutex::new(HashMap::<String, i64>::new()));

        let mut writer = stdin;
        let init = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "clientCapabilities": {
                    "promptCapabilities": { "image": false, "audio": false, "embeddedContext": false },
                    // 声明支持 boolean 形态的会话配置项。
                    //
                    // 规范强制：agent **MUST NOT** 下发 `type: "boolean"` 的
                    // configOptions，除非客户端在这里声明过；`{}` 即「支持」。
                    // 不声明的话，`model_config` 里的开关类参数（如 fast_mode）
                    // 会整批消失，表现为「控件本来就不该有」。
                    "session": { "configOptions": { "boolean": {} } }
                }
            }
        });
        log::info!("[AcpAdapter::create_with_io] Sending initialize");
        writer
            .write_all(&encode_frame(&init.to_string(), wire_format))
            .await
            .map_err(|e| AppError::Io(format!("acp initialize write: {e}")))?;

        let mut reader = stdout;
        // Drain until we see the response to id=1 (initialize).
        let init_response = wait_for_response(&mut reader, 1, wire_format)
            .await
            .map_err(|e| AppError::Io(format!("acp initialize handshake failed: {e}")))?;
        log::info!(
            "[AcpAdapter::create_with_io] Initialize response: {:?}",
            init_response
        );

        let new_session = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "session/new",
            "params": { "cwd": ctx.cwd, "mcpServers": [] }
        });
        log::info!("[AcpAdapter::create_with_io] Sending session/new");
        writer
            .write_all(&encode_frame(&new_session.to_string(), wire_format))
            .await
            .map_err(|e| AppError::Io(format!("acp session/new write: {e}")))?;
        let session_id_resp = wait_for_response(&mut reader, 2, wire_format)
            .await
            .map_err(|e| AppError::Io(format!("acp session/new handshake failed: {e}")))?;
        log::info!(
            "[AcpAdapter::create_with_io] session/new response: {:?}",
            session_id_resp
        );

        // Prefer the server-issued session id; fall back to ours.
        // OpenCode returns sessionId at the top level of the response.
        let acp_sid = session_id_resp
            .get("sessionId")
            .and_then(|v| v.as_str())
            .unwrap_or(&session_id)
            .to_string();

        // 会话配置项（模型列表的唯一来源）。解析失败要降级为空，**不能**中断会话：
        // Gemini / Kimi 实测根本不发这个字段，缺失是正常情况。
        let config_options = acp_config::parse_config_options(&session_id_resp);
        log::info!(
            "[AcpAdapter::create_with_io] configOptions: {} entries (categories: {:?})",
            config_options.len(),
            config_options
                .iter()
                .map(|o| o.category.as_deref().unwrap_or("<none>"))
                .collect::<Vec<_>>()
        );
        // 会话级配置状态：事件泵（读 / 被 agent 主动改）与请求通道（写）共享。
        let configs = Arc::new(acp_config::ConfigOptionsState::new(config_options.clone()));
        let configs_for_event = Arc::clone(&configs);
        let configs_for_req = Arc::clone(&configs);

        // ── Switch model before the first prompt, if one was chosen ───────
        // 新会话是最容易被忽略的一条路径：`build_context` 把 model_id 放进了 ctx，
        // 但握手后直接发 prompt 的话，用户在打开 Chat 时选的模型**不生效** —— 要等
        // 到第二轮（走 Turn）才会切过去。这是 AC5 的一半，不能漏。
        if let Some(model_id) = ctx.model_id.as_deref() {
            match configs.switch_model_frames(next_rpc_id(), &acp_sid, model_id) {
                acp_config::ModelSwitch::Frame(frame) => {
                    log::info!(
                        "[AcpAdapter::create_with_io] switching model to {model_id} before first prompt"
                    );
                    writer
                        .write_all(&encode_frame(&frame.to_string(), wire_format))
                        .await
                        .map_err(|e| AppError::Io(format!("acp set_config_option write: {e}")))?;
                }
                acp_config::ModelSwitch::AlreadySet => {
                    log::info!(
                        "[AcpAdapter::create_with_io] model {model_id} already active, skipping"
                    );
                }
                acp_config::ModelSwitch::Unsupported => {
                    log::info!(
                        "[AcpAdapter::create_with_io] agent has no model selector; ignoring model_id"
                    );
                }
            }
        }

        // ── Send the initial prompt, then start the pump ──────────────────
        if !ctx.prompt.is_empty() {
            let prompt = serde_json::json!({
                "jsonrpc": "2.0",
                "id": next_rpc_id(),
                "method": "session/prompt",
                "params": {
                    "sessionId": acp_sid,
                    "prompt": [ { "type": "text", "text": ctx.prompt } ]
                }
            });
            writer
                .write_all(&encode_frame(&prompt.to_string(), wire_format))
                .await
                .map_err(|e| AppError::Io(format!("acp prompt write: {e}")))?;
        }

        // ── Event pump ────────────────────────────────────────────────────
        let (event_tx, event_rx) = mpsc::channel(64);
        let sid = session_id.clone();
        let pending_pump = Arc::clone(&pending);
        // ctx 是借用引用，闭包需持有 owned 快照（避免 E0521 借用逃逸）。
        let ctx_cwd = ctx.cwd.clone();
        let ctx_project_name = ctx.project_name.clone();
        let ctx_env = ctx.env.clone();
        let ctx_skills = ctx.skills.clone();
        let ctx_files = ctx.files.clone();
        let ctx_mode = ctx.mode.clone();
        let ctx_agent_id = ctx.agent_id.clone();
        let ctx_workspace_key = ctx.workspace_key();
        tokio::spawn(async move {
            // SessionStart + ContextInit emitted immediately by the adapter
            // (lifecycle contract, independent of the agent's own output).
            let _ = event_tx
                .send(StreamEvent::SessionStart {
                    session_id: sid.clone(),
                    agent: ctx_agent_id,
                    model: None,
                    config_options: configs_for_event.snapshot(),
                    // 由适配器能力快照派生 —— 不再手填（见 Capabilities 的文档）。
                    capabilities: Capabilities::from_chat_capabilities(caps, false, false),
                })
                .await;
            let _ = event_tx
                .send(StreamEvent::ContextInit {
                    session_id: sid.clone(),
                    manifest: ContextManifest {
                        cwd: ctx_cwd,
                        project_name: ctx_project_name,
                        env: ctx_env,
                        skills: ctx_skills,
                        files: ctx_files,
                        mode: ctx_mode,
                        workspace_key: ctx_workspace_key,
                    },
                })
                .await;

            let mut buf: Vec<u8> = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                match reader.read(&mut chunk).await {
                    Ok(0) | Err(_) => break, // EOF / transport error
                    Ok(n) => {
                        buf.extend_from_slice(&chunk[..n]);
                        while let Some((body, consumed)) = try_decode_frame(&buf, wire_format) {
                            buf.drain(..consumed);
                            log::debug!("[AcpAdapter event pump] received frame: {body}");
                            for ev in handle_inbound(&body, &sid, &pending_pump, &configs_for_event)
                            {
                                log::debug!(
                                    "[AcpAdapter event pump] translated to event: {:?}",
                                    ev
                                );
                                // agent 主动变更配置 → 同步到共享状态，否则后续的写请求
                                // 会拿过期的 configId / 当前值做判断。
                                if let StreamEvent::ConfigOptionUpdate { config_options, .. } = &ev
                                {
                                    configs_for_event.replace(config_options.clone());
                                }
                                if event_tx.send(ev).await.is_err() {
                                    return;
                                }
                            }
                        }
                    }
                }
            }
            // Stream closed → session done.
            let _ = event_tx
                .send(StreamEvent::SessionDone {
                    session_id: sid,
                    reason: DoneReason::Completed,
                })
                .await;
        });

        // ── Request channel: page → agent ─────────────────────────────────
        let pending_req = Arc::clone(&pending);
        let acp_sid_req = acp_sid.clone();
        let wire_format_req = wire_format;
        tokio::spawn(async move {
            while let Some(req) = req_rx.recv().await {
                let frames = request_to_jsonrpc(
                    &acp_sid_req,
                    &req,
                    &pending_req,
                    wire_format_req,
                    &configs_for_req,
                );
                let mut failed = false;
                for msg in frames {
                    if writer
                        .write_all(&encode_frame(&msg.to_string(), wire_format))
                        .await
                        .is_err()
                    {
                        failed = true;
                        break;
                    }
                }
                if failed {
                    break;
                }
            }
        });

        Ok(Box::new(AcpSession {
            event_rx,
            request_tx: req_tx,
            // 普通 chat 保持 None（既有行为）；ephemeral（无会话翻译回退）暴露
            // native id，供 session_once 登记进 hook 静音集合。
            resume: ctx.ephemeral.then(|| acp_sid.clone()),
        }))
    }
}
