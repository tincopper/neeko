//! 会话创建：per-key 串行门、快 / 慢路径与失败冷却。

use std::sync::Arc;

use crate::lsp::session::emit_session_error;
use crate::lsp::session_factory::SessionBuildRequest;
use crate::AppError;

use super::core::{creation_failure_message, session_key, LspManager};
use super::metadata::schedule_metadata_observation;

impl LspManager {
    /// Return the creation gate for a session key, creating it on first use.
    /// Only the map lookup-or-insert holds the map lock (short critical
    /// section); the returned gate serializes the slow creation path below.
    pub(super) fn creation_gate(&self, key: &str) -> Arc<parking_lot::Mutex<()>> {
        let mut gates = self.creation_locks.lock();
        Arc::clone(
            gates
                .entry(key.to_string())
                .or_insert_with(|| Arc::new(parking_lot::Mutex::new(()))),
        )
    }

    /// Get an existing session or create a new one for the given project and language.
    pub fn get_or_create_session(
        &self,
        project_path: &str,
        language_id: &str,
        document_uri: Option<&str>,
    ) -> Result<String, AppError> {
        let key = session_key(project_path, language_id);

        // Fast path: alive session returns without touching the gate.
        //
        // 这里**不需要**清冷却缓存：记录只在「慢路径失败」时写入，而慢路径成功会清
        // （单写点，见下方 `match &outcome`）；会话活着 ⇒ 上一次尝试成功 ⇒ 记录已被清。
        // 加一条 clear 等于在最高频路径（每条 didOpen/didChange/hover）上加一次锁，
        // 且与「成功即清」形成两个写点。
        if self.session_store.is_alive(&key) {
            return Ok(key);
        }

        // Slow path: serialize per-key creation. The gate is held across the
        // whole `LspSession::new` below (this runs on a spawn_blocking
        // thread, so blocking is by design): a second concurrent caller for
        // the same key blocks here, then hits the recheck and returns without
        // spawning a duplicate server.
        let gate = self.creation_gate(&key);
        let _creation_guard = gate.lock();

        // Recheck under the gate (double-checked locking): the winner's
        // session is now visible（同上：不需要清冷却缓存 —— 赢家成功时已清）。
        if self.session_store.is_alive(&key) {
            return Ok(key);
        }

        // I4（记忆）：冷却窗口内直接返回**同一份**错误文案 —— 零探测 / 零 spawn，
        // 也**不** `begin`（不重置该键的诊断证据：用户点 View logs 看到的仍是那次
        // 真实尝试的日志）。必须早于 `attempt_diag.begin`。
        let now = std::time::Instant::now();
        if let Some(message) = self.creation_failures.lookup(&key, now) {
            log::debug!(
                "[LSP] creation failure for {key} is still cooling down; skipping probe/spawn"
            );
            return Err(AppError::Lsp(message));
        }

        let outcome = self.create_session_slow_path(project_path, language_id, document_uri, &key);
        // 单写点：失败记冷却、成功清缓存 —— 新增 Err 返回点不必各自记账
        // （与 `attempt_diag` 的终态单写者同一原则）。
        // 冷却从**失败时刻**起算：慢路径可能跑了整段 spawn + 握手（秒级），用进入前
        // 那个 `now` 会让窗口被这次尝试的耗时吃掉。
        match &outcome {
            Ok(_) => self.creation_failures.clear(&key),
            Err(e) => self.creation_failures.record(
                &key,
                project_path,
                &creation_failure_message(e),
                std::time::Instant::now(),
            ),
        }
        outcome
    }

