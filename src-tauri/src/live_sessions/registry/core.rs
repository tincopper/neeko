//! Live session 注册表：**内存唯一事实** + 写穿持久化。
//!
//! # 不变量
//!
//! 1. 状态只能经信号改变：直接信号走 [`Registry::apply`]，PTY 推断走
//!    [`Registry::apply_activity`]，CLI 权威事件走 [`Registry::report_authoritative`]
//!    （外加 `register` / `unregister` 两个生命周期动作）。视图层拿不到 `&mut SessionEntry`。
//! 2. 版本号只在**真的变了**时 bump（R2.3：审批往返不刷 IPC）。前端凭版本号决定是否再拉一次。
//! 3. 未知会话的迟到信号被丢弃并 `log::debug!`，**绝不为它凭空建条目**
//!    （凭空建条目 = 侧栏多出一条没人创建的会话）。
//! 4. 锁内只做 map 操作与克隆；落盘与日志一律在锁外
//!    （`concurrency-guidelines.md` 红线 3 口径）。
//! 5. **身份可以改绑，但只由权威事件触发**：一条行（PTY 级 `session_id`）里的 CLI 会话
//!    （`native_session_id`）可能在 `new` / `/new` 后换掉。换会话是一次**原子转移**
//!    （id + 标题回落 + 轮次坐标，见 `rebind_conversation`），且只接受
//!    [`ReportAuthority::Authoritative`] 的上报 —— 信息事件携带的 id 可能是子会话的
//!    （第 39 轮事故），而模板是数据，注册表不能假设数据永远对。
//! 6. **行的身份（`agent_id`）可以由行自己发现一次**：纯 shell 里手敲 agent CLI 时，
//!    [`Registry::promote_agent_identity`] 做一次 `None → Some` 的原子转移（单向、粘性）。
//!    同一条事实也是「哪些来源还能说话」的判据：升级后字节活动与前台探测静默
//!    （`live-sessions-state.md` §12）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};

use crate::agent::chat::session_store::{ResumeCursor, SessionStore};
use crate::live_sessions::agent_commands::{AgentCommandResolver, NoopAgentCommandResolver};
use crate::live_sessions::entry::SessionEntry;

/// 当前时间。
///
/// 测试下是严格单调的逻辑时钟：每次调用至少前进 1ms，让「时间戳刷新」成为确定性断言，
/// 不必 `sleep(2ms)` 错开系统时钟粒度（Windows 默认 ~15ms）。生产路径就是 `Utc::now()`。
#[cfg(not(test))]
pub(super) fn now_utc() -> DateTime<Utc> {
    Utc::now()
}

/// 测试用逻辑时钟（见 [`now_utc`]）。
#[cfg(test)]
pub(super) fn now_utc() -> DateTime<Utc> {
    use std::sync::atomic::AtomicI64;

    static LAST_MS: AtomicI64 = AtomicI64::new(0);
    let now_ms = Utc::now().timestamp_millis();
    let mut last = LAST_MS.load(Ordering::SeqCst);
    let next = loop {
        let next = now_ms.max(last + 1);
        match LAST_MS.compare_exchange_weak(last, next, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => break next,
            Err(observed) => last = observed,
        }
    };
    DateTime::from_timestamp_millis(next).expect("valid timestamp")
}

