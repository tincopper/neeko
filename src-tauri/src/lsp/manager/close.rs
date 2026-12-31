//! 会话关闭：唯一的 `shutdown` → `exit` 序列、停用定时器与应用退出预算。

use std::sync::Arc;
use std::time::Duration;

use crate::lsp::session::LspSession;
use crate::AppError;

use super::core::{
    session_key, LspManager, SessionCloseNotice, APP_QUIT_GRACE_BUDGET,
    DEFAULT_DEACTIVATE_STOP_SECS,
};

/// 关闭一个 LSP 会话的**唯一**序列（LSP 规范顺序，三步全部有界）：
/// `shutdown` **request** → 等响应 → `exit` notification → 等进程自行退出 → 兜底 kill。
///
/// 为什么必须是唯一实现：这两条入口各自拼装过一次，其中一条把 `shutdown` 当
/// notification 发、10ms 后就杀进程 —— jdtls 的 Eclipse workspace 快照因此在
/// checkpoint 窗口被 SIGKILL 截断，下次启动直接 `Application error` 退出
/// （现场见 `.trellis/tasks/11-12-lsp-graceful-shutdown/research/`）。
///
/// 阻塞语义：本函数最多阻塞**一个** `shutdown_grace`（该值是整个序列的总时长，
/// 不是每步各一份），**只能**在 `spawn_blocking` / 专用线程里调用（红线 3）。
/// 任一步失败都不得提前返回 —— 那会留下「终态已落、进程仍活着」的孤儿，继续持着
/// workspace 锁。
pub(crate) fn shutdown_and_exit(session: LspSession) {
    // 宽限是插件数据，创建会话时已落到会话上（关闭路径不回查插件表）。
    let grace = session.shutdown_grace;
    shutdown_and_exit_with(session, grace);
}

/// 同上，但用调用方给的**总**预算（应用退出路径要按剩余时间切片）。
///
/// 预算是整个序列的上界：进入时折成一次绝对 `deadline`，两步各取剩余额度。
/// 把同一个值分别喂给两步会把上界刷成 `2×budget`（审计 lifecycle #5 / channel D11）——
/// 退出窗口的真实上界必须与代码声明一致。
pub(crate) fn shutdown_and_exit_with(mut session: LspSession, budget: std::time::Duration) {
    let project_path = session.project_path.clone();
    let language_id = session.language_id.clone();
    let deadline = std::time::Instant::now() + budget;
    let remaining = || deadline.saturating_duration_since(std::time::Instant::now());

    match session.send_shutdown_request_bounded(remaining()) {
        Ok(_) => log::info!("[LSP] Shutdown request acknowledged for {project_path}:{language_id}"),
        Err(e) => log::warn!("[LSP] Shutdown request failed for {project_path}:{language_id}: {e}"),
    }

    // `exit` 是通知；服务器可能已经退出 → 写失败属正常，不得提前返回。
    if let Err(e) = session.send_notification_raw("exit", serde_json::json!({})) {
        log::debug!("[LSP] exit notification not delivered for {project_path}:{language_id}: {e}");
    }

    // 剩余额度可能已归零（响应等待吃满预算）：此时 `wait_exit(0)` 立即返回 false，
    // 直接进兜底 kill —— 序列仍是有界的。
    let grace = remaining();
    let exited_in_grace = match session.child.as_mut() {
        Some(child) => child.wait_exit(grace),
        // 无进程句柄（测试夹具 / 已收敛）→ 没有可杀的对象
        None => true,
    };
    if exited_in_grace {
        log::info!("[LSP] Server exited after exit notification: {project_path}:{language_id}");
    } else {
        log::warn!(
            "[LSP] Server still alive after {grace:?} grace; killing: {project_path}:{language_id}"
        );
        session.kill_child();
    }
    log::info!(
        "[LSP] Closed session in {:?}: {project_path}:{language_id}",
        budget.saturating_sub(remaining())
    );
}

impl LspManager {
    /// Close an LSP session for a project and language.
    ///
    /// 宣告结束：前端收到 `stopped` 即清该项目的诊断副本（design.md M1 矩阵）。
    ///
    /// 接收器是 `&Arc<Self>`：关闭序列要拿 per-key 创建门并在阻塞池里跑完才释放，
    /// 门本身活在 manager 上（`creation_locks`），阻塞任务需要一份 `Arc` 才能持有它。
    pub fn close_session(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
    ) -> Result<(), AppError> {
        self.close_session_impl(project_path, language_id, SessionCloseNotice::Announce);
        Ok(())
    }