    /// `get_or_create_session` 的慢路径本体（已持 per-key 创建门、已过冷却判据）。
    fn create_session_slow_path(
        &self,
        project_path: &str,
        language_id: &str,
        document_uri: Option<&str>,
        key: &str,
    ) -> Result<String, AppError> {
        // Slow path: create the session holding only the per-key gate (never
        // the sessions lock, which `is_alive`/`insert` take briefly).
        //
        // `begin` 只允许出现在这里（慢路径、二次 recheck 之后、插件解析之前）：
        // fast path / 并发输家重置生代会清空活会话日志（每条 hover / didOpen /
        // didChange 都会先调本函数）。
        let diag = self.attempt_diag.begin(key, project_path);

        let plugin = match self.plugin_manager.resolve_by_language(language_id) {
            Some(plugin) => plugin,
            None => {
                let error = AppError::Lsp(format!(
                    "No LSP plugin registered for language: {}",
                    language_id
                ));
                diag.record_failure(&error.to_string());
                return Err(error);
            }
        };

        // AppHandle 不再由 manager 强制：装配端口自行决定是否需要它
        //（生产实现缺失时报 "AppHandle not set"，行为与既有错误契约一致）。
        let app_handle = match self.app_handle.lock() {
            Ok(handle) => handle.clone(),
            Err(e) => {
                let error = AppError::Lsp(e.to_string());
                diag.record_failure(&error.to_string());
                return Err(error);
            }
        };

        let diag_bus = Arc::new(self.diag_bus.clone());
        // 先取 transport：装配失败时还要靠它把 error 事件送到前端。
        let transport = match self.session_factory.transport(app_handle.as_ref()) {
            Ok(transport) => transport,
            Err(e) => {
                diag.record_failure(&e.to_string());
                return Err(e);
            }
        };
        let exec_target = match self.require_project_exec_target(project_path) {
            Ok(target) => target,
            Err(e) => {
                diag.record_failure(&e.to_string());
                return Err(e);
            }
        };
        // 会话根由插件数据决定（`RootScope`）：文档定根的插件（如 TS 家族）会取
        // 文档所在的最近工程目录，让 typescript-language-server 能解析到
        // `node_modules/typescript`；其余插件保持项目根。
        let workspace_root =
            crate::lsp::session::root::resolve_session_root(project_path, document_uri, &plugin);

        // 服务器写回观测（只读）：**spawn 前**拍基线快照。本函数已跑在阻塞池上
        // （`spawn_blocking`），故这里直接读盘（红线 3）。
        //
        // 注意观测窗口：jdtls 的 Maven 导入是 `initialize` 响应**之后**才调度的异步
        // job，实测 `.classpath` 的 mtime 比握手完成晚约 5 秒 —— 所以真正的 diff
        // 不能在这里做，必须等服务器安静下来（见 `schedule_metadata_observation`）。
        let metadata_watch = crate::lsp::project_metadata::MetadataWatch::new(
            workspace_root.as_path(),
            &exec_target,
        );
        // 观测任务要用的执行环境：`exec_target` 随后被 move 进装配请求，
        // 故在此留一份（`ExecTarget: Clone`，内容是几个 String）。
        let exec_target_for_watch = exec_target.clone();

        let session = match self.session_factory.build(SessionBuildRequest {
            app_handle,
            plugin: &plugin,
            project_path,
            workspace_root: &workspace_root,
            diag_bus,
            transport: Arc::clone(&transport),
            exec_target,
            diagnostics: Arc::clone(&diag),
            // 生效设置：插件默认 ← 用户覆盖。构造点唯一（`settings_model_for`），
            // 与设置推送共用 —— 两处各拼一遍就会让「推的值」与「答的值」分叉。
            settings: self.settings_model_for(language_id),
        }) {
            Ok(s) => s,
            // 创建失败（spawn / install / initialize）：`starting` 可能已发（init 失败
            // 时）也可能未发（spawn 失败时）——统一补发 `error`，前端据此展示
            // message + 重试入口（design.md M2 错误矩阵：启动异常 → failed + 重试）。
            Err(e) => {
                // 终态单写者：装配期失败由 manager 经**本次尝试的句柄**落账
                //（session 内部只写 log 证据，不写 outcome）。
                diag.record_failure(&e.to_string());
                emit_session_error(
                    transport.as_ref(),
                    project_path,
                    language_id,
                    &e.to_string(),
                );
                return Err(e);
            }
        };

        // Defensive: unreachable while the gate is held (no other thread can
        // be creating this key), but if a session appeared anyway, drop the
        // just-built one — its Drop→kill reaps the child — and use the key.
        if self.session_store.is_alive(key) {
            return Ok(key.to_string());
        }
        let open_count = self
            .session_store
            .reopen_documents(key, |uri, lang, ver, text| {
                let params = serde_json::json!({
                    "textDocument": {
                        "uri": uri,
                        "languageId": lang,
                        "version": ver,
                        "text": text,
                    }
                });
                session
                    .send_notification_raw("textDocument/didOpen", params)
                    .is_ok()
            });
        log::info!(
            "[LSP] Session {} created for {} (re-opened {} doc(s))",
            key,
            plugin.server_binary,
            open_count
        );
        // 观测任务只需「在途进度集合」这一个句柄 —— 不持有 manager（低耦合：
        // 后台任务与编排对象之间没有反向依赖，也就没有循环引用/生命周期纠缠）。
        let progress_for_watch = Arc::clone(&session.in_flight_progress);
        self.session_store.insert(key.to_string(), session);
        diag.record_success();
        // 写回观测：**等服务器安静下来**再 diff（不是握手后立刻）。
        // 排进阻塞池 —— 里面既有 `std::fs` 也有 `git` 子进程（红线 3）。
        if let Some(watch) = metadata_watch {
            schedule_metadata_observation(
                Arc::clone(&diag),
                Arc::new(watch),
                exec_target_for_watch,
                progress_for_watch,
            );
        }
        Ok(key.to_string())
    }
}