/// 会话注册表。
pub struct Registry {
    /// `session_id → 条目`（唯一事实）。
    sessions: Mutex<HashMap<String, SessionEntry>>,
    /// 变更版本号（长轮询的比较基准）。单调递增，初值 0。
    version: AtomicU64,
    /// 终端用户提交的单调序号（仅用于 hook 归属歧义消歧，不参与版本号）。
    pub(super) input_seq: AtomicU64,
    /// 应用是否正在退出。置位后 `unregister` 只摘内存，不删持久化行 ——
    /// 退出不能等价于「清空侧栏列表」。崩溃 / 强杀天然满足（根本没走到 `unregister`）。
    pub(super) shutting_down: AtomicBool,
    /// 版本变更唤醒器（credit-pull：前端挂起等版本，不推全量快照）。
    ///
    /// 用 `notify_one`（无 waiter 时存一个 permit）而不是 `notify_waiters`：
    /// 「检查版本 → 注册 waiter」之间的竞态窗口由 permit 覆盖，代价至多多循环一次。
    changed: tokio::sync::Notify,
    /// 持久化后端：侧栏列表条目（`has_user_input` 的那些行）。
    pub(super) store: Arc<dyn SessionStore>,
    /// 落盘闸门：把「从内存投影 → 写库」串行化。
    ///
    /// 同一会话有三个写者（Tauri 命令线程 / hook HTTP 线程 / chat 事件泵），而 `store` 是
    /// 阻塞 IO、不能在 `sessions` 锁内调用。没有闸门时，后拿到锁的写者可能拿一份**更旧**的
    /// 快照去覆盖（用户改名 / 原生 id 回退，只在重启后暴露）。闸门内**重新**投影一次，
    /// 写入顺序就与内存顺序一致（全量快照，最后一次写必然包含此前全部变更）。
    persist_gate: Mutex<()>,
    /// 附属资源（终端历史日志等）的生命周期通知端口。组合根注入；未注入时是空操作，
    /// 让纯注册表单测**零文件系统副作用**（依赖倒置：本域不认识 terminal 域）。
    pub(super) history: crate::common::terminal::history::SharedHistory,
    /// 「这一行启动的是哪个 agent」的判据端口（[`AgentCommandResolver`]）。
    ///
    /// 默认是恒 `None` 的 [`NoopAgentCommandResolver`] ⇒ 未注入时识别从不发生，既有行为
    /// 逐字不变（200+ 条注册表单测钉住）。
    pub(super) agent_commands: Arc<dyn AgentCommandResolver>,
}

