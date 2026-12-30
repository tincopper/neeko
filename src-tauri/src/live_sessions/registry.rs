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

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};

use crate::agent::chat::session_store::{ResumeCursor, SessionStore};
use crate::common::git::WorkspaceSession;
use crate::live_sessions::agent_commands::{AgentCommandResolver, NoopAgentCommandResolver};
use crate::live_sessions::cursor::dedupe_restorable;
use crate::live_sessions::entry::{SessionEntry, SessionKind, SessionState, TabState, TitleSource};
use crate::live_sessions::evidence::{self, EvidenceCursor, Observation, Source};
use crate::live_sessions::log_id;
use crate::live_sessions::state::Signal;
use crate::live_sessions::title;

/// 当前时间。
///
/// 测试下是严格单调的逻辑时钟：每次调用至少前进 1ms，让「时间戳刷新」成为确定性断言，
/// 不必 `sleep(2ms)` 错开系统时钟粒度（Windows 默认 ~15ms）。生产路径就是 `Utc::now()`。
#[cfg(not(test))]
fn now_utc() -> DateTime<Utc> {
    Utc::now()
}

/// 测试用逻辑时钟（见 [`now_utc`]）。
#[cfg(test)]
fn now_utc() -> DateTime<Utc> {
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
    input_seq: AtomicU64,
    /// 应用是否正在退出。置位后 `unregister` 只摘内存，不删持久化行 ——
    /// 退出不能等价于「清空侧栏列表」。崩溃 / 强杀天然满足（根本没走到 `unregister`）。
    shutting_down: AtomicBool,
    /// 版本变更唤醒器（credit-pull：前端挂起等版本，不推全量快照）。
    ///
    /// 用 `notify_one`（无 waiter 时存一个 permit）而不是 `notify_waiters`：
    /// 「检查版本 → 注册 waiter」之间的竞态窗口由 permit 覆盖，代价至多多循环一次。
    changed: tokio::sync::Notify,
    /// 持久化后端：侧栏列表条目（`has_user_input` 的那些行）。
    store: Arc<dyn SessionStore>,
    /// 落盘闸门：把「从内存投影 → 写库」串行化。
    ///
    /// 同一会话有三个写者（Tauri 命令线程 / hook HTTP 线程 / chat 事件泵），而 `store` 是
    /// 阻塞 IO、不能在 `sessions` 锁内调用。没有闸门时，后拿到锁的写者可能拿一份**更旧**的
    /// 快照去覆盖（用户改名 / 原生 id 回退，只在重启后暴露）。闸门内**重新**投影一次，
    /// 写入顺序就与内存顺序一致（全量快照，最后一次写必然包含此前全部变更）。
    persist_gate: Mutex<()>,
    /// 附属资源（终端历史日志等）的生命周期通知端口。组合根注入；未注入时是空操作，
    /// 让纯注册表单测**零文件系统副作用**（依赖倒置：本域不认识 terminal 域）。
    history: crate::common::terminal::history::SharedHistory,
    /// 「这一行启动的是哪个 agent」的判据端口（[`AgentCommandResolver`]）。
    ///
    /// 默认是恒 `None` 的 [`NoopAgentCommandResolver`] ⇒ 未注入时识别从不发生，既有行为
    /// 逐字不变（200+ 条注册表单测零改动）。
    agent_commands: Arc<dyn AgentCommandResolver>,
}

/// 一条 hook 上报的**权威性**：它能否改写这条会话的身份。
///
/// 身份指 `--resume` 的目标（`native_session_id`）与它附带的标题 / 轮次坐标。
/// 分两档而不是用 `bool`，因为调用点写出 `Authoritative` 比写 `true` 更难误解，
/// 而「哪些事件算权威」的答案只有一处（`wiring::hooks::authoritative_signal`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportAuthority {
    /// 纯信息事件（只带标题）：可以命名，但**不得**换掉这条会话的身份。
    ///
    /// 子 agent 的上报可能是这种形状 —— 拿它改绑就会把父行指到子会话（第 39 轮事故）。
    Informational,
    /// 语义权威事件（回合边界 / 审批 / 失败）：携带的是 CLI 对**当前**会话的自述。
    Authoritative,
}

impl ReportAuthority {
    /// 这条上报是否允许改绑会话身份。
    #[must_use]
    pub const fn allows_rebind(self) -> bool {
        matches!(self, Self::Authoritative)
    }
}

/// tab 族事件种类（`session_viewed` / `session_renamed` / `session_deleted`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TabEventKind {
    /// 用户切到 / 已读某个 tab（`session.viewed`）。
    Viewed,
    /// CLI 给某个 tab 改名（`session.renamed`）。
    Renamed,
    /// 某个 tab 被删除（`session.deleted`）。
    Deleted,
}

