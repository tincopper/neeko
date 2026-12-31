//! 请求派发：用户意图请求 vs 观察请求的失败策略，以及重启预算。

use std::sync::Arc;

use serde_json::Value;

use crate::lsp::session::do_send_request;
use crate::lsp::session::emit_session_error;
use crate::lsp::transport::LspTransport;
use crate::AppError;

use super::core::{
    compute_restart_delay, session_key, LspManager, RequestPolicy, MAX_RESTART_COUNT,
    RESTART_BASE_DELAY_MS,
};

impl LspManager {
    /// 会话事件的出口：优先复用该键**活会话自带的** transport，否则向装配端口要一个。
    ///
    /// 预算耗尽 / 装配失败这类「会话可能已不在」的路径也需要一条通道把 error 送到
    /// 前端（重试入口的数据源）。装配端口缺失 `AppHandle` 时退化为 `None` —— 此时
    /// 错误仍经 `Err` 上抛，不会被静默吞掉。
    fn event_transport(&self, key: &str) -> Option<Arc<dyn LspTransport>> {
        if let Some(transport) = self
            .session_store
            .with_session(key, |s| Arc::clone(&s.transport))
        {
            return Some(transport);
        }
        let app_handle = self.app_handle.lock().ok().and_then(|h| h.clone());
        self.session_factory.transport(app_handle.as_ref()).ok()
    }

    /// Send an LSP request asynchronously, restarting the session if needed.
    ///
    /// `is_probe` marks best-effort decoration lookups (e.g. the link-highlight
    /// probe that reuses `textDocument/definition`): probes are single-flight
    /// under a dedicated bucket, while explicit navigation is never cancelled.
    pub async fn send_request_async(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
        is_probe: bool,
    ) -> Result<Value, AppError> {
        self.send_request_with_policy(
            project_path,
            language_id,
            method,
            params,
            is_probe,
            RequestPolicy::RestartOnFailure,
        )
        .await
    }