    /// 重启专用关闭：落终态、**不宣告** `stopped`、**保留**文档登记与所有权，且
    /// **等关闭序列收口**再返回。
    ///
    /// 第一性原理：`stopped` 是"该语言的会话就此结束"的宣告；而重启是**替换**——
    /// 该语言的服务从未真正缺席。若中途宣告结束：① 状态栏 chip 被过滤掉（stopped
    /// 不展示）再被 starting 拉起，用户看到闪断（jdtls 重启可达数十秒）；② 前端
    /// 把诊断整块清空，出现"旧会话已清、新会话未报"的空窗。终态仍必须落：reader
    /// 线程随后退出不得被误判为崩溃（否则闪 error）。
    ///
    /// **为何必须 await**：调用方紧接着创建新会话，而 LSP 服务器共享磁盘上的会话
    /// 数据目录（jdtls 的 `-data` 带 workspace 锁）。不等旧进程退出就建新的，等于
    /// 让两个 jdtls 抢同一把锁 —— 新会话必然起不来。序列本身有界，所以等待有界。
    pub async fn close_session_for_restart(&self, project_path: &str, language_id: &str) {
        // **必须在早退之前清**：创建失败时根本没有 session，下面 `let Some(..) else`
        // 会直接返回 —— 而显式重启（chip Retry / Restart All）正是用户「再来一次」的
        // 唯一意图信号，不在此清缓存等于让 Retry 在冷却窗口内变成空操作（I5 可恢复）。
        self.creation_failures
            .clear(&session_key(project_path, language_id));
        let Some(session) =
            self.take_for_close(project_path, language_id, SessionCloseNotice::Silent)
        else {
            return;
        };
        if let Err(e) = self
            .runtime
            .spawn_blocking(move || shutdown_and_exit(session))
            .await
        {
            log::warn!("[LSP] Restart close task failed for {project_path}:{language_id}: {e}");
        }
    }

    /// 从 store 摘除会话并落终态（不跑序列）。
    ///
    /// 终态必须先于序列落下：reader 线程随后退出据此静默，否则优雅关闭会闪 error。
    ///
    /// **摘除粒度按 notice 分派**（这是「替换」与「结束」的差异所在）：
    /// - `Announce`（用户 stop / 项目停用）→ `close_session`：登记表 / 所有权 /
    ///   streak 全清，下次打开重新 didOpen。
    /// - `Silent`（重启 / 崩溃重试）→ `take_session`：**只摘会话对象**，登记表与
    ///   所有权活到新会话 —— 否则新会话建好后的 `reopen_documents` 恒重放 0 条
    ///   （服务器端文档消失 ⇒ 无诊断无补全），且所有权守卫失效（后端会按磁盘文本
    ///   代开编辑器里的未保存缓冲区 ⇒ 诊断坐标整体错位）。
    fn take_for_close(
        &self,
        project_path: &str,
        language_id: &str,
        notice: SessionCloseNotice,
    ) -> Option<LspSession> {
        let key = session_key(project_path, language_id);
        let session = match notice {
            SessionCloseNotice::Announce => self.session_store.close_session(&key),
            SessionCloseNotice::Silent => self.session_store.take_session(&key),
        }?;
        match notice {
            SessionCloseNotice::Announce => session.close(),
            // 静默替换：相位落终态（reader 退出据此静默），事件刻意不发。
            SessionCloseNotice::Silent => session.close_silently(),
        };
        Some(session)
    }

    fn close_session_impl(
        self: &Arc<Self>,
        project_path: &str,
        language_id: &str,
        notice: SessionCloseNotice,
    ) {
        let key = session_key(project_path, language_id);
        // 用户 Stop = 「结束」：下次请求重新尝试（失败记录不得跨显式停止存活）。
        self.creation_failures.clear(&key);
        let this = Arc::clone(self);
        let project_path = project_path.to_string();
        let language_id = language_id.to_string();
        // 序列本体在 [`shutdown_and_exit`]（唯一实现）；阻塞只能在阻塞线程里。
        //
        // **持 per-key 创建门**（与 `get_or_create_session` 慢路径同一把）：
        // `take_for_close` 把会话从 store 摘除，而摘除就等于向后续请求宣告「可以重建
        // 了」。若不等序列收口就放行创建，新服务器会在旧进程仍持 workspace 锁时
        // spawn（jdtls 的两个实例抢同一把 `-data` 锁 → 新会话 initialize 无响应）。
        // 门必须在 `take_for_close` **之前**拿：否则「摘除 → 抢门」之间仍有窗口。
        self.runtime.spawn_blocking(move || {
            let gate = this.creation_gate(&key);
            let _gate_guard = gate.lock();
            if let Some(session) = this.take_for_close(&project_path, &language_id, notice) {
                shutdown_and_exit(session);
            }
            // `_gate_guard` 随闭包结束（= 序列收口后）释放。
        });
    }