impl Registry {
    /// 用既有 `SessionStore` 构造空注册表（与 `AgentChatManager` 共用同一实例）。
    #[must_use]
    pub fn new(store: Arc<dyn SessionStore>) -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            version: AtomicU64::new(0),
            input_seq: AtomicU64::new(0),
            shutting_down: AtomicBool::new(false),
            changed: tokio::sync::Notify::new(),
            store,
            persist_gate: Mutex::new(()),
            history: std::sync::Arc::new(crate::common::terminal::history::NoopHistory),
            agent_commands: Arc::new(NoopAgentCommandResolver),
        }
    }

    /// 注入附属资源的生命周期端口（组合根专用 builder）。
    ///
    /// 默认空操作，因此未接线的单测零文件系统副作用 —— 这正是「依赖倒置」的收益：
    /// 本域只依赖 [`crate::common::terminal::history::SessionHistory`] 这个抽象。
    #[must_use]
    pub fn with_history(
        mut self,
        history: crate::common::terminal::history::SharedHistory,
    ) -> Self {
        self.history = history;
        self
    }

    /// 注入「命令 → agent」的判据端口（组合根专用 builder，与 [`Registry::with_history`] 同形）。
    ///
    /// 未注入 ⇒ 恒 `None` ⇒ 身份升级从不发生：纯 shell 里手敲 agent 命令仍按今天的语义
    /// 处理（这一行就是标题）。生产实现是组合根适配 `app::AgentManagerResolver`
    /// （判据在 agent 域，接线在组合根 —— 本域不认识 `AgentManager`）。
    #[must_use]
    pub fn with_agent_commands(mut self, agent_commands: Arc<dyn AgentCommandResolver>) -> Self {
        self.agent_commands = agent_commands;
        self
    }

    /// 当前活跃会话 id 集合，供组合根做附属资源 GC（不在 `restore()` 里做 IO）。
    #[must_use]
    pub fn live_ids(&self) -> std::collections::HashSet<String> {
        self.guard().keys().cloned().collect()
    }

    /// 当前版本号。
    #[must_use]
    pub fn version(&self) -> u64 {
        self.version.load(Ordering::SeqCst)
    }

    /// 上报类写入的收尾（锁外）：未知会话记 debug，真变化才 bump 版本、写穿侧栏行。
    ///
    /// 写穿对象是**侧栏列表条目**（标题 / 可见性 / kind / 单元地址 / 原生 id）；未列出
    /// 的会话由 `cursor::from_entry` 的 `has_user_input` 门控直接返回 `None`，调用点不重复判断。
    pub(super) fn finish(&self, session_id: &str, applied: Option<bool>, op: &str) -> bool {
        match applied {
            None => {
                log::debug!("[live_sessions] {op} for unknown session: {session_id}");
                false
            }
            Some(changed) => {
                if changed {
                    self.bump();
                    self.persist_entry(session_id);
                }
                changed
            }
        }
    }

    /// 批量写入收尾（锁外）：空集不 bump 不写盘；非空只 bump 一次、一次持闸门逐条重新投影
    /// （闸门 `persist_gate` 不可重入，不嵌套 `persist_entry`）。
    pub(super) fn finish_batch(&self, changed: &[String]) -> bool {
        if changed.is_empty() {
            return false;
        }
        self.bump();
        let _gate = self.guard_gate();
        for session_id in changed {
            self.write_entry(session_id);
        }
        true
    }

    /// 版本未变则挂起，直到版本变化或 `timeout` 到期；返回**当前**版本号。
    ///
    /// 调用方（薄命令）负责默认值与钳制；这里只做语义（超时返回当前版本，不空转）。
    pub async fn wait_for_change(&self, since: u64, timeout: Duration) -> u64 {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let current = self.version();
            if current != since {
                return current;
            }
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return current;
            }
            match tokio::time::timeout(remaining, self.changed.notified()).await {
                Ok(()) => continue,
                Err(_elapsed) => return self.version(),
            }
        }
    }

    /// 锁内对条目做一次修改（唯一入口，保证「锁内只做 map 操作」可审计）。
    pub(super) fn mutate<R>(
        &self,
        session_id: &str,
        f: impl FnOnce(&mut SessionEntry) -> R,
    ) -> Option<R> {
        self.guard().get_mut(session_id).map(f)
    }

    /// 会话表锁：poison 只意味着某个持锁线程 panic，数据仍可用 —— 容忍继续
    /// （与 `AgentChatManager` 同口径；锁中毒不该让整页会话消失）。
    pub(super) fn guard(&self) -> MutexGuard<'_, HashMap<String, SessionEntry>> {
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 落盘闸门（poison 容忍口径同上）。
    pub(super) fn guard_gate(&self) -> MutexGuard<'_, ()> {
        self.persist_gate
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// 版本 +1 并唤醒挂起的长轮询。
    pub(super) fn bump(&self) -> u64 {
        let next = self.version.fetch_add(1, Ordering::SeqCst) + 1;
        self.changed.notify_one();
        next
    }

    /// 写穿指定会话的当前状态（best-effort，锁外调用）。
    ///
    /// **必须经闸门重新投影**：调用点在锁内算出变化的「结论」，但不携带快照 —— 否则
    /// 并发写者会用更旧的快照覆盖用户改名 / 原生 id（只在重启后可见）。
    pub(super) fn persist_entry(&self, session_id: &str) {
        let _gate = self.guard_gate();
        self.write_entry(session_id);
    }

    /// 调用方**必须已持有** [`Registry::persist_gate`]：先读最新条目再写。
    pub(super) fn write_entry(&self, session_id: &str) {
        let cursor = {
            let sessions = self.guard();
            sessions.get(session_id).and_then(ResumeCursor::from_entry)
        };
        self.write_cursor(cursor);
    }

    /// 写穿侧栏条目（best-effort，调用方持有闸门）。
    ///
    /// **创建期定格的字段以库里的旧值为准**，其余字段（标题 / 可见性 / 地址 / 原生 id /
    /// 投影时间）以本次投影为准 —— 否则标题与 native id 永远写不进去。
    ///
    /// 字段清单及其理由在 [`ResumeCursor::with_creation_fields_of`]（与类型同住），本函数
    /// 只负责「读旧值 → 请求合并 → 写」这三步。这是给**任何** `SessionStore` 实现的契约：
    /// 替代实现即使整体覆盖，也不会把用户设置（比如 `confirm` 模式）改回默认值。
    fn write_cursor(&self, cursor: Option<ResumeCursor>) {
        let Some(cursor) = cursor else {
            return;
        };
        let merged = match self.store.load_cursor(&cursor.session_id) {
            Some(existing) => cursor.with_creation_fields_of(&existing),
            None => cursor,
        };
        if let Err(e) = self.store.save_cursor(&merged) {
            log::warn!(
                "[live_sessions] failed to persist cursor {}: {e}",
                merged.session_id
            );
        }
    }
}