    /// Send an **observation** request: failures never restart (nor create) the session.
    ///
    /// 第一性原理：观测不得改变被观测系统的状态。能力探测（"这个项目现在能不能用某个
    /// 后端"）是观察，不是用户意图 —— 失败时重启语言服务器会产生三个实际损害：
    /// ① 重启是重量级、用户可见的状态变更（重新导入项目，数十秒）；
    /// ② 它消耗 `restart_count` —— 那是**真故障**的预算（`MAX_RESTART_COUNT` 用尽后该
    ///    项目语言服务永久不可用），把预期内的失败（如命令未注册）记进去等于让探测
    ///    把 LSP 用坏；
    /// ③ 它违反能力端口的契约（见 `dap::java_capability`：探测不得在内部启动服务器）。
    ///
    /// 会话缺失 / 请求失败都以 `Err` 原样返回，由调用方分类（如 `BundleMissing`）。
    pub async fn send_request_observed(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, AppError> {
        self.send_request_with_policy(
            project_path,
            language_id,
            method,
            params,
            false,
            RequestPolicy::Never,
        )
        .await
    }

    /// Shared request body; `policy` decides what a failure may do to the session.
    async fn send_request_with_policy(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
        is_probe: bool,
        policy: RequestPolicy,
    ) -> Result<Value, AppError> {
        let key = session_key(project_path, language_id);

        // Fast path: extract session ingredients, drop lock before awaiting
        if self.session_store.is_alive(&key) {
            if let Some((pending, writer, inflight, budget)) =
                self.session_store.with_session(&key, |s| {
                    (
                        Arc::clone(&s.pending),
                        s.writer.clone(),
                        Arc::clone(&s.inflight),
                        s.request_timeout,
                    )
                })
            {
                match do_send_request(
                    pending,
                    writer,
                    inflight,
                    method,
                    params.clone(),
                    is_probe,
                    budget,
                )
                .await
                {
                    Ok(val) => {
                        // 一次成功请求就是「该会话可用」的证明 ⇒ streak 归零。
                        // 只在成功后清零（创造成功即清零会让崩溃循环永远绕过上限）。
                        self.session_store.clear_restart(&key);
                        return Ok(val);
                    }
                    // 请求级失败（服务器回错 / 预算内无响应）：会话健康，原样上抛。
                    // 观察类请求同样到此为止（见 `send_request_observed`）：失败不重启
                    // 会话，错误文本是探测分类的输入。
                    Err(failure)
                        if !failure.is_session_level() || policy == RequestPolicy::Never =>
                    {
                        log::warn!(
                            "[LSP] {} for {} is a request-level failure (no restart): {}",
                            method,
                            key,
                            failure
                        );
                        return Err(AppError::Lsp(failure.to_string()));
                    }
                    Err(failure) => {
                        // 只有通道不可用（会话级）才进重启路径：这是 `Will restart`
                        // 的**唯一**入口（Gate D 的 grep 判据）。
                        log::warn!(
                            "[LSP] send_request_async failed for {}, reason: {}. Will restart.",
                            key,
                            failure
                        );
                    }
                }
            }
        }

        // 观察类请求也不得"把服务器弄起来"：探测的语义是"现在能不能用"，
        // 而不是"把它弄成能用"。会话不在时直接报错，由调用方判为不可用。
        if policy == RequestPolicy::Never {
            return Err(AppError::Lsp(format!(
                "No live LSP session for {key}; the observation request was not retried"
            )));
        }

        // Restart path
        let prev_count = self.session_store.restart_count(&key);

        if prev_count >= MAX_RESTART_COUNT {
            let message = format!(
                "Max restart count ({}) exceeded for {}",
                MAX_RESTART_COUNT, key
            );
            log::warn!("[LSP] {message}");
            // 预算耗尽必须让前端可见：只有 warn 日志 + chip 仍显 Running 等于「静默
            // 把该语言弄坏」（用户既看不到文案也没有重试入口）。
            if let Some(transport) = self.event_transport(&key) {
                emit_session_error(transport.as_ref(), project_path, language_id, &message);
            }
            return Err(AppError::Lsp(message));
        }

        if prev_count > 0 {
            let delay = compute_restart_delay(prev_count, RESTART_BASE_DELAY_MS);
            log::warn!(
                "[LSP] Backoff: waiting {:?} before restart attempt {} for {}",
                delay,
                prev_count + 1,
                key
            );
            tokio::time::sleep(delay).await;
        }

        // **先关后建**：活会话会被 `get_or_create_session` 的快路径原样复用（那正是
        // 「计数器在涨、进程不换」的缺陷现场），且旧进程仍持 workspace 锁时新会话
        // 必然起不来（jdtls 的 `-data`）。序列有界且 await 收口后才返回。
        self.close_session_for_restart(project_path, language_id)
            .await;

        // Spawn session creation on the business AppRuntime blocking pool
        let this = Arc::clone(self);
        let pp = project_path.to_string();
        let lid = language_id.to_string();
        self.runtime
            .spawn_blocking(move || this.get_or_create_session(&pp, &lid, None))
            .await
            .map_err(|e| AppError::Lsp(format!("spawn_blocking join error: {}", e)))??;

        // 接账 streak：`prev_count` 是关闭前读到的值 —— 重启走 `take_session`
        // （不清 streak），而 `set_restart_count` 是**绝对值**写入，两条路径（清 / 不清）
        // 下都能把本次失败接上同一 episode。不能改成自增：一旦关闭序列里再新增清理，
        // 自增会让崩溃循环永远从 1 开始、`MAX_RESTART_COUNT` 形同虚设。
        self.session_store
            .set_restart_count(&key, prev_count.saturating_add(1));

        // Get session ingredients for the request
        if let Some((pending, writer, inflight, budget)) =
            self.session_store.with_session(&key, |s| {
                (
                    Arc::clone(&s.pending),
                    s.writer.clone(),
                    Arc::clone(&s.inflight),
                    s.request_timeout,
                )
            })
        {
            let value =
                do_send_request(pending, writer, inflight, method, params, is_probe, budget)
                    .await
                    .map_err(|e| AppError::Lsp(e.to_string()))?;
            // 重试成功同样是「会话可用」的证明 ⇒ streak 归零。
            self.session_store.clear_restart(&key);
            Ok(value)
        } else {
            Err(AppError::Lsp(format!(
                "Failed to create LSP session: {}",
                key
            )))
        }
    }

    /// Send an LSP notification to a session.
    pub fn send_notification(
        &self,
        project_path: &str,
        language_id: &str,
        method: &str,
        params: Value,
    ) -> Result<(), AppError> {
        let key = session_key(project_path, language_id);
        self.session_store
            .with_session(&key, |session| {
                session
                    .send_notification_raw(method, params)
                    .map_err(|e| AppError::Lsp(e.to_string()))
            })
            .unwrap_or_else(|| Err(AppError::Lsp(format!("No LSP session for: {}", key))))
    }
}