    /// Close every LSP session belonging to `project_path`.
    ///
    /// 每个 key 各自持**创建门**（与 `get_or_create_session` 同一把）跑完序列，
    /// 保证「停用 → 立刻重开」不会让新旧服务器在同一个 workspace 锁上相遇
    /// （审计 lifecycle #3）。
    pub fn close_sessions_for_project(self: &Arc<Self>, project_path: &str) {
        let languages = self
            .session_store
            .session_language_ids_for_project(project_path);

        if !languages.is_empty() {
            let this = Arc::clone(self);
            let project_path_owned = project_path.to_string();
            // 串行复用同一条有界序列：并发关闭只会把多个 JVM 的 checkpoint 挤在同一窗口。
            self.runtime.spawn_blocking(move || {
                for language_id in languages {
                    let key = session_key(&project_path_owned, &language_id);
                    let gate = this.creation_gate(&key);
                    let gate_guard = gate.lock();
                    // 优雅关闭（项目停用）：落终态 + 发 `stopped`（同 close_session）。
                    if let Some(session) = this.take_for_close(
                        &project_path_owned,
                        &language_id,
                        SessionCloseNotice::Announce,
                    ) {
                        shutdown_and_exit(session);
                    }
                    drop(gate_guard);
                }
            });
        }

        // 确定性驱逐：该项目的诊断键全部摘除；此后旧句柄的迟到写入落进孤儿条目，
        // 不会复活键（生代隔离）。
        self.attempt_diag.evict_project(project_path);
        // 创建失败记录也必须按项目驱逐：失败尝试没有会话对象，上面「逐 key 关闭」
        // 遍历不到它（那只走**活会话**的语言列表）—— 项目停用即「下次激活重新试」。
        self.creation_failures.evict_project(project_path);
        log::info!(
            "[LSP] Closed all sessions for deactivated project: {}",
            project_path
        );
    }

    /// Invalidate any pending deactivate timer for this project.
    pub fn cancel_deactivate(&self, project_path: &str) {
        if let Ok(mut gens) = self.deactivate_gens.lock() {
            let entry = gens.entry(project_path.to_string()).or_insert(0);
            *entry = entry.saturating_add(1);
        }
        log::debug!("[LSP] Cancelled deactivate timer for {}", project_path);
    }

    /// After leaving a project, schedule session teardown in DEACTIVATE_STOP_SECS.
    pub fn schedule_deactivate(self: &Arc<Self>, project_path: String) {
        let my_gen = {
            if let Ok(mut gens) = self.deactivate_gens.lock() {
                let entry = gens.entry(project_path.clone()).or_insert(0);
                *entry = entry.saturating_add(1);
                *entry
            } else {
                0
            }
        };

        let stop_secs = self
            .deactivate_stop_secs
            .lock()
            .map(|x| *x)
            .unwrap_or(DEFAULT_DEACTIVATE_STOP_SECS);
        let this = Arc::clone(self);
        let pp = project_path.clone();
        self.runtime.spawn(async move {
            tokio::time::sleep(Duration::from_secs(stop_secs)).await;
            let current = this
                .deactivate_gens
                .lock()
                .map(|g| g.get(&pp).copied().unwrap_or(0))
                .unwrap_or(0);
            if current == my_gen {
                this.close_sessions_for_project(&pp);
            }
        });
        log::info!(
            "[LSP] Scheduled deactivate in {}s for project {}",
            stop_secs,
            project_path
        );
    }

    /// Close all active LSP sessions（**应用退出**路径）。
    ///
    /// 与其它入口共用同一条序列，但预算与时机不同：
    /// 1. **同步跑完**：上层 `run_cleanup_and_exit` 在 join 完所有清理任务后立刻
    ///    `process::exit(0)`，在这里 spawn 出去的工作根本来不及跑（"退出即硬杀"
    ///    就是这么形成的）；本函数已经在专用 `shutdown-lsp` 线程上，可以阻塞。
    /// 2. **共享总预算**：退出不能被 `N × 2 × grace` 拖住（jdtls 单个就 20s），
    ///    按剩余时间切片；预算用尽则兜底 kill（磁盘上的 workspace 宁可下次重建，
    ///    也不能让用户等半分钟退出）。
    pub fn close_all_sessions(&self) {
        let sessions = self.session_store.close_all();
        if sessions.is_empty() {
            return;
        }
        let started = std::time::Instant::now();
        let deadline = started + APP_QUIT_GRACE_BUDGET;
        for session in sessions {
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                let mut session = session;
                log::warn!(
                    "[LSP] quit budget exhausted; killing {}:{}",
                    session.project_path,
                    session.language_id
                );
                session.kill_child();
                continue;
            }
            let budget = session.shutdown_grace.min(remaining);
            shutdown_and_exit_with(session, budget);
        }
        log::info!(
            "[LSP] Closed all sessions for app exit in {:?}",
            started.elapsed()
        );
    }

    /// Stop every active session for a project (keeps profile cache).
    pub fn stop_all_sessions_for_project(self: &Arc<Self>, project_path: &str) {
        // 停止全部 = 「下次重新试」：没有会话对象的失败记录一并清掉。
        self.creation_failures.evict_project(project_path);
        let languages = self
            .session_store
            .session_language_ids_for_project(project_path);
        for lid in languages {
            let _ = self.close_session(project_path, &lid);
        }
    }
}
