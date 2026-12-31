use super::super::eventurl::question_reply_url;
use super::super::protocol::ServeProtocol;

/// POST 一个 serve 回执并**校验响应**（approve / question reply / prompt 共用）。
///
/// 为什么不能只判 `Err`（实测 opencode 1.19.0）：
/// - reqwest 默认对 4xx/5xx 返回 `Ok` → `404 QuestionNotFoundError` 会被当成投递成功；
/// - serve 对**未匹配路由**回落 SPA `index.html`（`200 + text/html`）→ 连状态码都是绿的。
///
/// 两者叠加的故障形态：用户点了「回答」，Neeko 记一条成功日志都没有，agent 永久挂起。
pub(super) async fn post_serve(
    client: &reqwest::Client,
    url: &str,
    body: Option<&serde_json::Value>,
    what: &str,
) {
    let request = match body {
        Some(body) => client.post(url).json(body),
        None => client.post(url),
    };
    match request.send().await {
        Ok(resp) => {
            let status = resp.status();
            let html_fallback = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.contains("text/html"));
            if !status.is_success() || html_fallback {
                log::warn!(
                    "[ServeAdapter] {what} 未生效: HTTP {status} html_fallback={html_fallback} {url}"
                );
            }
        }
        Err(e) => log::warn!("[ServeAdapter] {what} 请求失败: {e} {url}"),
    }
}

/// 提问回执 URL，按协议分叉。
///
/// | 版本 | 形状 | directory |
/// | --- | --- | --- |
/// | V1 | `/question/{rid}/reply?directory=` | **必填**（serve 按目录分片路由，缺失即 404） |
/// | V2 | `/api/session/{sid}/form/{fid}/reply` | 不需要（会话已绑定目录） |
pub(super) fn question_reply_url_for(
    protocol: ServeProtocol,
    base_url: &str,
    directory: &str,
    serve_sid: &str,
    request_id: &str,
) -> String {
    match protocol {
        ServeProtocol::V1 => question_reply_url(base_url, directory, request_id),
        ServeProtocol::V2 => format!(
            "{base_url}{}",
            protocol.question_reply_path(serve_sid, request_id)
        ),
    }
}

/// 取 V2 提问回执的字段 key（由 pump 在 `form.created` 时登记）。
///
/// 取不到时回退 `"q0"` —— 2.0 的默认字段命名就是 `q0`。宁可让服务端以
/// `unknown field` 拒绝（有日志、可查），也不要静默不发（用户点了提交却毫无反应）。
pub(super) fn pending_form_field_key(
    conn_forms: &std::sync::Mutex<std::collections::HashMap<String, String>>,
    form_id: &str,
) -> String {
    conn_forms
        .lock()
        .ok()
        .and_then(|m| m.get(form_id).cloned())
        .unwrap_or_else(|| "q0".to_string())
}