/// 原生会话 id 的写入结果（`Rebound` 是本任务新增的事实：CLI 在同一 PTY 内换了会话）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeIdOutcome {
    /// 会话未知：什么都没写，也不建条目。
    Unknown,
    /// 上报的 id 是空白：没有身份信息，忽略。
    Blank,
    /// 与已记录的 id 相同：纯噪声，零写入。
    Unchanged,
    /// 首次记录（`None → Some`）：落盘但不 bump（UI 上没有可见变化）。
    Recorded,
    /// **换会话**：CLI 在同一个 PTY 里换了会话（`new` / `/new` / resume 到别的文件）。
    /// id 与标题、轮次坐标一起改，并 bump（`native_session_id` 在 wire 上，前端要重拉）。
    Rebound,
    /// 与已记录的 id 不同，但这条上报不是权威事件 ⇒ 拒绝改绑（保留旧身份）。
    Rejected,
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

    /// 登记一条会话，返回「是否新增」（`false` = 覆盖了同 id 的既有条目）。
    ///
    /// 重复 id 只 `log::warn!` 并覆盖，绝不 panic：会话 id 撞车是上游缺陷，但把它
    /// 变成崩溃只会让整个注册表不可用。
    pub fn register(&self, entry: SessionEntry) -> bool {
        let session_id = entry.session_id.clone();
        let duplicate = {
            let mut sessions = self.guard();
            let duplicate = sessions.contains_key(&session_id);
            sessions.insert(session_id.clone(), entry);
            duplicate
        };
        if duplicate {
            log::warn!("[live_sessions] duplicate session id registered, overriding: {session_id}");
        }
        self.bump();
        self.persist_entry(&session_id);
        !duplicate
    }

    /// 只在会话**尚未登记**时登记，返回「是否新增」（`false` = 已存在，**什么都没写**）。
    ///
    /// 与 [`Registry::register`] 的差别有两个：不覆盖既有条目、不为重复 id 记 warn 也不 bump。
    /// 「登记 = 首次出现」这条判据只在锁内成立一次 —— 判据与写入必须同一个临界区，
    /// 否则 `contains` 之后、`register` 之前插进来的条目会被静默覆盖。
    pub fn register_if_absent(&self, entry: SessionEntry) -> bool {
        let session_id = entry.session_id.clone();
        {
            let mut sessions = self.guard();
            if sessions.contains_key(&session_id) {
                return false;
            }
            sessions.insert(session_id.clone(), entry);
        }
        self.bump();
        self.persist_entry(&session_id);
        true
    }

    /// 应用一条直接信号（chat 事件 / 终止等）。返回「状态是否真的变了」
    /// （调用方据此决定是否发变更事件）。
    ///
    /// 未知会话 → `false` + `log::debug!`（不建条目）；状态未变 / 信号被吸收 → `false`。
    pub fn apply(&self, session_id: &str, signal: Signal) -> bool {
        self.apply_signal(session_id, signal, false)
    }

    /// 输出推断唯一能说的一句话：**刚刚有输出**。
    ///
    /// 没有 `signal` 参数是刻意的。旧签名接 `Signal`，于是 `TurnFinished` 也能从这条
    /// 路进来 —— 那正是"安静 1.5 秒 ⇒ 这一轮结束了"的实现形状。删掉参数之后，
    /// 「输出推断不判完成」不再是文档里的约定，而是**调不出来**。
    ///
    /// 它带 `Source::Activity`（rank 最低），所以同一轮里 hook / CLI 的结论自动胜过它 ——
    /// 不需要另设一道门。
    ///
    /// **agent 行的字节活动一律拒收**（`agent_id.is_some()`）：agent TUI 空闲时的光标闪烁
    /// 会持续输出，而 CLI 永远占着前台 —— 这条腿在那里不携带信息（`live-sessions-state.md`
    /// §12）。守卫在 [`Registry::apply_signal`] 里，生产者照旧每拍调用。
    pub fn apply_activity(&self, session_id: &str) -> bool {
        self.apply_signal(session_id, Signal::TurnStarted, true)
    }

    /// 输出推断**撤诉**：这一轮不再有"刚刚在动"的证据。
    ///
    /// 与 `apply_activity` 是一对：那条说"我在动"，这条说"我不知道了"。生产者
    /// （`wiring::pty` 的静默窗口）负责判断什么时候撤，仲裁里**没有时间判定**。
    ///
    /// 撤诉后如果本轮再无别的观察，仲裁给 `Unverified` —— 纯 shell 在空闲时应当显示
    /// 「未知」而不是「就绪」：没人告诉过我们它空闲，我们只知道它没在输出。
    pub fn revoke_activity(&self, session_id: &str) -> bool {
        let outcome = self.mutate(session_id, |entry| {
            if entry.state.is_terminal() {
                return (false, false);
            }
            // tabs 模式下状态只认 tab 事件；行级观察/状态冻结，撤诉不得重仲裁。
            if entry.has_tabs() {
                return (false, false);
            }
            // 与 `apply_activity` 同一条守卫：身份升级后字节活动整段静默
            // （`live-sessions-state.md` §12：一个来源只允许在它真的携带信息的地方发言）。
            if entry.agent_id.is_some() {
                return (false, false);
            }
            let turn = entry.turn;
            entry
                .observations
                .retain(|o| !(o.source == Source::Activity && o.turn == turn));
            // 没有观察可删也照样仲裁：撤诉是**幂等的状态同步**，不是"有东西可删才做事"。
            // 提前返回会让「state 与观察不一致」的形态永久留着（见 `mark_entry_user_activity`）。
            let next = arbitrated_state(&entry.observations, turn);
            if next == entry.state {
                return (false, false);
            }
            entry.state = next;
            // 安静撤诉不是运行活动：只改状态点，不刷新 `updated_at`（也不写穿）。
            // **永不写穿**：撤诉能产生的状态只有 `Unverified`（终态在函数开头就短路了），
            // 而它落库投影成 `Running`（`cursor::from_entry`）—— 「运行中 → 未知」在库里
            // 一个字节都没变。这条路径的调用频率是"每安静一个窗口"（2s），写一次就是一次
            // 纯浪费的 SELECT + UPSERT（红线 3 取向）。
            (true, false)
        });
        // 与 `apply_signal` 同一条收尾：变了才 bump（撤诉是一次真实的状态变化）。
        match outcome {
            None => {
                log::debug!(
                    "[live_sessions] dropped activity revoke for unknown session: {session_id}"
                );
                false
            }
            Some((changed, persist)) => {
                if changed {
                    self.bump();
                    if persist {
                        self.persist_entry(session_id);
                    }
                }
                changed
            }
        }
    }

    fn apply_signal(&self, session_id: &str, signal: Signal, from_activity: bool) -> bool {
        let mut ignored_in_tabs = false;
        // 外层 `None` = 会话未知；内层 `(changed, persist)` = 状态是否变、是否该写穿。
        let outcome = self.mutate(session_id, |entry| {
            // **来源的发言范围**（`live-sessions-state.md` §12）：agent TUI 空闲时光标闪烁
            // 持续输出 ⇒ 字节活动不携带信息。守卫放注册表而不是生产者：生产者（reader /
            // io 线程）不知道身份什么时候变，而「一个来源只在它真的携带信息的地方发言」
            // 本来就是仲裁层的规则。生产者照旧每拍调用，代价只是一次空调用。
            if from_activity && entry.agent_id.is_some() {
                return (false, false);
            }
            // `apply` 与 `apply_activity` 的差别只剩"谁说的"：前者是 CLI 的结构化上报，
            // 后者是输出推断。**没有门** —— 门要回答的"那条真事实还作数吗"由轮次坐标回答。
            // 先算出来：tabs 模式的行终止也要按同一来源记账（`Stopped` 的来源由它决定）。
            let declared = if from_activity {
                Source::Activity
            } else {
                Source::Cli
            };
            // tabs 模式：只有 PTY 终止信号能结束这一行；非终态行级信号一律忽略，
            // 避免行级状态机与 tab 聚合互相覆盖。
            if entry.has_tabs() {
                if is_terminal_signal(signal) {
                    return end_line_with_tabs(entry, signal, declared);
                }
                ignored_in_tabs = true;
                return (false, false);
            }
            let outcome = apply_transition(entry, session_id, signal, declared);
            // PTY 进程退出 / 会话关闭：行进终态，此后迟到的 tab 族事件不得再复活它。
            if is_terminal_signal(signal) && entry.state.is_terminal() {
                entry.line_ended = true;
            }
            outcome
        });
        if ignored_in_tabs {
            log::debug!("[live_sessions] ignored row-level {signal:?} in tab mode: {session_id}");
        }
        match outcome {
            None => {
                log::debug!("[live_sessions] dropped {signal:?} for unknown session: {session_id}");
                false
            }
            Some((changed, persist)) => {
                if changed {
                    self.bump();
                    if persist {
                        self.persist_entry(session_id);
                    }
                }
                changed
            }
        }
    }

    /// 标题升级与（可选）可见性置位的**合并写**。
    ///
    /// 用户提交、权威 hook 与 chat 首次 Engage 已各自收敛到更明确的入口；本方法
    /// 继续承载 CLI 纯信息事件与显式标题上报。所有入口共用 [`title::should_upgrade`]
    /// 这一份升级规则。
    ///
    /// - `title = None`：只置位（`engage`）或什么都不做；
    /// - `engage = false`：只升级标题（CLI 的纯信息类事件）。
    ///
    /// **打开 tab 不调用** —— PTY / 静默会话的创建不是「用户在用它」。
    /// 未知会话 `false`（不建条目）。
    pub fn report(
        &self,
        session_id: &str,
        title: Option<(TitleSource, &str)>,
        engage: bool,
    ) -> bool {
        let applied = self.mutate(session_id, |entry| {
            let mut changed = false;
            if let Some((source, text)) = title {
                // tab 模式下行级标题只由 `refresh_line_projection` 投影；`report` 不携带
                // 目标 tab 身份，非 User 标题不得绕过投影直接改写行级字段。
                if !entry.has_tabs() || source == TitleSource::User {
                    changed |= upgrade_title(entry, source, text);
                }
            }
            if engage && !entry.has_user_input {
                entry.has_user_input = true;
                changed = true;
            }
            changed
        });
        self.finish(session_id, applied, "report")
    }

    /// 用户提交输入的**唯一合并写**：置位已使用 + 开启新一轮（上一轮的结论随之作废），
    /// 并在**尚无真标题**时用 `Prompt` 命名。
    ///
    /// 首次输入既要成为标题素材，也要让会话立刻可见；后续输入只需要把已完成的会话
    /// 重新推回活跃态。两者共用本入口，避免调用方在多个锁之间拼状态。
    ///
    /// **只有尚无真标题时**才用 `Prompt` 命名。后续提交即使携带了不同的命令文本，
    /// 也不能把会话名改掉（用户用侧栏识别会话，改名必须只来自显式改名或更强的来源）。
    ///
    /// 空白行仍是**一次用户提交**（审批界面可能只按 Enter），只是不作为标题素材。
    ///
    /// 这是**通用**原语：调用方负责「这串文本是不是会话主题」。终端字节流走
    /// [`Registry::report_terminal_input`]，那里才有「agent 终端不得命名」的裁决。
    pub fn report_user_input(&self, session_id: &str, title: &str) -> bool {
        let applied = self.mutate(session_id, |entry| {
            if line_has_ended(entry) {
                return false;
            }
            let mut changed = false;
            if !entry.has_tabs() && !entry.has_real_title() {
                changed |= upgrade_title(entry, TitleSource::Prompt, title);
            }
            changed |= mark_entry_user_activity(entry);
            changed
        });
        self.finish(session_id, applied, "report_user_input")
    }

    /// 终端字节流上报的用户提交 —— **这个通道的裁决只在这里**。
    ///
    /// `report_user_input` 是通用原语，由调用方决定「这串文本是不是会话主题」；
    /// 终端这条通道的答案由会话自己的登记事实给出：
    ///
    /// | 会话 | 这行能不能当标题 | 轮次边界 | 理由 |
    /// | --- | --- | --- | --- |
    /// | 纯 shell（`agent_id = None`） | **能** | **是** | 没有 hook / conversation 缓存，Enter 是唯一来源 |
    /// | agent 终端（`agent_id = Some`） | **不能** | **否** | TUI 面板输入混在里面；回合边界归 hook / CLI 自报 |
    ///
    /// agent 终端的 Enter 只置 `has_user_input`（可见性）：回合进行中也会收到 Enter
    /// （排队消息 / 权限弹窗确认 / 空回车），把它当「新一轮开始」会清掉本轮唯一的
    /// `Running` 观察 —— 状态掉到 `Unverified`，侧栏绿点消失，直到本轮 `Stop` 才恢复。
    ///
    /// 放在注册表而不是命令层（红线 6）：判据要读 `agent_id`，而它在条目里；放外面就成了
    /// 「命令层持有一条只有本域才懂规则的副本」，下一个调用方必然会绕过去。
    ///
    /// # 顺序契约：先升级身份，再裁决
    ///
    /// 这一行可能**启动**了一个 agent（用户手敲 `claude`），而升级会改变上表的结论。
    /// 反过来的话，这一行会先以 `Prompt` 命名成 `claude` —— 那是自动来源里能被同类覆盖的
    /// 最低真标题档，对没有 hook 的 agent 意味着**永久**叫 `claude`（R4 要消灭的形态）。
    ///
    /// `resolve` 必须在**取注册表锁之前**调用：端口内部会锁 `AgentManager`，在 `mutate`
    /// 闭包里调它就把两把锁嵌套起来（锁序由调用点决定 = 未来死锁的形状）。
    ///
    /// # 身份定了就不必再问（热路径）
    ///
    /// 这条入口挂在**用户每次提交**上（`createUserActivityReporter`），而 agent TUI 里
    /// 每发一条消息都走一次。身份是**一次性且单向**的（升级后不会再变），所以先问一句
    /// 「这一行已经有 agent 了吗」就能省掉一次全局锁 + 一张表的线性扫描。
    /// 两次锁获取**不嵌套**：先注册表锁、放掉，再端口锁。
    pub fn report_terminal_input(&self, session_id: &str, line: &str) -> bool {
        // ① 先问身份是否已定（廉价读）—— 定了就不必再解析。
        // ② 锁外解析：端口只回答「这一行启动的是哪个 agent」，不碰注册表。
        let promoted = !self.session_has_agent(session_id)
            && self
                .agent_commands
                .resolve(line)
                .is_some_and(|agent_id| self.promote_agent_identity(session_id, &agent_id));
        let seq = self.input_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let agent_id = self
            .mutate(session_id, |entry| {
                if !line_has_ended(entry) {
                    entry.last_input_seq = seq;
                }
                entry.agent_id.clone()
            })
            .flatten();
        // ③ 身份已定，再按上表裁决：纯 shell 走轮次边界（可命名），agent 终端只置可见性。
        let applied = match agent_id {
            // 纯 shell：这一行就是「这条会话在干什么」。`admit` 仍会拒掉斜杠命令 / 纯符号。
            None => self.report_user_input(session_id, line),
            // agent 终端：Enter 只置可见性，不翻轮、不清观察、不改状态、不写标题。
            Some(_) => self.report_agent_terminal_input(session_id),
        };
        // 升级本身是一次可见变化（图标 / 身份），即使这一次提交没改名也得让调用方发事件。
        applied || promoted
    }

    /// agent 终端的终端 Enter：**只置 `has_user_input`**（可见性），不碰轮次 / 观察 / 状态 / 标题，
    /// 也不刷新 `updated_at`（运行信号到达时才刷新）。
    ///
    /// 终态行（`line_has_ended`）与已置位（`has_user_input`）都短路返回 `false`：后者
    /// 顺带消掉 agent TUI 每次 Enter 的版本抖动与一次 SQLite 写。
    fn report_agent_terminal_input(&self, session_id: &str) -> bool {
        let applied = self.mutate(session_id, |entry| {
            if line_has_ended(entry) || entry.has_user_input {
                return false;
            }
            entry.has_user_input = true;
            true
        });
        self.finish(session_id, applied, "report_agent_terminal_input")
    }

    /// 把一条**纯 shell** 终端的身份升级成某个 agent（`None → Some`，一次性）。
    ///
    /// # 为什么身份可以升级
    ///
    /// `agent_id` 原先只在建 PTY 时被写入一次（前端显式传参）。但用户在纯 shell 里手敲
    /// `claude` 也是真实用法，而它整条落在判据之外：图标是终端、行文本被当标题、点行不走
    /// `--resume`、字节与前台推断还在为一个 agent TUI 说话。
    ///
    /// # 为什么是粘性的（不回退）
    ///
    /// 我们没有可靠的「agent 进程已退出」事实（前台回到 shell ≠ 进程退出；`turn_completed`
    /// 是回合结束，不是进程退出）。回退会让状态推断在 agent 跑着时复活（光标闪烁 ⇒ 永久
    /// 运行中）。语义是「这个终端是用来跑 Claude 的」—— 要回到纯 shell 语义就新开终端。
    ///
    /// # 一次原子转移
    ///
    /// 写 `agent_id` → 丢掉本轮的 `Source::Activity` 观察 → **重新仲裁** `state` → 清掉
    /// 纯 shell 命令文本冒充的标题（不刷新 `updated_at`：身份升级不是运行活动）。
    ///
    /// 第三步是 `state` 不变量的第三个执行点（前两个是 `mark_entry_user_activity` 与
    /// `revoke_activity`）：升级前纯 shell 的字节推断可能刚写下 `{Running, Activity}`，而升级后
    /// `revoke_activity` 已被守卫拦住 ⇒ 不在这里删掉，它就是一条**永远没人能推翻的
    /// Running**（`live-sessions-state.md` §12）。
    ///
    /// 只丢 `Activity`：hook / CLI 的结论不依赖会话形态，仍然作数。
    ///
    /// # 为什么标题也要回落（`title::survives_agent_promotion`）
    ///
    /// 升级前纯 shell 行上的 `Prompt` 标题是**命令文本**（`ls` / `npm test`）。不清掉它，
    /// 侧栏会得到「Claude 图标 + 标题 `npm test`」—— 上一次 shell 命令冒充 agent 会话。
    /// `User`（用户亲手写的名字）与 `Native`（CLI 自述）都留：它们与「这一行是什么」无关。
    /// 代价与 PRD 取舍 1 同向：清掉之后该行要等 agent 自己的标题才会重新进侧栏。
    ///
    /// # 拒绝矩阵
    ///
    /// 未知会话 / `kind != Terminal` / 已是 agent / `state.is_terminal()` ⇒ `false`，
    /// **零写入**（不 bump、不落盘）。重复提交同一行命令因此不会让版本号抖动。
    pub(crate) fn promote_agent_identity(&self, session_id: &str, agent_id: &str) -> bool {
        let agent_id = agent_id.trim();
        if agent_id.is_empty() {
            return false;
        }
        let applied = self.mutate(session_id, |entry| {
            // 一次性 + 单向：已是 agent 的行不改判（团队会话 / agent tab 的身份不得被用户
            // 输入改写），终止态的行不复活（与 `report_user_input` 同一条短路）。
            //
            // `kind` 也是判据（PRD R1：只对**终端**会话生效）：chat 行的身份来自它的
            // `AgentChat` 启动配置，用户敲字不能把它改写成另一个 CLI。今天 chat 行恒带
            // `agent_id`（上一行就会拦住），这条是**防御**：让「身份从哪来」的答案是
            // 类型/形态事实，而不是「恰好没有那条调用路径」。
            if entry.kind != SessionKind::Terminal
                || entry.agent_id.is_some()
                || entry.state.is_terminal()
                || entry.has_tabs()
            {
                return false;
            }
            entry.agent_id = Some(agent_id.to_string());
            // 纯 shell 行上的 `Prompt` 是命令文本，不是 agent 会话的主题。
            if !title::survives_agent_promotion(entry.title_source) {
                entry.title.clear();
                entry.title_source = TitleSource::Placeholder;
            }
            entry.observations.retain(|o| o.source != Source::Activity);
            // `state` 恒等于 `arbitrate(observations, turn)`：改了观察就必须重新仲裁。
            entry.state = arbitrated_state(&entry.observations, entry.turn);
            true
        });
        self.finish(session_id, applied, "promote_agent_identity")
    }

    /// 权威 hook 事件：一次加锁内升级标题 / 置位 / 记一条 `Source::Hook` 观察并仲裁。
    ///
    /// 只有 `turn_completed` / 审批请求 / 失败会走这里；纯信息事件仍走 [`Registry::report`]，
    /// 不得影响状态。权威事件本身就是「用户相关的会话事实」，因此同时置位
    /// `has_user_input`，不额外暴露一个恒为 `true` 的调用参数。
    pub fn report_authoritative(
        &self,
        session_id: &str,
        title: Option<(TitleSource, &str)>,
        signal: Signal,
    ) -> bool {
        let outcome = self.mutate(session_id, |entry| {
            // tabs 模式：行级状态 / 标题只由 `refresh_line_projection` 投影。
            // `report_authoritative_signal` 已按 `has_tabs` 分派，这里是**并发窗口的兜底**
            // —— 路由读与写入不在同一把锁里，窗口内从单会话切到 tab 模式时，本入口
            // 不得把行级 `state` 写出与 tab 聚合不一致的值（§15 不变量）。
            if entry.has_tabs() {
                return false;
            }
            let mut changed = false;
            if let Some((source, text)) = title {
                changed |= upgrade_title(entry, source, text);
            }
            if !entry.has_user_input {
                entry.has_user_input = true;
                changed = true;
            }
            // hook 是权威上报入口：声明的来源就是 `Hook`。
            let (state_changed, _) = apply_transition(entry, session_id, signal, Source::Hook);
            // `updated_at` 已由 `apply_transition` 在行状态真实迁移时刷新；纯标题 / 可见性变化不碰它。
            changed |= state_changed;
            // 权威事件（每回合一次）同时携带标题与可见性；写穿由 `persist_entry` 在闸门内
            // 重新投影（未列出的会话仍由 `from_entry` 返回 `None` 挡掉）。
            changed
        });
        match outcome {
            None => {
                log::debug!(
                    "[live_sessions] authoritative event for unknown session: {session_id}"
                );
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

    /// tab 路由的统一加锁外壳：trim + 空判 + 终态守卫 + 单次 `mutate` + 锁外收尾。
    ///
    /// `require_tabs = true` 时额外要求行已进入 tab 模式（权威 tab 事件的守卫）。
    /// 路由判据（单会话 / tab）由 [`Registry::report_authoritative_signal`] 承担，
    /// 调用方不再需要读 `has_tabs` —— 少一个公开谓词，也少一处 TOCTOU。
    fn route_tab(
        &self,
        session_id: &str,
        native_id: &str,
        require_tabs: bool,
        op: &str,
        apply: impl FnOnce(&mut SessionEntry, &str) -> bool,
    ) -> bool {
        let native_id = native_id.trim();
        if native_id.is_empty() {
            return false;
        }
        let applied = self.mutate(session_id, |entry| {
            if line_has_ended(entry) || (require_tabs && !entry.has_tabs()) {
                return false;
            }
            apply(entry, native_id)
        });
        self.finish(session_id, applied, op)
    }

    /// tab 族事件路由（`session_viewed` / `session_renamed` / `session_deleted`）。
    ///
    /// 首个 tab 族事件让行惰性进入多 tab 模式：若行级已记有 native id，把它 seed 成首个
    /// tab（证据与标题随之迁移，`User` 标题不迁移）；此后行级状态 / 标题 / native id
    /// 只由 [`refresh_line_projection`] 投影。PTY 已结束的行被终态守卫吸收。
    ///
    /// 返回 `true` 当且仅当这次事件造成了可见变化（行级投影变化，或 User 标题遮蔽下的
    /// active tab 标题变化），调用方据此 bump 一次版本号。
    pub fn report_tab_event(
        &self,
        session_id: &str,
        native_id: &str,
        kind: TabEventKind,
        title: Option<(TitleSource, &str)>,
    ) -> bool {
        self.route_tab(
            session_id,
            native_id,
            false,
            "report_tab_event",
            |entry, id| apply_tab_event(entry, id, kind, title),
        )
    }

    /// 权威状态信号的**统一入口**：路由判据（tab / 单会话）住在这里，调用方不判。
    ///
    /// - tab 模式 ⇒ [`Registry::report_authoritative_tab`]（只更新目标 tab）；
    /// - 单会话 ⇒ 先按 [`ReportAuthority::Authoritative`] 记录 / 改绑 native id，再走
    ///   既有 [`Registry::report_authoritative`]（路径逐字不变）。
    ///
    /// `resolve_title` 是**延后执行**的标题解析闭包：单会话路径必须先写 native id
    /// （换会话可能清掉旧标题）再解析，tab 路径无此约束 —— 由本方法按分支安排时机，
    /// 调用方不需要知道顺序。
    ///
    /// 两条腿之间仍有一次「读 `has_tabs` → 写」的窗口，但两条写入口各自带 tab 守卫
    /// （`record_native_session_id` 拒绝 tabs 模式改绑、`report_authoritative_tab` 要求
    /// tabs 模式），窗口内切换以注册表最新状态为准，不会写出半套身份。
    pub fn report_authoritative_signal(
        &self,
        session_id: &str,
        native_id: &str,
        signal: Signal,
        resolve_title: impl FnOnce() -> Option<(TitleSource, String)>,
    ) -> bool {
        if self.has_tabs(session_id) {
            let resolved = resolve_title();
            let title = resolved
                .as_ref()
                .map(|(source, text)| (*source, text.as_str()));
            self.report_authoritative_tab(session_id, native_id, title, signal)
        } else {
            self.record_native_session_id(session_id, native_id, ReportAuthority::Authoritative);
            let resolved = resolve_title();
            let title = resolved
                .as_ref()
                .map(|(source, text)| (*source, text.as_str()));
            self.report_authoritative(session_id, title, signal)
        }
    }

    /// 多 tab 模式下的权威状态事件（`turn_started` / `turn_finished` / 审批请求 / 失败）。
    ///
    /// 只处理已进入 tab 模式的行（`has_tabs()`；单会话路径逐字不变）。事件只更新目标
    /// tab；行级状态 = 所有 tab 的聚合。[`Signal::TurnStarted`] 是用户交互信号，会把
    /// active 切到该 tab；`TurnFinished` / 审批 / 失败永不改 active（后台完成不抢标题）。
    /// 返回 `true` 当且仅当行级可见事实有变化。
    pub fn report_authoritative_tab(
        &self,
        session_id: &str,
        native_id: &str,
        title: Option<(TitleSource, &str)>,
        signal: Signal,
    ) -> bool {
        self.route_tab(
            session_id,
            native_id,
            true,
            "report_authoritative_tab",
            |entry, id| apply_authoritative_tab_event(entry, id, title, signal),
        )
    }

    /// 该行是否已进入多 tab 模式（**仅 crate 内分派用**）。
    ///
    /// 未知会话答 `false`（与 `session_has_agent` 同口径：不给幽灵行）。
    /// 外部路由请用 [`Registry::report_authoritative_signal`]，不要自己读这个谓词。
    #[must_use]
    fn has_tabs(&self, session_id: &str) -> bool {
        self.guard()
            .get(session_id)
            .is_some_and(|entry| entry.has_tabs())
    }

    /// chat 首次 Engage / 补标题的入口（`Silent → Turn`、续聊主链路）。
    ///
    /// - 未置位 ⇒ 置位并按**升序**写入候选（强的自然覆盖弱的）；
    /// - 已置位但**还没有真标题** ⇒ 允许补一次标题（hook 的纯语义事件可能先置位）；
    /// - 已置位且已有标题 ⇒ 什么也不写（续聊不改名、侧栏不闪）。
    ///
    /// `titles` 按**质量升序**给（`Prompt` 在前、`Native` 在后）：顺序即语义，
    /// 「取最强候选」不再需要一个单独的 `pick` —— 它就是 `should_upgrade` 在空条目上的特例。
    ///
    /// 门控在锁内，避免「先读 has_user_input、再写标题」之间的竞态。
    pub fn report_first(&self, session_id: &str, titles: &[(TitleSource, &str)]) -> bool {
        let applied = self.mutate(session_id, |entry| {
            if entry.has_user_input && (titles.is_empty() || entry.has_real_title()) {
                return false;
            }
            let mut changed = false;
            for &(source, text) in titles {
                changed |= upgrade_title(entry, source, text);
            }
            if !entry.has_user_input {
                entry.has_user_input = true;
                changed = true;
            }
            changed
        });
        self.finish(session_id, applied, "report_first")
    }

    /// 让 `into` 继承 `from` 的身份（标题 / 已使用 / 原生会话 id），并摘掉 `from`。
    ///
    /// 用途：用户点「恢复」之后，新 PTY 是旧会话的**延续**，不是一条新会话。不继承的话，
    /// 新会话要等用户敲第一条输入才会被侧栏列出 —— 表现正是「点了恢复，那一行反而消失了」。
    ///
    /// 两条硬规则：
    /// - `from` 必须是**终止态**：把还活着的会话合并掉，等于让用户点一次就丢一条正在跑的会话；
    /// - 展示身份（标题 / `has_user_input` / native id）只补 `into` 缺的字段；运行历史
    ///   （`updated_at` / `started_at` / `turn_count`）继承自 `from`（`turn_count` 取大者）。
    ///
    /// # 第三条：团队成员会话不得被继承（归属守卫）
    ///
    /// 团队成员的条目`from` 可能是 `Stopped` 但**进程还活着**（用户把成员终端 tab 以
    /// 「后台运行」关掉，走 `close_and_notify` 只标状态不注销）。此时侧栏「点回那一行」会走
    /// `sessionTabFactory` 的「已结束 ⇒ 起新进程 + adopt」分支，而 `adopt` 一通过就摘掉成员
    /// 条目 ⇒ 进程变成**无主孤儿**，团队侧只剩「成员 offline」，与「CLI 自己崩了」无法区分。
    /// 成员的接管只有一条路：团队域（`team_resume`，它会铸新的 terminal id 并重建配置）。
    pub fn adopt(&self, from_session_id: &str, into_session_id: &str) -> bool {
        if from_session_id == into_session_id {
            return false;
        }
        let adopted = {
            let mut sessions = self.guard();
            let Some(from) = sessions.get(from_session_id).cloned() else {
                return false;
            };
            if !from.state.is_terminal() {
                return false;
            }
            // 归属守卫（与写门 / 删除守卫同一原则）：成员会话不归侧栏生命周期管。
            if matches!(
                from.attribution,
                crate::live_sessions::SessionAttribution::TeamMember { .. }
            ) {
                return false;
            }
            let Some(into) = sessions.get_mut(into_session_id) else {
                return false;
            };
            // 标题经**唯一写点**继承：`upgrade_title` 会重跑一次准入 + 覆盖序，
            // 于是「只能在 upgrade_title 一处写 title」这条不变量在继承路径上也成立 ——
            // 直接搬字段会开一条绕过准入的旁路（而单调升级会让旁路的噪声粘住）。
            upgrade_title(into, from.title_source, &from.title);
            if !into.has_user_input && from.has_user_input {
                into.has_user_input = true;
            }
            if into.native_session_id.is_none() {
                into.native_session_id = from.native_session_id;
            }
            // `into` 的 `updated_at` 此时只是新进程的出生时间，不是运行活动；不继承的话，
            // 上面搬入 `has_user_input` 会让它顶着「刚刚」跳到侧栏非运行组最前。
            into.updated_at = from.updated_at;
            into.started_at = from.started_at;
            into.turn_count = into.turn_count.max(from.turn_count);
            sessions.remove(from_session_id);
            true
        };
        if !adopted {
            return false;
        }
        self.bump();
        // 锁外落盘：新行先写、旧行后删。反过来的话，两次写之间崩溃会两行都丢；
        // 这个顺序最坏只留一条可见的陈旧 stopped 行（用户可手动删）。
        let _gate = self.guard_gate();
        self.write_entry(into_session_id);
        if let Err(e) = self.store.delete_cursor(from_session_id) {
            log::warn!("[live_sessions] failed to delete adopted cursor {from_session_id}: {e}");
        }
        // 附属资源回收走注入端口；adopt 失败时上面已提前 return，旧资源仍在。
        self.history.on_adopt(from_session_id, into_session_id);
        true
    }

    /// 把某单元的全部会话搬到另一个单元地址（worktree 改名后调用），返回搬动的条数。
    ///
    /// # 为什么需要它
    ///
    /// 单元身份 = `WorkspaceKey` = 项目 + **路径**。改名换了路径，于是所有以 key 为索引的
    /// 状态同时失效：侧栏按 key 等值分组（那一行再也挂不上任何会话），持久化行的
    /// `worktree_path` 仍指旧路径（重启后原样复活成孤儿）。本方法是「搬会话」的唯一实现。
    ///
    /// # 契约
    ///
    /// - 地址必须已是**身份形态**（`PartialEq` 按分量逐字比较，不做路径归一）；
    /// - `from == to` 或该单元没有条目 ⇒ `0`，**不 bump**（幂等）；
    /// - 团队成员会话一并搬（它们仍在同一棵树里）；写门（`ResumeCursor::from_entry`）
    ///   照旧跳过落库 —— 与 `.trellis/spec/backend/agent-chat-transports.md` 同一条。
    ///
    /// 锁内只改 map（模块不变量 4），落盘在锁外：`save_cursor` 的 `ON CONFLICT DO UPDATE`
    /// 已含 `project_id` / `worktree_path`，因此持久化行会跟着走。
    pub fn move_unit(&self, from: &WorkspaceSession, to: &WorkspaceSession) -> usize {
        if from == to {
            return 0;
        }
        let moved: Vec<String> = {
            let mut sessions = self.guard();
            let mut moved = Vec::new();
            for entry in sessions.values_mut() {
                if entry.workspace == *from {
                    entry.workspace = to.clone();
                    moved.push(entry.session_id.clone());
                }
            }
            moved
        };
        self.finish_batch(&moved);
        moved.len()
    }

    /// 记录 agent 侧的原生会话 id（hook 上报携带），并把「CLI 换了会话」识别为一次转移。
    ///
    /// 各种情形各有结论（返回值即事实，调用方只需要记日志 / 计数）：
    ///
    /// | 已记录 | 上报 | 结论 |
    /// | --- | --- | --- |
    /// | 无 | 任意 | `Unchanged` / `Blank`：不写 |
    /// | `None` | 非空 | `Recorded`：落盘，**不 bump**（UI 没变化） |
    /// | 同一个 id | 非空 | `Unchanged`：零写入 |
    /// | 不同 id | 非空，**权威** | `Rebound`：换 id + 标题回落 + 轮次清零，落盘并 bump |
    /// | 不同 id | 非空，**信息** | `Rejected`：保留旧身份（子会话不得改写父行） |
    ///
    /// # 为什么不是 first-writer-wins（旧实现）
    ///
    /// 旧注释写着「CLI 的同一条会话后续 hook 上报里 native id 不会变」—— 它把**行**当成了
    /// **会话**。CLI 内 `new` / `/new` 恰好相反：同一个 PTY（同一行）里换一条会话。冻住 id
    /// 的后果是这一行永远指着第一个会话：点行恢复执行 `--resume <旧 id>`（现象 A）。
    ///
    /// # 为什么不是「总是覆盖」
    ///
    /// 子 agent 的上报带着它自己的 session id，无条件覆盖会把父行的身份带走
    /// （`agent-chat-transports.md` 第 39 轮的实测）。子会话门修在模板侧，而模板是数据 ——
    /// 注册表不能假设数据永远对，所以改绑有门槛：只认权威事件。
    ///
    /// # 为什么不 bump 改成 bump
    ///
    /// `native_session_id` **在 wire 上**（`SessionView`），前端拿它铸 conversation 定位键
    /// （`conversationIdOf`，任务面板用）。改绑换了标题与定位键，不 bump 就会让前端继续
    /// 拿着旧会话去查上下文 —— 现象 A 在另一条通道上的复现。
    pub fn record_native_session_id(
        &self,
        session_id: &str,
        native_session_id: &str,
        authority: ReportAuthority,
    ) -> NativeIdOutcome {
        let native_session_id = native_session_id.trim();
        if native_session_id.is_empty() {
            return NativeIdOutcome::Blank;
        }
        // 锁内只做 map 操作与克隆（红线 3 口径）；落盘与日志一律在锁外。
        //
        // 只有「被拒绝 / 改绑」两条日志分支需要旧 id，故 `previous` 只在这两处克隆 ——
        // 稳态路径（`Unchanged`，每回合数次）不付这份分配。
        let (outcome, previous) = {
            let mut sessions = self.guard();
            let Some(entry) = sessions.get_mut(session_id) else {
                return NativeIdOutcome::Unknown;
            };
            // 进入 tab 模式后行级 native id 只由 active tab 投影维护（refresh_line_projection），
            // 迟到的单会话写入不得改绑行身份。
            if entry.has_tabs() {
                (NativeIdOutcome::Rejected, entry.native_session_id.clone())
            } else {
                match entry.native_session_id.as_deref() {
                    Some(current) if current == native_session_id => {
                        (NativeIdOutcome::Unchanged, None)
                    }
                    None => {
                        entry.native_session_id = Some(native_session_id.to_string());
                        (NativeIdOutcome::Recorded, None)
                    }
                    Some(current) if !authority.allows_rebind() => {
                        (NativeIdOutcome::Rejected, Some(current.to_string()))
                    }
                    Some(current) => {
                        let previous = current.to_string();
                        rebind_conversation(entry, native_session_id);
                        (NativeIdOutcome::Rebound, Some(previous))
                    }
                }
            }
        };
        match outcome {
            NativeIdOutcome::Unknown => {
                log::debug!("[live_sessions] native id for unknown session: {session_id}");
            }
            NativeIdOutcome::Rejected => {
                // 排障面：这条上报**想**换身份但不够权威（子会话 / 旧模板）。
                log::debug!(
                    "[live_sessions] informational report cannot rebind {}: {:?} → {}",
                    log_id::short(session_id),
                    previous.as_deref(),
                    log_id::short(native_session_id)
                );
            }
            NativeIdOutcome::Rebound => {
                log::info!(
                    "[live_sessions] {} switched conversation {:?} → {}",
                    log_id::short(session_id),
                    previous.as_deref(),
                    log_id::short(native_session_id)
                );
                self.bump();
                self.persist_entry(session_id);
            }
            NativeIdOutcome::Recorded => {
                // 落盘（闸门内重读最新快照）：重启后 `--resume` 的唯一依据。
                self.persist_entry(session_id);
            }
            NativeIdOutcome::Blank | NativeIdOutcome::Unchanged => {}
        }
        outcome
    }

    /// 按 id 取一条条目的快照（点击恢复时读 agent / native id / cwd）。
    #[must_use]
    pub fn entry(&self, session_id: &str) -> Option<SessionEntry> {
        self.guard().get(session_id).cloned()
    }

    /// 标题解析所需的最小只读视图：`(目标是否已有真标题, agent_id)`。
    ///
    /// tab 模式看目标 tab，单会话看行级。唯一消费者是 `wiring::hooks::resolve_title`
    /// —— 让它不必克隆整个 [`SessionEntry`]（含 `tabs` 与全部 `observations`）就能拿到
    /// 这两个字段，tab 形状也不必泄漏到接线层。未知会话 → `None`。
    #[must_use]
    pub fn title_target(
        &self,
        session_id: &str,
        native_id: &str,
    ) -> Option<(bool, Option<String>)> {
        let native_id = native_id.trim();
        self.guard().get(session_id).map(|entry| {
            let has_real_title = if entry.has_tabs() {
                entry
                    .tabs
                    .get(native_id)
                    .is_some_and(TabState::has_real_title)
            } else {
                entry.has_real_title()
            };
            (has_real_title, entry.agent_id.clone())
        })
    }

    /// 这条会话是否已经绑定了 agent（**廉价读**：锁内 `HashMap` 查一次，不 clone 条目）。
    ///
    /// 唯一消费者是 watcher 的**每拍**（100ms）前台探测判据。用 [`Registry::entry`] 会
    /// 每拍克隆一份 `SessionEntry`（含 `observations` 向量），而这里只需要一个 `bool`。
    ///
    /// 未知会话答 `false`：没有条目 ⇒ 没有身份（不给幽灵行）。
    ///
    /// 两个消费者都是**本 crate 内**的每拍路径（watcher 的前台探测判据、`report_terminal_input`
    /// 的热路径短路），所以它是 `pub(crate)`：不给 crate 外开一个「身份判据」的第二个入口。
    #[must_use]
    pub(crate) fn session_has_agent(&self, session_id: &str) -> bool {
        self.guard()
            .get(session_id)
            .is_some_and(|entry| entry.agent_id.is_some())
    }

    /// 前端写回的「surface 事实」：**只接受有 tab 承载的会话**。
    ///
    /// 载荷语义（调用方契约）：每条 `(session_id, docked_only)` 都是「这条会话此刻被某个
    /// tab 承载，且是否只由右侧 dock 承载」。**没有出现在载荷里的会话保持上次的值** ——
    /// 于是关闭中心 tab 仍留下可点回的恢复行（`false`），关闭 dock tab 仍保持隐藏（`true`），
    /// 而启动期空载荷不会把库里的标记擦掉。
    ///
    /// 返回「是否真的改了」（调用方据此决定是否发版本号）。**相等即 no-op**：不写盘、不 bump。
    /// 这条路径被前端布局观察者高频调用（每次布局变化一次），相等时写入会与快照回推
    /// 互相激发成自循环。
    ///
    /// 锁内只做 map 操作与「谁真的变了」的收集（模块不变量 4）；写穿在锁外持闸门逐条进行
    /// （与 [`Registry::move_unit`] 同形：持闸门重新投影，否则并发写者会用更旧的快照
    /// 把别人刚写的标题 / 原生 id 盖回去）。
    pub fn apply_surface_entries(&self, entries: &[(String, bool)]) -> bool {
        let changed: Vec<String> = {
            let mut sessions = self.guard();
            entries
                .iter()
                .filter_map(|(session_id, docked_only)| {
                    let entry = sessions.get_mut(session_id)?;
                    if entry.docked_only == *docked_only {
                        return None;
                    }
                    entry.docked_only = *docked_only;
                    Some(session_id.clone())
                })
                .collect()
        };
        self.finish_batch(&changed)
    }

    /// 上报类写入的收尾（锁外）：未知会话记 debug，真变化才 bump 版本、写穿侧栏行。
    ///
    /// 写穿对象是**侧栏列表条目**（标题 / 可见性 / kind / 单元地址 / 原生 id）；未列出
    /// 的会话由 `cursor::from_entry` 的 `has_user_input` 门控直接返回 `None`，调用点不重复判断。
    fn finish(&self, session_id: &str, applied: Option<bool>, op: &str) -> bool {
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
    fn finish_batch(&self, changed: &[String]) -> bool {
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

    /// 尝试升级标题（`should_upgrade` 把关：同级可覆盖，弱级永不覆盖强级）。
    ///
    /// 空白候选直接忽略（不把标题改成空串）；未知会话 `false` + `log::debug!`。
    /// 与「用过」的置位无关 —— 终端 / CLI 的后续标题更新走这里，不经过 [`Registry::report`]。
    pub fn set_title(&self, session_id: &str, source: TitleSource, text: &str) -> bool {
        let applied = self.mutate(session_id, |entry| {
            // tab 模式下非 User 标题只能来自 tab 事件 / 行级投影，禁止绕过
            // `refresh_line_projection` 直接改写行标题。
            if entry.has_tabs() && source != TitleSource::User {
                return false;
            }
            if !upgrade_title(entry, source, text) {
                return false;
            }
            true
        });
        self.finish(session_id, applied, "set_title")
    }

    /// 按 `(agent_id, native_session_id)` 更新存活行的标题（conversation 标题观察回调）。
    ///
    /// 复用 `upgrade_title` / `upgrade_tab_title` 准入与覆盖序：`User` 与非 tab 行走行级，
    /// tab 行只改已存在的目标 tab（不 `ensure_tab` 造幽灵 tab、不刷 `last_activity_at`、
    /// 不改 `active_tab`）。同一 native id 同时绑在多条存活行时全部同步，已结束行忽略。
    pub fn set_title_for_native(
        &self,
        agent_id: &str,
        native_session_id: &str,
        source: TitleSource,
        text: &str,
    ) -> bool {
        let agent_id = agent_id.trim();
        let native_id = native_session_id.trim();
        if agent_id.is_empty() || native_id.is_empty() {
            return false;
        }
        let changed = {
            let mut sessions = self.guard();
            let mut changed = Vec::new();
            for (id, entry) in sessions.iter_mut() {
                if line_has_ended(entry) || !matches_native_session(entry, agent_id, native_id) {
                    continue;
                }
                if !entry.has_tabs() || source == TitleSource::User {
                    if upgrade_title(entry, source, text) {
                        changed.push(id.clone());
                    }
                } else if let Some(tab) = entry.tabs.get_mut(native_id) {
                    let tab_changed = upgrade_tab_title(tab, Some(agent_id), source, text);
                    let projection_changed = refresh_line_projection(entry);
                    if projection_changed
                        || (tab_changed && entry.active_tab.as_deref() == Some(native_id))
                    {
                        changed.push(id.clone());
                    }
                }
            }
            changed
        };
        self.finish_batch(&changed)
    }

    /// 为一次缺少 `neeko_session_id` 的 hook 上报解析 live 目标（仅 daemon-hook CLI 使用）。
    ///
    /// 先按 native id 精确命中已绑定存活行（不要求 cwd）；否则在非空 `cwd` 且同 `agent_id`
    /// 的未绑定存活终端中，唯一候选直接返回，多候选取 `last_input_seq` 非零且唯一最大者，
    /// 仍歧义返回 `None`。
    #[must_use]
    pub fn resolve_hook_session(
        &self,
        agent_id: &str,
        native_session_id: &str,
        cwd: Option<&str>,
    ) -> Option<String> {
        let agent_id = agent_id.trim();
        let native_id = native_session_id.trim();
        if agent_id.is_empty() || native_id.is_empty() {
            return None;
        }
        let sessions = self.guard();
        if let Some((id, _)) = sessions.iter().find(|(_, entry)| {
            !line_has_ended(entry) && matches_native_session(entry, agent_id, native_id)
        }) {
            return Some(id.clone());
        }
        let cwd = cwd.map(str::trim).filter(|cwd| !cwd.is_empty())?;
        let candidates: Vec<&SessionEntry> = sessions
            .values()
            .filter(|entry| {
                !line_has_ended(entry)
                    && entry.kind == SessionKind::Terminal
                    && entry.agent_id.as_deref() == Some(agent_id)
                    && entry.cwd == cwd
                    && entry.native_session_id.is_none()
            })
            .collect();
        match candidates.as_slice() {
            [] => None,
            [only] => Some(only.session_id.clone()),
            many => {
                let max_seq = many
                    .iter()
                    .map(|entry| entry.last_input_seq)
                    .filter(|&seq| seq > 0)
                    .max()?;
                let mut best = many.iter().filter(|entry| entry.last_input_seq == max_seq);
                let only = best.next()?;
                if best.next().is_some() {
                    None
                } else {
                    Some(only.session_id.clone())
                }
            }
        }
    }

    /// 标记应用进入退出流程：之后的 `unregister` 只摘内存条目，不删持久化行。
    ///
    /// 必须在任何清理路径之前置位 —— 只有标志先置好，并发的关闭路径才不会把
    /// 「退出」写成「用户删光了所有会话」。
    pub fn begin_shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
    }

    /// 注销会话：先摘表（视图立即看不到），再 best-effort 删掉持久化行。
    ///
    /// 删行而不是标 `Closed`：注销 = 「这条会话从侧栏消失」（用户删除 / 进程结束）。
    /// 退出流程例外（[`Registry::begin_shutdown`]）。
    pub fn unregister(&self, session_id: &str) -> bool {
        let removed = self.guard().remove(session_id).is_some();
        if !removed {
            return false;
        }
        self.bump();
        if self.shutting_down.load(Ordering::SeqCst) {
            return true;
        }
        // 退出流程不回收附属资源：下次启动还能恢复。
        self.history.on_unregister(session_id);
        // 锁外落盘：失败只 warn（会话已经不可见了，不该因为库里写失败而卡住注销）。
        // 与 `persist_entry` 共用闸门：已摘掉内存条目的写者拿到闸门后会重读到 `None`，
        // 不会把刚删的行又写回去（“删完又被一个在途旧快照复活”）。
        let _gate = self.guard_gate();
        if let Err(e) = self.store.delete_cursor(session_id) {
            log::warn!("[live_sessions] failed to delete persisted cursor {session_id}: {e}");
        }
        true
    }

    /// 启动恢复：把持久化行投影回侧栏列表，返回**新插入**的条目数。
    ///
    /// 三条约束：
    /// - 状态一律 `Stopped`（见 `cursor::into_entry`）—— 不建 tab、不起进程、不 emit；
    /// - 已在表里的会话**不覆盖**：本次运行拿到的是更新的事实，恢复不该把它退回停止态；
    /// - 不写回库（只读），且整批只 bump 一次（一次插入 = 一次快照变化）。
    pub fn restore_from_store(&self) -> usize {
        // 同一个原生会话被 `--resume` 多次会留下多行 cursor（每次一个新 session_id）。
        // 先收敛再投影：只留每个「单元 + native id」最新的一行，其余从库里删掉，
        // 否则侧栏会挂着一串同名的重复行，且每启动一次都不会自己变少。
        let (cursors, stale) = dedupe_restorable(self.store.list_restorable());
        for session_id in stale {
            if let Err(e) = self.store.delete_cursor(&session_id) {
                log::warn!("[live_sessions] failed to delete duplicate cursor {session_id}: {e}");
            }
        }
        let restored: Vec<SessionEntry> = cursors
            .iter()
            .filter_map(ResumeCursor::into_entry)
            .collect();
        if restored.is_empty() {
            return 0;
        }
        let inserted = {
            let mut sessions = self.guard();
            let mut inserted = 0;
            for entry in restored {
                if sessions.contains_key(&entry.session_id) {
                    continue;
                }
                sessions.insert(entry.session_id.clone(), entry);
                inserted += 1;
            }
            inserted
        };
        if inserted > 0 {
            self.bump();
        }
        inserted
    }

    /// 快照（wire 前的条目列表）。
    ///
    /// **不做单元过滤**：快照要同时服务三种视图（侧栏按单元、tab 标题、连接页），
    /// 各视图的分组口径不同；过滤与分组统一在前端 selector 里按 `workspaceKey` 等值完成
    /// （红线 12：不拼路径前缀、不比路径）。后端只保证「一份完整、稳定排序的快照」。
    /// 排序：先按单元（`workspace.key()`），单元内**运行优先组**（`running` / `awaitingApproval`）
    /// 整体在前，同组内按 `updated_at`（最近一次运行状态变化时刻）倒序，最后用 id 兜底保证稳定。
    ///
    /// 被点击 / 查看本身不刷新 `updated_at`（见 `SessionEntry::updated_at`），所以查看一条
    /// 空闲会话不会把它顶到运行中的会话前面，也不会刷新行尾相对时间。
    #[must_use]
    pub fn snapshot(&self) -> Vec<SessionEntry> {
        let mut entries: Vec<SessionEntry> = self.guard().values().cloned().collect();
        entries.sort_by_cached_key(|entry| {
            (
                entry.workspace.key(),
                std::cmp::Reverse(entry.state.is_busy()),
                std::cmp::Reverse(entry.updated_at),
                entry.session_id.clone(),
            )
        });
        entries
    }

    /// 这个成员此刻**真的有进程**的会话 id；`None` = 没有。
    ///
    /// # 为什么活性只能问这里
    ///
    /// 进程自然退出会整行删除条目（`wiring::pty::on_exit`），显式关闭会把状态置为
    /// `Stopped` 但保留行（那是「点回来」的入口）—— 两种都满足 `state.is_terminal()`。
    /// 而 `terminal_router::TerminalRouter` 的路由表**不**在自然退出时摘除（退出路径只有
    /// 注册表句柄），所以那里答的是「这个 id 曾经登记过」，拿它当活性会得到「死会话可点」。
    #[must_use]
    pub fn live_session_for_member(&self, team_id: &str, member_id: &str) -> Option<String> {
        self.guard()
            .values()
            .find(|entry| {
                !entry.state.is_terminal() && entry.attribution.is_member_of(team_id, member_id)
            })
            .map(|entry| entry.session_id.clone())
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
    fn mutate<R>(&self, session_id: &str, f: impl FnOnce(&mut SessionEntry) -> R) -> Option<R> {
        self.guard().get_mut(session_id).map(f)
    }

    /// 会话表锁：poison 只意味着某个持锁线程 panic，数据仍可用 —— 容忍继续
    /// （与 `AgentChatManager` 同口径；锁中毒不该让整页会话消失）。
    fn guard(&self) -> MutexGuard<'_, HashMap<String, SessionEntry>> {
        self.sessions.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 落盘闸门（poison 容忍口径同上）。
    fn guard_gate(&self) -> MutexGuard<'_, ()> {
        self.persist_gate
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// 版本 +1 并唤醒挂起的长轮询。
    fn bump(&self) -> u64 {
        let next = self.version.fetch_add(1, Ordering::SeqCst) + 1;
        self.changed.notify_one();
        next
    }

    /// 写穿指定会话的当前状态（best-effort，锁外调用）。
    ///
    /// **必须经闸门重新投影**：调用点在锁内算出变化的「结论」，但不携带快照 —— 否则
    /// 并发写者会用更旧的快照覆盖用户改名 / 原生 id（只在重启后可见）。
    fn persist_entry(&self, session_id: &str) {
        let _gate = self.guard_gate();
        self.write_entry(session_id);
    }

    /// 调用方**必须已持有** [`Registry::persist_gate`]：先读最新条目再写。
    fn write_entry(&self, session_id: &str) {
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

/// 升级条目的标题，返回「是否真的改了」。
///
/// **标题的唯一写入点**。规则集中在这里：准入（`title::admit`，什么不配）、截断、
/// 单调升级（`title::should_upgrade`，谁能覆盖谁）、同值不写。调用方只决定
/// 「何时尝试」而不复述规则。
/// 换会话：同一个 PTY（同一行）里 CLI 换了一条会话（`new` / `/new` / resume 到别的文件）。
///
/// 「哪些字段属于会话」是这里的判据 —— 属于会话的必须一起换，属于行的不能动：
///
/// | 字段 | 层 | 处理 |
/// | --- | --- | --- |
/// | `native_session_id` | 会话 | 改成新的（`--resume` 的目标）|
/// | `title` / `title_source` | 会话 | 回落到构造态（空串 + `Placeholder`），`User` 除外 |
/// | `turn` / `observations` | 会话 | 清零（旧会话的坐标不得算进新会话）|
/// | `state` | 会话 | `Unverified`（没有观察 ⇒ 不知道）；终态行不复活 |
/// | `has_user_input` / `turn_count` / `workspace` | 行 | 不动（用户用过这个终端；历史计数属于行）|
///
/// # 为什么清标题是「回到构造态」而不是第二个文本写点
///
/// 空串 + `Placeholder` **就是** [`SessionEntry::new`] 的不变量形状，因此这里不是「再写一个
/// 标题」，而是「这条会话没有名字了」。`upgrade_title` 仍是唯一的**文本**写点。
///
/// 顺序契约：本函数必须在同一个上报的标题解析**之前**被调用（`wiring::hooks::project`）。
/// 否则 `Prompt` 的「只命名一次」闸门读到旧标题，换会话后永远拿不到新名字 —— claude /
/// codebuddy / qoder 的主题唯一来源就是 `UserPromptSubmit.prompt`，它们会永久哑掉。
fn rebind_conversation(entry: &mut SessionEntry, native_session_id: &str) {
    entry.native_session_id = Some(native_session_id.to_string());
    if !title::survives_conversation_switch(entry.title_source) {
        entry.title.clear();
        entry.title_source = TitleSource::Placeholder;
    }
    entry.turn = 0;
    entry.observations.clear();
    // 终态吸收：关掉的 tab 里 CLI 已经不再写 hook，这里不复活它。
    if !entry.state.is_terminal() {
        entry.state = SessionState::Unverified;
    }
    // 不在此刷新 `updated_at`：随后 `report_authoritative` 的运行信号若推进状态会自行刷新。
}

fn upgrade_title(entry: &mut SessionEntry, source: TitleSource, text: &str) -> bool {
    let Some(title) = title::admit(source, text, entry.agent_id.as_deref()) else {
        // 只在「这条会话还没有任何名字」时记一笔：那正是排障「为什么侧栏没名字」
        // 的场景；已有标题时噪声是常态，逐帧记会把日志刷成噪声。
        if entry.title.is_empty() {
            log::debug!(
                "[live_sessions] title candidate rejected ({source:?}): {:?}",
                text.chars().take(32).collect::<String>()
            );
        }
        return false;
    };
    if !title::should_upgrade(entry.title_source, source) {
        return false;
    }
    if entry.title == title && entry.title_source == source {
        return false;
    }
    entry.title = title;
    entry.title_source = source;
    true
}

/// 用户提交了输入：置可见性，并**开启新一轮但不产生观察**。
///
/// # 为什么不是"记一条 Running"
///
/// 那是旧实现的形状（`state = Running` + 清权威门），而它在新模型里有结构性后果：
/// 一条 rank 高于 `Activity` 的 `Running` 观察**没有任何东西能推翻它**（纯 PTY 没有
/// hook，输出推断 rank 更低）。于是没装 hook 的会话会永久显示"运行中" —— 正是本任务
/// 要消灭的那类谎言。
///
/// 正确语义：用户按了 Enter，**这一轮刚开始，我们还什么都不知道**。所以只翻轮、清掉
/// 上一轮的事实，状态交给随后到达的证据（PTY 的回显 / hook 的 `turn_started`）。
fn mark_entry_user_activity(entry: &mut SessionEntry) -> bool {
    let mut changed = false;
    if !entry.has_user_input {
        entry.has_user_input = true;
        changed = true;
    }
    // tabs 模式下状态只认 tab 事件；行级轮次 / 观察 / 状态冻结，只置位可见性。
    if entry.has_tabs() {
        return changed;
    }
    // 只翻轮：上一轮的 hook / CLI 结论立即失效，而**不**替用户宣称"正在运行"。
    entry.turn = entry.turn.saturating_add(1);
    entry.observations.clear();
    // 观察清空之后必须**重新仲裁**：`state` 恒等于 `arbitrate(observations, turn)`，
    // 否则它就停在上一轮的结论上，而撤诉只会在"有 Activity 观察可删"时生效 ——
    // 于是纯 shell 打完一条命令后永久停在「运行中」（2026-11-30 真机反馈的根因）。
    let next = arbitrated_state(&entry.observations, entry.turn);
    if next != entry.state {
        entry.state = next;
        // 这是一次真实的可见变化（运行中 → 未知），所以算 `changed`；
        // 纯翻轮本身不算（轮次既不持久化也不上 wire）。
        changed = true;
    }
    changed
}

/// 应用一条状态信号并返回 `(是否变化, 是否写穿)`。
///
/// # 唯一判定点
///
/// 一条信号进来，只做两步：**记一条观察**，然后**问仲裁**。状态不再有第二条写入路径。
///
/// # 幂等不变量：重复的相同结论不得推进轮次
///
/// 生产者契约是「只有发生了一次转变才配翻轮」（`live-sessions-state.md`「边沿 vs 电平」）。
/// 这条契约不能只靠调用方自觉：采样型来源（前台进程组探测、将来的屏幕推断）天然是**电平**，
/// 它每 100ms 重发同一个答案。若重发能翻轮，`record` 的 `retain(turn >= new)` 会把 hook
/// 刚写下的 `{Ready, Hook, turn=N}` 每 100ms 抹掉一次 —— rank 4 > 3 只在**同一轮**内成立，
/// 跨轮比较根本不发生。所以「同来源 + 同轮 + 同结论」必须折叠成一次刷新。
///
/// 顺序不可交换：
///
/// 1. `evidence_state_of` 的噪声判据（无待审批时的 `ApprovalResolved`）必须在幂等判定**之前** ——
///    否则一条噪声会被当成「同结论」而刷新 `at`；
/// 2. `turn_after` 必须在 `record` 之前，否则 `TurnStarted` 会把观察记在上一轮、
///    然后立刻被自己的翻轮裁掉。
fn apply_transition(
    entry: &mut SessionEntry,
    session_id: &str,
    signal: Signal,
    declared: Source,
) -> (bool, bool) {
    let outcome = advance_evidence(
        EvidenceCursor::new(&mut entry.state, &mut entry.observations, &mut entry.turn),
        signal,
        declared,
    );
    if !outcome.changed {
        return (false, false);
    }
    // 「这条会话为什么是这个状态」必须能直接从日志回答：说的人是谁（`source`）、
    // 说了什么（`signal`）、在第几轮、从什么变成什么。没有这一行时，真机排查只能
    // 靠猜 —— 而本域的历史缺陷恰恰都是「状态停在旧结论上」，猜不出成因。
    log::info!(
        "[live_sessions] {} {:?} → {:?} ({:?} {signal:?}, turn {})",
        log_id::short(session_id),
        outcome.previous,
        outcome.next,
        outcome.source,
        outcome.turn
    );
    entry.updated_at = now_utc();
    if outcome.turn_finished {
        entry.turn_count = entry.turn_count.saturating_add(1);
    }
    // 本函数**只管状态**，而状态列没有真正的读者：启动恢复把每一行都投影成
    // `Stopped`（`cursor::into_entry`），`status` 只服务于兼容旧 chat 语义。
    // 因此只有「顺带记录了别的事实」的转移值得落盘 —— `turn_count`
    // （`TurnFinished` 累计）与终态。
    //
    // 中间态（Running / AwaitingApproval）**不写**：这条路径的高频调用方是
    // chat 的 16ms 合帧 emit 与 PTY 活动 tick，每次转移同步写一次 SQLite 就是
    // 把阻塞调用压在异步执行器 / reader 线程上（红线 3 取向）。标题 / 可见性 /
    // 原生 id 的落盘不在这里，走 report 家族（那边一次变化的收益是永久的）。
    (true, outcome.turn_finished || outcome.next.is_terminal())
}

/// 仲裁结果的统一兜底：无可用观察 ⇒ `Unverified`（「不知道」，不沿用旧结论也不伪造 `Ready`）。
fn arbitrated_state(observations: &[Observation], turn: u32) -> SessionState {
    evidence::arbitrate(observations, turn).unwrap_or(SessionState::Unverified)
}

/// 这条信号在当前状态下**声称**什么（`None` = 不产生观察）。
///
/// 唯一看当前状态的规则：`ApprovalResolved` 在没有待审批时是噪声（用户误点 / 迟到回执），
/// 不得把空闲会话推进到 `Running`。其余全部是 `evidence::state_of` 的纯映射。
fn evidence_state_of(state: SessionState, signal: Signal) -> Option<SessionState> {
    if matches!(signal, Signal::ApprovalResolved) && state != SessionState::AwaitingApproval {
        return None;
    }
    evidence::state_of(signal)
}

/// 一条证据推进的完整结论（单会话行与 tab 共用同一套规则；唯一判定核心）。
struct TransitionOutcome {
    /// 仲裁结论是否真的改变了状态。
    changed: bool,
    /// 信号是否是 `TurnFinished`（`changed` 为真时调用方据此累计 `turn_count`）。
    turn_finished: bool,
    previous: SessionState,
    next: SessionState,
    turn: u32,
    source: Source,
}

/// 共享证据推进核心：终态吸收 → 噪声判据 → 幂等重复判定 → 翻轮 → 记录 → 仲裁。
///
/// 状态坐标由调用方以 [`EvidenceCursor`] 传入：单会话行用 `SessionEntry` 的行级坐标，
/// tab 用 [`TabState`] 的坐标。规则只此一份，两个形态不复制策略。
fn advance_evidence(
    cursor: EvidenceCursor<'_>,
    signal: Signal,
    declared: Source,
) -> TransitionOutcome {
    let EvidenceCursor {
        state,
        observations,
        turn,
    } = cursor;

    let previous = *state;
    let source = evidence::source_of(signal, declared);
    // 终态吸收（跨轮次）：进程已经不在了，再多的迟到信号都不能复活它。
    // 它必须在记观察之前 —— 否则一条 `Stopped` 观察会被后来的输出翻供。
    if previous.is_terminal() {
        return TransitionOutcome {
            changed: false,
            turn_finished: false,
            previous,
            next: previous,
            turn: *turn,
            source,
        };
    }
    let Some(claimed) = evidence_state_of(previous, signal) else {
        return TransitionOutcome {
            changed: false,
            turn_finished: false,
            previous,
            next: previous,
            turn: *turn,
            source,
        };
    };
    // 同一来源在本轮已经持有相同结论 ⇒ 这条信号不携带新信息（电平的重复采样）。
    let repeated = observations.iter().any(|observation| {
        observation.turn == *turn && observation.source == source && observation.state == claimed
    });
    // 顺序不可交换：`turn_after` 必须在 `record` 之前，否则 `TurnStarted` 会把观察记在
    // 上一轮、然后立刻被自己的翻轮裁掉。
    *turn = evidence::turn_after(*turn, source, evidence::starts_turn(signal) && !repeated);
    evidence::record(
        observations,
        Observation {
            state: claimed,
            source,
            turn: *turn,
            at: now_utc().timestamp_millis(),
        },
    );

    // 没有观察 ⇒ **不知道**。`state` 不能当兜底：它是"上一次的结论"，而轮次可能已经
    // 翻过 —— 拿旧结论充数正是这个任务要消灭的推断。
    let next = arbitrated_state(observations, *turn);
    let changed = next != previous;
    if changed {
        *state = next;
    }
    TransitionOutcome {
        changed,
        turn_finished: matches!(signal, Signal::TurnFinished),
        previous,
        next,
        turn: *turn,
        source,
    }
}

/// 行是否已经结束（PTY 退出 / 会话关闭；或单会话行已落终态）。
///
/// 与 `entry.state.is_terminal()` 分开：tab 聚合可能因单个 tab `Failed` 而呈现终态，
/// 但那不是「这一行结束」—— 后续 tab 事件仍可路由并把聚合改回非终态。
fn line_has_ended(entry: &SessionEntry) -> bool {
    entry.line_ended || (!entry.has_tabs() && entry.state.is_terminal())
}

/// 条目是否归属 `(agent_id, native_id)`（行级原生 id 或任一 tab key）。
fn matches_native_session(entry: &SessionEntry, agent_id: &str, native_id: &str) -> bool {
    entry.agent_id.as_deref() == Some(agent_id)
        && (entry.native_session_id.as_deref() == Some(native_id)
            || entry.tabs.contains_key(native_id))
}

/// 行级信号是否属于 PTY 生命周期终态（只有它们能结束 tabs 模式的行）。
const fn is_terminal_signal(signal: Signal) -> bool {
    matches!(
        signal,
        Signal::Exited | Signal::Failed | Signal::Stopped | Signal::Closed
    )
}

/// tabs 模式下行收到 PTY 终态信号：清空 tab 集合，行级落对应终态并置 `line_ended`。
///
/// 保留行级展示字段（`title` / `title_source` / `native_session_id` / 可见性）作为
/// 侧栏展示与恢复目标；`updated_at` 刷新并写穿。
fn end_line_with_tabs(entry: &mut SessionEntry, signal: Signal, declared: Source) -> (bool, bool) {
    entry.tabs.clear();
    entry.active_tab = None;
    entry.line_ended = true;
    entry.observations.clear();
    entry.turn = 0;
    // 聚合出来的 Failed 可能来自单个 tab；行结束必须按本次终态信号落状态。
    entry.state = SessionState::Unverified;
    let _ = advance_evidence(
        EvidenceCursor::new(&mut entry.state, &mut entry.observations, &mut entry.turn),
        signal,
        declared,
    );
    entry.updated_at = now_utc();
    (true, true)
}

/// 惰性进入 tab 模式：把行级 native id seed 成首个 tab，迁移证据与标题。
///
/// `User` 标题属于行（不迁入 tab，行级保留）。无 native id 时什么也不做 —— 等事件
/// 真正创建首个 tab（[`ensure_tab`]）时再清理行级坐标，空删除不会破坏单会话不变量。
fn enter_tab_mode(entry: &mut SessionEntry) {
    if entry.has_tabs() {
        return;
    }
    let Some(old_native_id) = entry
        .native_session_id
        .clone()
        .filter(|id| !id.trim().is_empty())
    else {
        return;
    };
    let observations = std::mem::take(&mut entry.observations);
    let old_turn = entry.turn;
    entry.turn = 0;
    let (title, title_source) = if entry.title_source == TitleSource::User {
        (String::new(), TitleSource::Placeholder)
    } else {
        (entry.title.clone(), entry.title_source)
    };
    entry.tabs.insert(
        old_native_id.clone(),
        TabState {
            native_session_id: old_native_id.clone(),
            state: entry.state,
            title,
            title_source,
            turn: old_turn,
            observations,
            last_activity_at: now_utc(),
        },
    );
    entry.active_tab = Some(old_native_id);
}

/// 取目标 tab，不存在则创建（空标题 / `Unverified` / 无观察）。
///
/// 创建首个 tab 即真正进入多 tab 模式：行级轮次坐标冻结清零，状态交给聚合投影。
fn ensure_tab<'a>(entry: &'a mut SessionEntry, native_id: &str) -> &'a mut TabState {
    if entry.tabs.is_empty() {
        entry.observations.clear();
        entry.turn = 0;
    }
    let now = now_utc();
    entry
        .tabs
        .entry(native_id.to_string())
        .or_insert_with(|| TabState {
            native_session_id: native_id.to_string(),
            state: SessionState::Unverified,
            title: String::new(),
            title_source: TitleSource::Placeholder,
            turn: 0,
            observations: Vec::new(),
            last_activity_at: now,
        })
}

/// 升级一个 tab 的标题，返回是否真的改了（行级 [`upgrade_title`] 的 tab 形态）。
///
/// 复用同一套准入 + 覆盖序；额外规则：`Prompt` 只允许给尚无真标题的 tab 命名一次。
fn upgrade_tab_title(
    tab: &mut TabState,
    agent_id: Option<&str>,
    source: TitleSource,
    text: &str,
) -> bool {
    if source == TitleSource::Prompt && tab.has_real_title() {
        return false;
    }
    let Some(title) = title::admit(source, text, agent_id) else {
        if tab.title.is_empty() {
            log::debug!(
                "[live_sessions] tab title candidate rejected ({source:?}): {:?}",
                text.chars().take(32).collect::<String>()
            );
        }
        return false;
    };
    if !title::should_upgrade(tab.title_source, source) {
        return false;
    }
    if tab.title == title && tab.title_source == source {
        return false;
    }
    tab.title = title;
    tab.title_source = source;
    true
}

/// 行级展示投影重算 —— tab 模式下 `title` / `title_source` / `state` / `native_session_id`
/// 的唯一写点（**绝不触碰 `updated_at`**：时间戳只由执行路径在 `state` 迁移时刷新）。
///
/// 标题优先级：`User`（保留行级）> active tab 真标题 > 行级上一个真标题（不闪）>
/// `Placeholder`（tabs 空）；状态 = 所有 tab 的聚合（tabs 空且行未结束 → `Unverified`）；
/// native id = active tab（同步持久化恢复目标）。
fn refresh_line_projection(entry: &mut SessionEntry) -> bool {
    let previous_title = entry.title.clone();
    let previous_source = entry.title_source;
    let previous_state = entry.state;
    let previous_native = entry.native_session_id.clone();

    if entry.title_source != TitleSource::User {
        let active_title = entry
            .active_tab
            .as_deref()
            .and_then(|id| entry.tabs.get(id))
            .filter(|tab| tab.has_real_title())
            .map(|tab| (tab.title_source, tab.title.clone()));
        if let Some((source, title)) = active_title {
            entry.title = title;
            entry.title_source = source;
        } else if entry.tabs.is_empty() {
            entry.title.clear();
            entry.title_source = TitleSource::Placeholder;
        }
        // tabs 非空且 active 没有真标题：保持现有行级标题（上一个真标题）。
    }

    entry.state = if entry.tabs.is_empty() {
        if entry.line_ended {
            entry.state
        } else {
            SessionState::Unverified
        }
    } else {
        evidence::aggregate_states(entry.tabs.values().map(|tab| tab.state))
            .unwrap_or(SessionState::Unverified)
    };
    entry.native_session_id = entry.active_tab.clone();

    entry.title != previous_title
        || entry.title_source != previous_source
        || entry.state != previous_state
        || entry.native_session_id != previous_native
}

/// 删除 active tab 后的继任者：`last_activity_at` 最大者；同刻按 native id 升序取首。
fn next_active_tab(tabs: &BTreeMap<String, TabState>) -> Option<String> {
    tabs.iter()
        .max_by(|(id_a, a), (id_b, b)| {
            a.last_activity_at
                .cmp(&b.last_activity_at)
                .then_with(|| id_b.cmp(id_a))
        })
        .map(|(id, _)| id.clone())
}

/// 确保目标 tab 存在、刷新其活动时间，并按需升级标题；返回标题是否真的变了。
///
/// `Viewed` / `Renamed` / 权威 tab 事件共用同一套「先确保 tab，再谈标题」的顺序。
fn touch_tab_title(
    entry: &mut SessionEntry,
    native_id: &str,
    title: Option<(TitleSource, &str)>,
) -> bool {
    let now = now_utc();
    let agent_id = entry.agent_id.clone();
    let tab = ensure_tab(entry, native_id);
    tab.last_activity_at = now;
    match title {
        Some((source, text)) => upgrade_tab_title(tab, agent_id.as_deref(), source, text),
        None => false,
    }
}

/// 把一条 tab 族事件应用到条目（调用方已完成终态守卫）。
fn apply_tab_event(
    entry: &mut SessionEntry,
    native_id: &str,
    kind: TabEventKind,
    title: Option<(TitleSource, &str)>,
) -> bool {
    if kind == TabEventKind::Deleted {
        // 空行上的 Deleted：没有 seed 目标也没有可删的 tab ⇒ 保持单会话路径（no-op）。
        if entry.tabs.is_empty() && entry.native_session_id.as_deref() != Some(native_id) {
            return false;
        }
    }
    enter_tab_mode(entry);
    match kind {
        TabEventKind::Viewed => {
            let title_upgraded = touch_tab_title(entry, native_id, title);
            entry.active_tab = Some(native_id.to_string());
            refresh_line_projection(entry) || title_upgraded
        }
        TabEventKind::Renamed => {
            let was_empty = entry.tabs.is_empty();
            let title_upgraded = touch_tab_title(entry, native_id, title);
            if was_empty && entry.active_tab.is_none() {
                entry.active_tab = Some(native_id.to_string());
            }
            let projection_changed = refresh_line_projection(entry);
            let active_title_upgraded =
                title_upgraded && entry.active_tab.as_deref() == Some(native_id);
            projection_changed || active_title_upgraded
        }
        TabEventKind::Deleted => {
            if entry.tabs.remove(native_id).is_none() {
                return false;
            }
            if entry.active_tab.as_deref() == Some(native_id) {
                entry.active_tab = next_active_tab(&entry.tabs);
            }
            refresh_line_projection(entry)
        }
    }
}

/// 把一条权威状态信号应用到目标 tab 并重投影行级展示（调用方已确认 `has_tabs()`）。
fn apply_authoritative_tab_event(
    entry: &mut SessionEntry,
    native_id: &str,
    title: Option<(TitleSource, &str)>,
    signal: Signal,
) -> bool {
    let previous_state = entry.state;
    // 交互信号（TurnStarted）：用户刚在该 tab 发消息 ⇒ active 切过去；其余信号永不改 active。
    if matches!(signal, Signal::TurnStarted) {
        entry.active_tab = Some(native_id.to_string());
    }
    let title_upgraded = touch_tab_title(entry, native_id, title);
    let outcome = {
        let tab = ensure_tab(entry, native_id);
        advance_evidence(
            EvidenceCursor::new(&mut tab.state, &mut tab.observations, &mut tab.turn),
            signal,
            Source::Hook,
        )
    };
    let active_title_upgraded = title_upgraded && entry.active_tab.as_deref() == Some(native_id);

    // `updated_at` 只跟**行级运行状态迁移**走：聚合 `state` 变了才刷新。标题 / native id /
    // `has_user_input` / `turn_count` 变化照常计入 `row_fact_changed` 决定是否 bump / 落库，
    // 但不单独刷新 `updated_at`（`apply_tab_event` 的查看 / 改名 / 删除同样不碰它）。
    let mut row_fact_changed = false;
    if !entry.has_user_input {
        entry.has_user_input = true;
        row_fact_changed = true;
    }
    if outcome.changed && outcome.turn_finished {
        entry.turn_count = entry.turn_count.saturating_add(1);
        row_fact_changed = true;
    }
    row_fact_changed |= refresh_line_projection(entry);
    if entry.state != previous_state {
        entry.updated_at = now_utc();
    }
    row_fact_changed || active_title_upgraded
}

#[cfg(test)]
mod tests;
