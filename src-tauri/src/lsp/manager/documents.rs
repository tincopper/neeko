//! 打开文档登记表：didOpen / didChange 的唯一出口、所有权与导航预授权。

use crate::AppError;

use super::core::{did_open_action, session_key, DidOpenAction, LspManager};

impl LspManager {
    /// Register an open document for session restart recovery.
    pub fn register_open_document(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
        text: &str,
        version: i64,
    ) {
        let key = session_key(project_path, language_id);
        self.session_store.register_open_document(
            key,
            crate::lsp::session_store::OpenDocument {
                uri: uri.to_string(),
                language_id: language_id.to_string(),
                text: text.to_string(),
                version,
                // 刚拿到的文本就是 didOpen 发出的那份：干净。
                text_stale: false,
            },
        );
    }

    /// Record navigation-target uris as pre-authorized for out-of-root reads.
    ///
    /// 记账的是「跳转响应中出现过的 uri」，与**哪个方法**产出无关：definition /
    /// implementation 共用同一张表（`textDocument/implementation` 的目标同样可能位于
    /// 项目外 —— 依赖源码 / `jdt://` 虚拟 uri）。命名因此是 navigation 而不是 definition。
    pub fn record_navigation_targets(
        &self,
        project_path: &str,
        language_id: &str,
        uris: &[String],
    ) {
        if uris.is_empty() {
            return;
        }
        if let Ok(mut preauth) = self.preauth.lock() {
            preauth.record(project_path, language_id, uris);
        }
    }

    /// Whether the uri is a pre-authorized navigation target for this session.
    #[must_use]
    pub fn is_preauthorized(&self, project_path: &str, language_id: &str, uri: &str) -> bool {
        self.preauth
            .lock()
            .map(|preauth| preauth.is_authorized(project_path, language_id, uri))
            .unwrap_or(false)
    }

    /// Check whether a document is already registered as open for this session.
    pub fn is_document_open(&self, project_path: &str, language_id: &str, uri: &str) -> bool {
        let key = session_key(project_path, language_id);
        self.session_store.is_document_open(&key, uri)
    }

    /// 前端视图声明持有该文档（挂载时）。
    pub fn claim_document(&self, project_path: &str, language_id: &str, uri: &str) {
        self.session_store
            .claim_document(session_key(project_path, language_id), uri.to_string());
    }

    /// 前端视图释放持有（最后一个视图卸载时）。
    pub fn release_document(&self, project_path: &str, language_id: &str, uri: &str) {
        self.session_store
            .release_document(&session_key(project_path, language_id), uri);
    }

    /// 该文档是否正被编辑器视图持有 —— 持有期间后端**不得**代开（否则会用磁盘文本
    /// 覆盖编辑器未保存的缓冲区，服务器随即按旧文本报出错位诊断）。
    #[must_use]
    pub fn is_editor_owned(&self, project_path: &str, language_id: &str, uri: &str) -> bool {
        self.session_store
            .is_editor_owned(&session_key(project_path, language_id), uri)
    }

    /// 已登记版本号（未登记为 `None`）—— 鉴定「第二个 client 的独立计数器」用。
    #[must_use]
    pub fn open_document_version(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
    ) -> Option<i64> {
        let key = session_key(project_path, language_id);
        self.session_store.open_document_version(&key, uri)
    }

    /// `textDocument/didOpen` 的**唯一出口**：必要时先补 `didClose`，再发送、再登记。
    //
    // `previous.expect` 在 `Reopen` 分支必有值（`did_open_action` 的构造不变量）。
    #[allow(clippy::expect_used)]
    ///
    /// 为什么收敛到一处（2026-09-21 实证）：后端曾有第三条 didOpen 路径（`lsp_request`
    /// 的内联代开）绕过登记，造成同一 uri 两条 didOpen、且服务器与客户端的文档版本分叉
    /// —— 服务器用 v1 推诊断，客户端文档是 v0，被 `@codemirror/lsp-client` 的版本门整批
    /// 丢弃，表现为「Problems 面板有诊断、编辑器没有波浪线/灯泡」。任何新增的 didOpen
    /// 发送者都必须走本方法，禁止自行拼参数直发。
    pub fn send_did_open(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
        text: &str,
        version: i64,
    ) -> Result<(), AppError> {
        let previous = self.open_document_version(project_path, language_id, uri);
        log::debug!(
            "[LSP] didOpen {} v={} (previous={:?})",
            uri,
            version,
            previous
        );
        match did_open_action(previous, version) {
            DidOpenAction::PlainOpen => {}
            DidOpenAction::Reopen { version_regressed } => {
                if version_regressed {
                    // 真实回退：登记表版本高于本次 —— 保留告警（非单调写入者）。
                    log::warn!(
                        "[LSP] non-monotonic didOpen for {}: v={} < previous v={} \
                         (a second writer is tracking this document)",
                        uri,
                        version,
                        previous.expect("reopen implies a previous version")
                    );
                } else {
                    // 同版本（编辑器在后端代开后接管，v0==v0）或更高版本重开：
                    // 行为照旧（didClose+didOpen 使文本对齐），仅 debug 记录，不误报。
                    log::debug!(
                        "[LSP] didOpen for {} at v={} (editor re-open after backend pre-open)",
                        uri,
                        version
                    );
                }
                log::warn!(
                    "[LSP] duplicate didOpen for {} ({}); closing before reopening",
                    uri,
                    language_id
                );
                self.send_notification(
                    project_path,
                    language_id,
                    "textDocument/didClose",
                    serde_json::json!({ "textDocument": { "uri": uri } }),
                )?;
            }
        }
        self.send_notification(
            project_path,
            language_id,
            "textDocument/didOpen",
            serde_json::json!({
                "textDocument": {
                    "uri": uri,
                    "languageId": language_id,
                    "version": version,
                    "text": text,
                }
            }),
        )?;
        self.register_open_document(project_path, language_id, uri, text, version);
        Ok(())
    }

    /// Unregister a closed document.
    pub fn unregister_open_document(&self, project_path: &str, language_id: &str, uri: &str) {
        let key = session_key(project_path, language_id);
        self.session_store.unregister_open_document(&key, uri);
    }

    /// 登记表与服务器**同源**：`lsp_transport` 转发的 `didChange` 落到这里。
    ///
    /// 写在生产唯一路径（前端 wrapper 零调用，didChange 只经 `lsp_transport` 通用
    /// 转发）上，而不是 `send_notification` 里 —— 后者会让所有内部通知都过一遍
    /// 载荷解析。
    ///
    /// - 全量同步（`full_text = Some`）→ 文本 + 版本都更新；
    /// - 增量同步（`None`）→ 只推版本，文本标记为可能陈旧；
    /// - 未登记的 uri → 不造条目（登记表 = 我们确实 didOpen 过的文档）。
    pub fn record_document_change(
        &self,
        project_path: &str,
        language_id: &str,
        uri: &str,
        version: i64,
        full_text: Option<&str>,
    ) {
        let key = session_key(project_path, language_id);
        if !self
            .session_store
            .update_open_document(&key, uri, version, full_text)
        {
            log::debug!(
                "[LSP] didChange for unregistered uri {uri} (registry only tracks didOpen'd docs)"
            );
        }
    }
}
