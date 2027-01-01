//! hooks 生产者：CLI hook 上报（[`HookEvent`]）→ 会话标题（`Native` / `Prompt`）+ 权威状态。
//!
//! # 为什么这是**最权威**的标题源
//!
//! 模板（`agent/hooks/templates/`）上报的 `title` 是 CLI **自己的**会话主题：用户给会话起的
//! 名字（pi 的 `getSessionName`、claude 的 `session_title`）优先，退化到首条用户消息。
//! 这比我们从字节流里猜（OSC 标题 / 首条输入行）质量更高 —— 它正是 Codex 那类桌面端
//! 展示在会话列表里的东西，因此映射到 [`TitleSource::Native`]。
//!
//! # 终端 I/O 不是**通用**标题源（第 35 / 37 轮）
//!
//! OSC `onTitleChange` 整条断开（状态栏帧、协议应答、TUI 控件文本都走那条通道）；
//! `term.onData` 的行只对**纯 shell** 生效 —— 裁决在
//! `Registry::report_terminal_input`（`agent_id` 是唯一判据）。agent 会话的标题因此只来自
//! 四类事实源：用户改名、hook `topic`、conversation 缓存里的 provider title、chat 真实 prompt。
//!
//! 因此**没有 `topic` 的 hook 会回落**到 `ConversationManager::cached_title_for_native`
//! （按 registry 条目的 `agent_id` + `event.agent_session_id`）。该方法只读内存缓存，
//! **不扫盘、不触发扫描**（红线 3）—— 缓存刷新由既有 conversation scan 链路负责。
//!
//! # 归因：`hints.neeko_session_id` 优先，`SharedDaemon` 来源有界兜底
//!
//! 会话身份由 PTY 子进程的 env（本地 `CommandBuilder::env` / WSL·SSH 的 shell `export`）
//! 下发，随进程树继承到 agent CLI 与它拉起的 hook shim：
//!
//! ```text
//! shell(我们 spawn、id 已注入) → agent CLI → hook shim(读 NEEKO_SESSION_ID → 上报)
//! ```
//!
//! 带 hint 时精确命中，零查询成本。只有 `HookProcessEnv::SharedDaemon` 来源（如 Codex，hook
//! 由共享 daemon 拉起、读不到 PTY 环境）才在无 hint 时回落 `Registry::resolve_hook_session`
//! 做有界归属；PtyInherited 来源缺 hint 一律丢弃，不按 cwd 猜。
//!
//! 未知会话（会话已注销、或 id 来自嵌套 agent 的父会话）一律丢弃：注册表**绝不为它建条目**。

use std::sync::Arc;

use tauri::Manager;

use crate::agent::chat::notify::event_keys;
use crate::agent::hooks::ingest::dispatch::HookSink;
use crate::agent::hooks::ingest::event::HookEvent;
use crate::common::agent::descriptor::{descriptor_by_hook_source, HookProcessEnv};
use crate::conversation::ConversationManager;
use crate::live_sessions::emit_changed;
use crate::live_sessions::entry::TitleSource;
use crate::live_sessions::registry::{NativeIdOutcome, Registry, ReportAuthority, TabEventKind};
use crate::live_sessions::state::Signal;
use crate::AppStateWrapper;

/// 只被状态表消费的语义键 —— 常量本体在 hook 上报域（模板 argv 与 Rust 表同源）。
///
/// 这里 re-export 是为了让「状态机读它」与「模板写它」引用同一个符号：本域只消费，
/// 不定义（定义在 [`crate::agent::hooks::ingest::event::EVENT_TURN_STARTED`]）。
pub(crate) use crate::agent::hooks::ingest::event::EVENT_TURN_STARTED;
use crate::agent::hooks::ingest::event::{
    EVENT_SESSION_DELETED, EVENT_SESSION_RENAMED, EVENT_SESSION_STARTED, EVENT_SESSION_VIEWED,
};

/// 一条 hook 上报在投影层的**处置类别** —— 语义键 → 处置的唯一分类点。
///
/// 「哪些事件算权威 / 哪些是 tab 族 / 哪些只配更新标题」的答案只有这一张表：任何
/// 第二张判据（内联 `if event_key == …`）都会成为漂移源，症状是「状态跳了但身份没换」。
/// 集合互斥且穷尽（[`Disposition::Informational`] 是兜底臂）：新增语义键时编译器强制
/// 在此显式处置，不会静默落入错误分支。
///
/// 键名直接引用 agent 域的**常量单一源**（`event_keys` / `ingest::event`）：模板与
/// 通知分类用的是同一份词汇表，这里再抄一遍字面量就会在模板改名时静默失效。
#[derive(Debug, PartialEq, Eq)]
enum Disposition {
    /// tab 族语义键 → [`TabEventKind`]（`Deleted` 不解析标题）。
    Tab(TabEventKind),
    /// CLI 启动 / 换会话：身份权威，但**不**代表「用户在用」、也**不**开启一轮 ——
    /// 只改绑 native id 与标题，不置可见性、不记状态观察。
    SessionStarted,
    /// 权威状态信号 → [`Signal`]（来自 CLI 自己的生命周期，而非 PTY 字节流推断）。
    Authoritative(Signal),
    /// 纯信息事件：只允许更新标题。
    Informational,
}

/// 语义键 → 处置的唯一映射（[`project`] 据此静态分发）。
#[must_use]
fn classify(event_key: &str) -> Disposition {
    match event_key {
        EVENT_SESSION_VIEWED => Disposition::Tab(TabEventKind::Viewed),
        EVENT_SESSION_RENAMED => Disposition::Tab(TabEventKind::Renamed),
        EVENT_SESSION_DELETED => Disposition::Tab(TabEventKind::Deleted),
        EVENT_SESSION_STARTED => Disposition::SessionStarted,
        event_keys::TURN_COMPLETED => Disposition::Authoritative(Signal::TurnFinished),
        // 「有活在飞」（后台子 agent 在会话已判完成后才起来，如定时任务 / ctrl+b 转后台）。
        // 没有这条腿时该会话会**永久**停在 Ready：上一次的 `turn_completed` 已写下结论，
        // 字节推断（含子 agent 的 spinner 帧）再也推不动它，直到用户下一次提交输入。
        // 本键把「还在干活」定成权威事实；门保持置位是有意的 —— 收尾由模板补发的那条
        // `turn_completed` 负责（模板的花名册保证两边成对）。
        EVENT_TURN_STARTED => Disposition::Authoritative(Signal::TurnStarted),
        event_keys::APPROVAL_REQUESTED | event_keys::INPUT_REQUESTED => {
            Disposition::Authoritative(Signal::ApprovalRequested)
        }
        event_keys::SESSION_FAILED => Disposition::Authoritative(Signal::Failed),
        _ => Disposition::Informational,
    }
}

/// 上报归属的会话 id（`hints.neeko_session_id`，trim 后非空）。
#[must_use]
fn attributed_session(event: &HookEvent) -> Option<&str> {
    event
        .hints
        .neeko_session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

/// 解析上报归属的 live session id：hint 优先；`SharedDaemon` 来源无 hint 时走有界兜底。
fn attributed_session_or_fallback(
    registry: &Registry,
    source: &str,
    event: &HookEvent,
) -> Option<String> {
    if let Some(id) = attributed_session(event) {
        return Some(id.to_string());
    }
    let descriptor = descriptor_by_hook_source(source)?;
    if !matches!(descriptor.hook_process_env, HookProcessEnv::SharedDaemon) {
        return None;
    }
    registry.resolve_hook_session(descriptor.id, &event.agent_session_id, event.cwd.as_deref())
}

/// 把一条 hook 上报投影进注册表；返回「真的有变化」（调用方据此发一次变更事件）。
///
/// 标题、可见性与状态同属一次上报，故**只走一次注册表写入**（一次 hook 只
/// [`emit_changed`] 一次）：
/// - 有 `topic` ⇒ 用它做标题，**来源由上报声明**（[`HookEvent::topic_with_source`]）：
///   `session_title` / `thread_name` 是 CLI 自述（`Native`），`prompt` 是用户敲的字
///   （`Prompt`）；
/// - `Prompt` 只给**还没有真标题**的会话命名：它是逐轮事件，否则标题会随每条消息跳一次；
/// - **只有** `topic` 缺失且 registry 尚无真标题时才回落 `cached_title_for`
///   （registry 条目的 `agent_id` + `event.agent_session_id`）查 conversation 缓存；
/// - 权威事件 ⇒ 置位 `has_user_input`、记一条 rank 最高的观察；
/// - `session_started`（CLI 启动 / 换会话）⇒ 权威改绑 native id + 按主题命名，但
///   **不**置 `has_user_input`、不记状态观察（启动 ≠ 用户在用）；
/// - 纯信息事件 ⇒ 只更新标题；
/// - tab 族语义键（`session_viewed` / `session_renamed` / `session_deleted`）⇒ 走
///   [`Registry::report_tab_event`]（`Deleted` 不解析标题）；已进入 tab 模式的权威信号走
///   [`Registry::report_authoritative_tab`]，不写行级原生 id，标题与状态由目标 tab 投影。
///
/// 归属优先取 `hints.neeko_session_id`；`source` 为 `/hook/{source}` 的路由段，用于在
/// 无 hint 时识别 [`HookProcessEnv::SharedDaemon`] 来源并做有界归属兜底。
///
/// 回落标题是 `Native`（缓存里的就是 CLI 自述或转录里的 AI 标题）：`should_upgrade`
/// 保证用户改名（`User`）永不被覆盖。`cached_title_for` 由调用方注入，生产实现只读
/// 内存缓存（**不触发扫描 / 不读盘**，红线 3）；测试可注入固定值而不碰 Tauri 运行时。
fn project(
    registry: &Registry,
    source: &str,
    event: &HookEvent,
    cached_title_for: &dyn Fn(&str, &str) -> Option<String>,
) -> bool {
    let Some(session_id) = attributed_session_or_fallback(registry, source, event) else {
        return false;
    };
    let session_id = session_id.as_str();
    let native_id = event.agent_session_id.trim();

    match classify(event.event.as_str()) {
        // tab 族事件：先于权威信号与单会话原生 id 写入。`Deleted` 不解析标题（不查缓存）。
        Disposition::Tab(kind) => {
            let resolved = match kind {
                TabEventKind::Deleted => None,
                _ => resolve_title(registry, event, session_id, cached_title_for),
            };
            let title = borrowed_title(&resolved);
            registry.report_tab_event(session_id, native_id, kind, title)
        }
        // CLI 会话启动 / 换会话（pi / omp 的 `session_start`）：携带的 `agent_session_id`
        // 是当前会话的权威身份（模板子会话门已挡掉嵌套 agent），但**不**代表「用户在用」
        // —— 权威只用于改绑身份，可见性与状态观察都不动。
        Disposition::SessionStarted => record_identity_and_title(
            registry,
            event,
            session_id,
            native_id,
            ReportAuthority::Authoritative,
            cached_title_for,
        ),
        Disposition::Authoritative(signal) => {
            // 排查面：**哪个事件真的到了**。hook 链路失效时症状与「来源不存在」完全一样
            // （会话停在输出推断上），而事件名是唯一能区分二者的证据。
            log::debug!(
                "[live_sessions] hook {} → {signal:?} for {}",
                event.event,
                crate::live_sessions::log_id::short(session_id)
            );
            // 路由判据（tab / 单会话）与标题解析时机都由注册表决定：单会话必须先写
            // native id 再解析标题（换会话会清旧标题），tab 路径无此约束。
            registry.report_authoritative_signal(session_id, native_id, signal, || {
                resolve_title(registry, event, session_id, cached_title_for)
            })
        }
        // 信息事件按**信息**权威记录 native id（注册表拒绝改绑，子会话带不走父行身份）。
        Disposition::Informational => record_identity_and_title(
            registry,
            event,
            session_id,
            native_id,
            ReportAuthority::Informational,
            cached_title_for,
        ),
    }
}

/// 「按权威性记录 native id → 解析标题 → 只写标题（不置可见性）」的共享编排腿。
///
/// 顺序是契约：改绑会清掉旧标题，必须先于 `resolve_title` 的「`Prompt` 只命名一次」
/// 闸门（读 `has_real_title()`）—— 顺序反过来，claude / codebuddy / qoder（主题唯一
/// 来源是 `UserPromptSubmit.prompt`）换会话后会永久保留旧名字。
///
/// `Informational` 永远不可能 `Rebound`（注册表拒绝信息权威改绑），故
/// 「改绑算可见变化」的返回值对两条腿同样成立。
fn record_identity_and_title(
    registry: &Registry,
    event: &HookEvent,
    session_id: &str,
    native_id: &str,
    authority: ReportAuthority,
    cached_title_for: &dyn Fn(&str, &str) -> Option<String>,
) -> bool {
    let outcome = registry.record_native_session_id(session_id, native_id, authority);
    let resolved = resolve_title(registry, event, session_id, cached_title_for);
    let title = borrowed_title(&resolved);
    let retitled = registry.report(session_id, title, false);
    outcome == NativeIdOutcome::Rebound || retitled
}

/// 把 [`resolve_title`] 的拥有所有权结果借成注册表入口需要的 `(TitleSource, &str)`。
fn borrowed_title(title: &Option<(TitleSource, String)>) -> Option<(TitleSource, &str)> {
    title
        .as_ref()
        .map(|(source, text)| (*source, text.as_str()))
}

/// 这条上报能提供的标题（来源 + 文本），`None` = 这次上报对标题没有新信息。
///
/// 两条腿的优先级是**观测时序**决定的，不是质量序：
/// 1. 上报自带主题（含它声明的来源）；
/// 2. 没有主题时才去问 conversation 缓存 —— 缓存是**扫描快照**，比事件时刻旧，
///    所以只在「目标还没有真标题」时使用（tab 模式看目标 tab，单会话看行级；
///    与注册表同一判据）。
///
/// `Prompt` 的「先到者胜」不是特例而是语义：标题回答「这次会话要谈什么」，只有第一条
/// 通过判据的意图有这个信息；同一会话的后续 prompt 不改变主题（tab 模式下按目标 tab 判）。
fn resolve_title(
    registry: &Registry,
    event: &HookEvent,
    session_id: &str,
    cached_title_for: &dyn Fn(&str, &str) -> Option<String>,
) -> Option<(TitleSource, String)> {
    let native_id = event.agent_session_id.trim();
    // 单次廉价快照：Prompt 闸门与缓存回落读同一份注册表视图，且**不克隆** tabs /
    // observations（`title_target` 只回两个字段）。
    let (target_has_real_title, agent_id) = registry
        .title_target(session_id, native_id)
        .unwrap_or((false, None));
    if let Some((source, text)) = event.topic_with_source() {
        // 未知会话照旧交给 `report_*`（它记 debug 并丢弃）：不在这里提前 return，
        // 否则排障时「上报来了但没归属」会变成一行日志都没有。
        let names_only_once = source == TitleSource::Prompt && target_has_real_title;
        return (!names_only_once).then(|| (source, text.to_string()));
    }
    if target_has_real_title {
        return None;
    }
    let agent_id = agent_id?;
    cached_title_for(&agent_id, native_id).map(|title| (TitleSource::Native, title))
}

/// 投递入口（本域自己消费，见 [`on_hook_event`] 的调用方 sink）。
///
/// 未归属的上报直接返回 `false`，不打印（hook 可能来自并非本应用拉起的终端，
/// 那是常态而非缺陷；要排障时把 `is_usable` 一侧的日志打开即可）。
///
/// 回落只调 [`ConversationManager::cached_title_for_native`]：纯内存查表。缓存刷新
/// 由既有 conversation scan 链路负责，hook 的阻塞池线程**不做磁盘扫描**（红线 3）。
fn on_hook_event(
    registry: &Registry,
    conversation: &ConversationManager,
    source: &str,
    app: &tauri::AppHandle,
    event: &HookEvent,
) -> bool {
    let changed = project(registry, source, event, &|agent_id, native_id| {
        let title = conversation
            .cached_title_for_native(agent_id, native_id)
            .unwrap_or_else(|err| {
                log::warn!("[live_sessions] conversation cache lookup failed: {err:#}");
                None
            });
        if title.is_none() {
            // 回落是**机会性**的：缓存未命中是常态（没扫到 / 该 adapter 的原生 id 与 hook 的
            // `agent_session_id` 不同名）。记一行 debug，排障时能区分「没命」与「没调」。
            log::debug!("[live_sessions] no cached title for {agent_id}:{native_id}");
        }
        title
    });
    if changed {
        emit_changed(app, registry.version());
    }
    changed
}

/// 写回 CLI 的会话名（push 的对偶：pull）。
///
/// # 只有 `User` 来源可写回
///
/// 名字从 Neeko 流向 CLI 是一次**指令**，而它不是：`Prompt` / `Native` 是我们对会话的推断，
/// 写回会把「Neeko 的猜测」变成「CLI 的事实」，而 CLI 自己的命名质量比我们高（它才是主题的
/// 生产者）。所以只有用户在本应用里**显式改名**（[`TitleSource::User`]）才越过这条线 ——
/// 与 `survives_conversation_switch` 同源：用户手写的名字属于这一行。
///
/// 判定抽成纯函数（`writable_cli_name`）：它是 C1 的唯一判据，测试不需要 `AppHandle`。
pub(crate) fn cli_session_name(app: &tauri::AppHandle, session_id: &str) -> Option<String> {
    let state = app.state::<AppStateWrapper>();
    writable_cli_name(&state.live_sessions.entry(session_id)?)
}

/// 该行应该写回 CLI 的会话名（`None` = 不碰 CLI 的命名）。
fn writable_cli_name(entry: &crate::live_sessions::SessionEntry) -> Option<String> {
    (entry.title_source == TitleSource::User && !entry.title.is_empty())
        .then(|| entry.title.clone())
}

/// 装配用的消费者入口（组合根把它与通知 sink 并列传给 `agent::hooks::boot`）。
///
/// 让 ingest 层**不知道**谁在消费：它只拿一组 `HookSink` 按序投递，本域的投影逻辑
/// 留在本域（依赖方向：组合根 → 各域，而不是 agent ↔ live_sessions 互指）。
#[must_use]
pub(crate) fn sink() -> HookSink {
    Arc::new(|app, source, event| {
        let state = app.state::<AppStateWrapper>();
        on_hook_event(
            &state.live_sessions,
            &state.conversation_manager,
            source,
            app,
            event,
        );
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::chat::session_store::SqliteSessionStore;
    use crate::common::git::WorkspaceSession;
    use crate::live_sessions::entry::{SessionEntry, SessionKind, SessionState};
    use std::sync::Arc;

    fn fresh_registry() -> Registry {
        Registry::new(Arc::new(
            SqliteSessionStore::open_in_memory().expect("in-memory session store"),
        ))
    }

    /// 注册一条终端会话（与 PTY 生产者的形状一致：占位空标题、未 has_user_input）。
    fn registry_with_terminal(session_id: &str) -> Registry {
        let registry = fresh_registry();
        registry.register(
            SessionEntry::new(
                session_id,
                SessionKind::Terminal,
                Some("claude-code".into()),
                WorkspaceSession::of("p1", Some("/proj-wt".into())),
                "/proj-wt",
            )
            .with_state(SessionState::Running),
        );
        registry
    }

    fn event(key: &str, hints_id: Option<&str>, title: Option<&str>) -> HookEvent {
        event_with_source(key, hints_id, title, None)
    }

    /// 同上，但声明主题来源（`None` = 旧 shim 的缺省语义：CLI 自述）。
    fn event_with_source(
        key: &str,
        hints_id: Option<&str>,
        title: Option<&str>,
        title_source: Option<&str>,
    ) -> HookEvent {
        HookEvent {
            agent_session_id: "agent-1".into(),
            event: key.into(),
            cwd: Some("/proj-wt".into()),
            detail: None,
            title: title.map(str::to_string),
            title_source: title_source.map(str::to_string),
            // 上报序号只服务团队域的乱序判定；live-sessions 的投影不读它。
            seq: None,
            hints: crate::agent::hooks::ingest::attribution::EnvHints {
                neeko_session_id: hints_id.map(str::to_string),
                project_id: Some("p1".into()),
                // 团队身份只对团队域有意义（普通终端会话没有）。
                team_id: None,
                team_member_id: None,
            },
        }
    }

    /// 既有用例不关心 conversation 回落：注入一个「缓存未命中」解析器。
    /// 局部定义遮蔽 `use super::*` 带来的同名 glob 导入。
    fn project(registry: &Registry, event: &HookEvent) -> bool {
        super::project(registry, "", event, &|_agent_id, _native_id| None)
    }

    fn project_cached(
        registry: &Registry,
        event: &HookEvent,
        cached_title_for: &dyn Fn(&str, &str) -> Option<String>,
    ) -> bool {
        super::project(registry, "", event, cached_title_for)
    }

    /// 精确归因（`hints.neeko_session_id`）⇒ 标题落到 `Native`，且 `has_user_input` 置位。
    #[test]
    fn report_names_the_session_and_engages_it() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event("turn_completed", Some("pty-1"), Some("修复登录竞态"))
        ));

        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "修复登录竞态");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert!(entry.has_user_input);
    }

    /// AC4：**提交 prompt 的事件**（claude / codebuddy / qoder 面唯一携带主题文本的那个）
    /// 必须在**没有任何历史扫描**的情况下给出标题。
    ///
    /// 双向反证：
    /// - 若把 `CLAUDE_COMPAT_ENTRIES` 里新增的 prompt 事件删掉（或 shim 不取 `prompt` 字段），
    ///   标题只能靠 conversation 缓存回落 —— 而缓存要等用户打开过 History 才会 hydrate，
    ///   于是「开机后第一个会话没有标题」；
    /// - 若可见性/标题仍以「有真标题」为门（旧的 `isListedSession`），这条会话在侧栏里
    ///   整条不出现。
    #[test]
    fn prompt_event_names_the_session_without_peeking_at_history() {
        let registry = registry_with_terminal("pty-1");
        // 空缓存：注入一个恒 miss 的回落解析器，模拟「本次运行还没扫过盘」。
        let changed = project_cached(
            &registry,
            &event_with_source(
                EVENT_TURN_STARTED,
                Some("pty-1"),
                Some("帮我修一下登录跳转的竞态"),
                Some("prompt"),
            ),
            &|_agent_id, _native_id| None,
        );

        assert!(changed);
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "帮我修一下登录跳转的竞态");
        assert_eq!(
            entry.title_source,
            TitleSource::Prompt,
            "用户敲的字是 Prompt：来源错了会让同一句话在历史列表被判成另一种质量级"
        );
        assert!(
            entry.has_user_input,
            "提交 prompt 同时意味着「用户开始用它了」"
        );
    }

    /// 提示词是**逐轮**事件，标题只回答「这次会话要谈什么」：后续 prompt 不得改名。
    ///
    /// 反证：去掉 `resolve_title` 的 `names_only_once` 判据，本用例立刻红 ——
    /// 那正是「侧栏标题随每条消息跳一次」的形态。
    #[test]
    fn later_prompts_do_not_rename_an_already_named_session() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event_with_source(
                EVENT_TURN_STARTED,
                Some("pty-1"),
                Some("帮我修一下登录跳转的竞态"),
                Some("prompt"),
            ),
            &|_, _| None,
        ));

        // 第二次上报对标题没有新信息 ⇒ 不产生变更（不重写、也不触发一次侧栏刷新）。
        let changed = project_cached(
            &registry,
            &event_with_source(
                EVENT_TURN_STARTED,
                Some("pty-1"),
                Some("顺便把这两处测试也补上"),
                Some("prompt"),
            ),
            &|_, _| None,
        );

        assert_eq!(
            registry.snapshot()[0].title,
            "帮我修一下登录跳转的竞态",
            "第一条意图才是主题；后续 prompt 只能推进状态"
        );
        assert!(!changed, "改名没发生就不该发变更事件");
    }

    /// CLI 自己写的会话名（`session_title`）比用户敲的字更浓缩，可以覆盖 Prompt。
    #[test]
    fn cli_session_title_upgrades_a_prompt_title() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event_with_source(
                EVENT_TURN_STARTED,
                Some("pty-1"),
                Some("can you please fix the login race"),
                Some("prompt"),
            ),
            &|_, _| None,
        ));
        assert_eq!(registry.snapshot()[0].title_source, TitleSource::Prompt);

        assert!(project_cached(
            &registry,
            &event_with_source(
                event_keys::TURN_COMPLETED,
                Some("pty-1"),
                Some("修复登录跳转竞态"),
                Some("native"),
            ),
            &|_, _| None,
        ));

        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "修复登录跳转竞态");
        assert_eq!(entry.title_source, TitleSource::Native);
    }

    /// 现象 B 的端到端锚点：CLI 在**同一个 PTY** 里换了会话（`/new`），下一条上报带着
    /// 新的 `agent_session_id` 与新的主题 ⇒ 这一行必须换成新会话的名字与身份。
    ///
    /// 双向反证（两个产物各一行代码）：
    /// - 把 `record_native_session_id` 改回 first-writer-wins（旧实现）⇒ 标题仍固在旧主题
    ///   （`Prompt` 的「只命名一次」闸门读到旧标题），本用例红；
    /// - 把身份写入挪到 `resolve_title` **之后** ⇒ 同样红 —— 顺序是契约，不是巧合。
    #[test]
    fn a_prompt_renames_the_row_after_the_cli_switched_conversations() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event_with_source(
                EVENT_TURN_STARTED,
                Some("pty-1"),
                Some("先修一下登录跳转的竞态"),
                Some("prompt"),
            ),
            &|_, _| None,
        ));
        assert_eq!(registry.snapshot()[0].title_source, TitleSource::Prompt);

        // `/new`：CLI 换了会话，同一个 PTY 下发来新的原生 id 与新的首条意图。
        let mut switched = event_with_source(
            EVENT_TURN_STARTED,
            Some("pty-1"),
            Some("给支付回调补上幂等"),
            Some("prompt"),
        );
        switched.agent_session_id = "agent-2".into();
        assert!(project_cached(&registry, &switched, &|_, _| None));

        let entry = &registry.snapshot()[0];
        assert_eq!(
            entry.native_session_id.as_deref(),
            Some("agent-2"),
            "点行恢复的 --resume 目标必须是新会话（现象 A）"
        );
        assert_eq!(
            entry.title, "给支付回调补上幂等",
            "新会话要能重新命名（现象 B）"
        );
        assert_eq!(entry.title_source, TitleSource::Prompt);
    }

    /// 换会话后如果那条上报**不带**主题（`turn_completed` 且 CLI 没给 topic），行上不能
    /// 继续挂着旧会话的主题 —— 回落占位（“这一行现在没有名字”）比说假话好。
    #[test]
    fn a_switch_without_a_topic_drops_the_stale_title() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event(
                event_keys::TURN_COMPLETED,
                Some("pty-1"),
                Some("旧会话的主题")
            ),
            &|_, _| None,
        ));

        let mut switched = event(event_keys::TURN_COMPLETED, Some("pty-1"), None);
        switched.agent_session_id = "agent-2".into();
        project_cached(&registry, &switched, &|_, _| None);

        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "", "旧主题是旧会话的投影");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
        assert_eq!(entry.native_session_id.as_deref(), Some("agent-2"));
    }

    /// `session_started`（pi/omp `session_start`）：`/new` 后**立即**把行改绑到新会话，
    /// 不等下一条 turn 上报；标题回落占位（旧会话主题不得冒充新会话），版本号 bump。
    ///
    /// 反证：把这个事件当普通信息事件（`Informational`）处理 ⇒ `record_native_session_id`
    /// 拒绝改绑，本用例红的正是「恢复仍指历史会话」那条现象。
    #[test]
    fn session_started_rebinds_the_row_immediately() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event(
                event_keys::TURN_COMPLETED,
                Some("pty-1"),
                Some("旧会话的主题")
            ),
            &|_, _| None,
        ));
        let before = registry.version();

        let mut started = event(EVENT_SESSION_STARTED, Some("pty-1"), None);
        started.agent_session_id = "agent-2".into();
        assert!(
            project_cached(&registry, &started, &|_, _| None),
            "改绑是可见变化，必须通知前端重拉"
        );

        let entry = &registry.snapshot()[0];
        assert_eq!(entry.native_session_id.as_deref(), Some("agent-2"));
        assert_eq!(entry.title, "");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
        assert!(entry.has_user_input, "行的可见性属于行，不随换会话重置");
        assert!(registry.version() > before);
    }

    /// `session_started` 在**首次**启动时只记录原生 id（供恢复寻址）且**不置可见性**、
    /// 不 bump（UI 上没有可见变化）：启动一个 agent 不等于用户已经用过它。
    #[test]
    fn session_started_on_a_fresh_row_records_identity_without_engaging() {
        let registry = registry_with_terminal("pty-1");
        let before = registry.version();

        let mut started = event(EVENT_SESSION_STARTED, Some("pty-1"), None);
        started.agent_session_id = "agent-1".into();
        assert!(!project_cached(&registry, &started, &|_, _| None));

        let entry = &registry.snapshot()[0];
        assert_eq!(entry.native_session_id.as_deref(), Some("agent-1"));
        assert!(!entry.has_user_input, "未使用过的会话不得出现在侧栏");
        assert_eq!(registry.version(), before);
    }

    /// 已安装的旧 shim 不带 `title_source`：按既有语义解释为 CLI 自述（Native），
    /// 不得因为缺字段就把标题丢掉。
    #[test]
    fn legacy_reports_without_a_source_stay_native() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event(
                event_keys::TURN_COMPLETED,
                Some("pty-1"),
                Some("修复登录跳转竞态")
            ),
            &|_, _| None,
        ));
        assert_eq!(registry.snapshot()[0].title_source, TitleSource::Native);
    }

    /// Codex 的 `turn_completed` 必须把状态落到 Ready；随后仅由 PTY 重绘产生的
    /// 输出活动不得再把它推回 Running。
    #[test]
    fn turn_completed_settles_status_against_output_activity() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event("turn_completed", Some("pty-1"), Some("修复登录竞态"))
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.state, SessionState::Ready);

        assert!(!registry.apply_activity("pty-1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
    }

    /// 后台子 agent 在会话已判完成后才起来（定时任务 / ctrl+b 转后台）：
    /// 模板补发 `turn_started` 把「还在干活」定成权威事实。少了这条腿，上一次
    /// `turn_completed` 置的门会让字节推断再也推不动它 —— 会话永久停在 Ready。
    #[test]
    fn turn_started_reopens_a_settled_session_against_output_activity() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event(
                event_keys::TURN_COMPLETED,
                Some("pty-1"),
                Some("跑后台任务")
            )
        ));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        assert!(project(
            &registry,
            &event(EVENT_TURN_STARTED, Some("pty-1"), None)
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.state, SessionState::Running);
        // 收尾由模板在孩子清空后补发的 turn_completed 负责（成对）。这期间的 spinner
        // 字节不该把状态推回 Ready —— 靠的是 hook 的 `Running` 观察 rank 更高，
        // 而不是某个需要记得复位的布尔。
        assert_eq!(entry.turn, 1, "hook 的 turn_started 开启了新一轮");

        assert!(project(
            &registry,
            &event(event_keys::TURN_COMPLETED, Some("pty-1"), None)
        ));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
    }

    /// 迟到的非权威上报（`session_started` 的 resume 形态 / 未知信息键）只允许补标题，
    /// 不得改写完成态：两条腿都不记状态观察，标题只随同源升级。
    #[test]
    fn late_non_authoritative_reports_keep_the_hook_verdict() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event("turn_completed", Some("pty-1"), Some("first title"))
        ));
        assert!(project(
            &registry,
            &event(EVENT_SESSION_STARTED, Some("pty-1"), Some("richer title"))
        ));
        assert!(project(
            &registry,
            &event("mystery_event", Some("pty-1"), Some("later title"))
        ));

        let entry = &registry.snapshot()[0];
        assert_eq!(entry.state, SessionState::Ready);
        assert_eq!(entry.title, "later title");
        assert!(!registry.apply_activity("pty-1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
    }

    /// 审批 / 等待输入都是权威状态；普通 PTY 输出不能覆盖。
    #[test]
    fn approval_events_settle_status_against_output_activity() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event("approval_requested", Some("pty-1"), None)
        ));
        assert_eq!(registry.snapshot()[0].state, SessionState::AwaitingApproval);
        assert!(!registry.apply_activity("pty-1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::AwaitingApproval);
    }

    /// 失败事件是终止态；迟到输出不得复活。
    #[test]
    fn failure_event_settles_status_against_output_activity() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event("session_failed", Some("pty-1"), None)
        ));
        assert_eq!(registry.snapshot()[0].state, SessionState::Failed);
        assert_eq!(
            registry.snapshot()[0].observations.len(),
            1,
            "终止态由仲裁跨轮次吸收，之后不再记任何观察"
        );
        assert!(!registry.apply_activity("pty-1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Failed);
    }

    /// 占位标题（opencode 的 `New session - <ISO>`）不算主题：不写标题，但 `has_user_input` 照置。
    #[test]
    fn placeholder_topic_only_engages() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event(
                "turn_completed",
                Some("pty-1"),
                Some("New session - 2026-10-31T10:00:00.000Z")
            )
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "", "占位标题不写进注册表");
        assert!(entry.has_user_input, "但用户确实用过了");
    }

    /// 没有标题的上报只置 `has_user_input`（不把标题改成空串）。
    #[test]
    fn report_without_topic_keeps_the_existing_title() {
        let registry = registry_with_terminal("pty-1");
        registry.set_title("pty-1", TitleSource::Prompt, "npm test");
        assert!(project(
            &registry,
            &event("turn_completed", Some("pty-1"), None)
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "npm test", "已有标题不被空值覆盖");
        assert!(entry.has_user_input);
    }

    /// 用户改名永不被 hook 改写（`User` 比 `Native` 强）。
    #[test]
    fn user_title_survives_hook_reports() {
        let registry = registry_with_terminal("pty-1");
        registry.set_title("pty-1", TitleSource::User, "我的会话");
        assert!(project(
            &registry,
            &event("turn_completed", Some("pty-1"), Some("别的名字"))
        ));
        assert_eq!(registry.snapshot()[0].title, "我的会话");
    }

    /// 只取标题、不置 `has_user_input` 的未知语义键（模板可独立发版）。
    #[test]
    fn informational_event_titles_without_engaging() {
        let registry = registry_with_terminal("pty-1");
        assert!(project(
            &registry,
            &event("mystery_event", Some("pty-1"), Some("标题"))
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "标题");
        assert!(!entry.has_user_input, "信息类事件不代表用户在用");
    }

    /// 没有 `neeko_session_id`（非本应用拉起的终端）⇒ 全部丢弃，且不按 cwd 猜。
    #[test]
    fn unattributed_report_is_ignored_even_with_matching_cwd() {
        let registry = registry_with_terminal("pty-1");
        assert!(!project(
            &registry,
            &event("turn_completed", None, Some("不该出现的标题"))
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "", "cwd 相同也不猜");
        assert!(!entry.has_user_input);
    }

    /// 未知会话 id（已注销 / 父会话残留）⇒ 丢弃，不凭空建条目。
    #[test]
    fn unknown_session_is_dropped_without_creating_an_entry() {
        let registry = registry_with_terminal("pty-1");
        assert!(!project(
            &registry,
            &event("turn_completed", Some("ghost"), Some("标题"))
        ));
        assert_eq!(registry.snapshot().len(), 1);
    }

    /// 重复上报不改变版本号（`turn_completed` 会随每轮重复到达）。
    #[test]
    fn repeated_report_is_idempotent() {
        let registry = registry_with_terminal("pty-1");
        let report = event("turn_completed", Some("pty-1"), Some("同一个标题"));
        assert!(project(&registry, &report));
        let version = registry.version();
        assert!(!project(&registry, &report), "同值不重复写");
        assert_eq!(registry.version(), version);
    }

    /// 第 35 轮：hook 没带 `topic` ⇒ 按 registry 条目的 `agent_id` + hook 的
    /// `agent_session_id` 回落 conversation 缓存里的 provider title（`Native`）。
    ///
    /// 变异验证：把 `project` 里的 `None =>` 回落分支删掉，本用例必须转红。
    #[test]
    fn missing_topic_falls_back_to_conversation_cache() {
        let registry = registry_with_terminal("pty-1");
        let lookup: std::cell::RefCell<Vec<(String, String)>> = std::cell::RefCell::new(Vec::new());
        let changed = project_cached(
            &registry,
            &event("turn_completed", Some("pty-1"), None),
            &|agent_id, native_id| {
                lookup
                    .borrow_mut()
                    .push((agent_id.to_string(), native_id.to_string()));
                Some("缓存里的会话标题".to_string())
            },
        );

        assert!(changed);
        assert_eq!(
            lookup.into_inner(),
            vec![("claude-code".to_string(), "agent-1".to_string())],
            "只用 registry 条目的 agent + hook 原生 id 定址，不按 cwd 猜"
        );
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "缓存里的会话标题");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert!(entry.has_user_input);
    }

    /// `topic` 存在时缓存**不得**参与（topic 优先，且不查缓存）。
    #[test]
    fn topic_present_never_consults_the_cache() {
        let registry = registry_with_terminal("pty-1");
        let consulted = std::cell::Cell::new(false);
        assert!(project_cached(
            &registry,
            &event("turn_completed", Some("pty-1"), Some("hook 主题")),
            &|_agent_id, _native_id| {
                consulted.set(true);
                Some("缓存里的会话标题".to_string())
            },
        ));
        assert!(!consulted.get(), "有 topic 时不得回落缓存");
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "hook 主题");
        assert_eq!(entry.title_source, TitleSource::Native);
    }

    /// 用户改名（`User`）不被缓存回落改写 —— `should_upgrade` 的唯一裁决点。
    #[test]
    fn user_title_survives_cache_fallback() {
        let registry = registry_with_terminal("pty-1");
        registry.set_title("pty-1", TitleSource::User, "我的会话");
        assert!(project_cached(
            &registry,
            &event("turn_completed", Some("pty-1"), None),
            &|_agent_id, _native_id| Some("缓存里的会话标题".to_string()),
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "我的会话");
        assert_eq!(entry.title_source, TitleSource::User);
    }

    /// 已有 `Native` 标题不被较旧的 conversation 缓存快照改写。
    #[test]
    fn existing_native_title_survives_cache_fallback() {
        let registry = registry_with_terminal("pty-1");
        registry.set_title("pty-1", TitleSource::Native, "hook 当时的标题");
        let consulted = std::cell::Cell::new(false);
        assert!(project_cached(
            &registry,
            &event("turn_completed", Some("pty-1"), None),
            &|_agent_id, _native_id| {
                consulted.set(true);
                Some("缓存里的旧标题".to_string())
            },
        ));
        assert!(!consulted.get(), "已有真标题时不得再查扫描缓存");
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "hook 当时的标题");
        assert_eq!(entry.title_source, TitleSource::Native);
    }

    /// 缓存未命中 / 条目无 agent（纯 shell）⇒ 不写标题，但仍完成状态与可见性转移。
    #[test]
    fn cache_miss_never_fabricates_a_title() {
        let registry = registry_with_terminal("pty-1");
        assert!(project_cached(
            &registry,
            &event("turn_completed", Some("pty-1"), None),
            &|_agent_id, _native_id| None,
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
        assert!(entry.has_user_input);
        assert_eq!(entry.state, SessionState::Ready);
    }

    // ── 多 tab 路由（切片 C）──────────────────────────────────────────────

    /// opencode 终端夹具：agent 已识别、尚未进入 tab 模式、没有用户输入。
    fn registry_with_opencode_terminal(session_id: &str) -> Registry {
        let registry = fresh_registry();
        registry.register(SessionEntry::new(
            session_id,
            SessionKind::Terminal,
            Some("opencode".into()),
            WorkspaceSession::of("p1", Some("/proj-wt".into())),
            "/proj-wt",
        ));
        registry
    }

    /// 构造带指定 native id 的上报事件。
    fn tab_event(
        key: &str,
        hints_id: &str,
        native_id: &str,
        title: Option<&str>,
        title_source: Option<&str>,
    ) -> HookEvent {
        let mut event = event_with_source(key, Some(hints_id), title, title_source);
        event.agent_session_id = native_id.to_string();
        event
    }

    /// `classify` 纯映射的全表断言：每个语义键恰有一类处置，未知键兜底 `Informational`。
    #[test]
    fn classify_maps_every_semantic_key_exactly_once() {
        use Disposition::{Authoritative, Informational, SessionStarted, Tab};
        assert_eq!(classify(EVENT_SESSION_VIEWED), Tab(TabEventKind::Viewed));
        assert_eq!(classify(EVENT_SESSION_RENAMED), Tab(TabEventKind::Renamed));
        assert_eq!(classify(EVENT_SESSION_DELETED), Tab(TabEventKind::Deleted));
        assert_eq!(classify(EVENT_SESSION_STARTED), SessionStarted);
        assert_eq!(
            classify(EVENT_TURN_STARTED),
            Authoritative(Signal::TurnStarted)
        );
        assert_eq!(
            classify(event_keys::TURN_COMPLETED),
            Authoritative(Signal::TurnFinished)
        );
        assert_eq!(
            classify(event_keys::APPROVAL_REQUESTED),
            Authoritative(Signal::ApprovalRequested)
        );
        assert_eq!(
            classify(event_keys::INPUT_REQUESTED),
            Authoritative(Signal::ApprovalRequested)
        );
        assert_eq!(
            classify(event_keys::SESSION_FAILED),
            Authoritative(Signal::Failed)
        );
        // 模板可独立发版：未知键只配更新标题（不置可见性、不记观察）。
        for unknown in ["mystery_event", ""] {
            assert_eq!(classify(unknown), Informational, "{unknown:?} 必须兜底");
        }
    }

    /// 新键分派：viewed 切 active、renamed 改目标 tab 标题但不抢 active、deleted 删 tab。
    #[test]
    fn tab_event_keys_route_viewed_renamed_and_deleted() {
        let registry = registry_with_opencode_terminal("pty-1");

        // session_viewed：进入 tab 模式并把新 tab 设为 active。
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-a",
                Some("A 标题"),
                Some("native")
            )
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert!(entry.has_tabs(), "首个 tab 族事件惰性进入 tab 模式");
        assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
        assert_eq!(entry.title, "A 标题");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert!(!entry.has_user_input, "打开 tab 不算用户在用");

        // 第二个 tab：仍是一条会话行，active 跟随当前查看的 tab。
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-b",
                Some("B 标题"),
                Some("native")
            )
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.tabs.len(), 2);
        assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
        assert_eq!(entry.title, "B 标题");
        assert_eq!(entry.native_session_id.as_deref(), Some("tab-b"));

        // session_renamed 后台 tab：只更新目标 tab，行级投影不变（不 bump 版本号）。
        let changed = project(
            &registry,
            &tab_event(
                EVENT_SESSION_RENAMED,
                "pty-1",
                "tab-a",
                Some("A 改名"),
                Some("native"),
            ),
        );
        assert!(!changed, "后台改名不改变行级投影 ⇒ 不 bump");
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
        assert_eq!(entry.title, "B 标题", "后台改名不得抢行标题");
        assert_eq!(
            entry.tabs.get("tab-a").unwrap().title,
            "A 改名",
            "renamed 必须路由到目标 tab"
        );

        // session_renamed active tab：行标题跟随更新。
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_RENAMED,
                "pty-1",
                "tab-b",
                Some("B 改名"),
                Some("native")
            )
        ));
        assert_eq!(registry.entry("pty-1").unwrap().title, "B 改名");

        // session_deleted：删后台 tab 不改行级投影（不 bump），tab 集合移除该 tab。
        let changed = project(
            &registry,
            &tab_event(EVENT_SESSION_DELETED, "pty-1", "tab-a", None, None),
        );
        assert!(!changed, "删后台 tab 不改行级投影 ⇒ 不 bump");
        let entry = registry.entry("pty-1").unwrap();
        assert!(
            !entry.tabs.contains_key("tab-a"),
            "deleted 必须移除目标 tab"
        );
        assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
        assert_eq!(entry.title, "B 改名");
    }

    /// 缺省 title 的 session_viewed 不覆盖现有标题，也不查缓存。
    #[test]
    fn session_viewed_without_title_keeps_existing_title_and_skips_cache() {
        let registry = registry_with_opencode_terminal("pty-1");
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-a",
                Some("A 标题"),
                Some("native")
            )
        ));
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-b",
                Some("B 标题"),
                Some("native")
            )
        ));

        let consulted = std::cell::Cell::new(false);
        let changed = project_cached(
            &registry,
            &tab_event(EVENT_SESSION_VIEWED, "pty-1", "tab-a", None, None),
            &|_agent_id, _native_id| {
                consulted.set(true);
                Some("不该出现的缓存标题".to_string())
            },
        );

        assert!(changed, "active 切回 tab-a 是可见变化");
        assert!(!consulted.get(), "目标 tab 已有真标题时不得回落缓存");
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
        assert_eq!(entry.title, "A 标题", "缺省标题不覆盖现有标题");
    }

    /// session_deleted 不消费载荷里的标题，也不查缓存。
    #[test]
    fn session_deleted_ignores_payload_title_and_cache() {
        let registry = registry_with_opencode_terminal("pty-1");
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-a",
                Some("A 标题"),
                Some("native")
            )
        ));
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-b",
                Some("B 标题"),
                Some("native")
            )
        ));

        let consulted = std::cell::Cell::new(false);
        let changed = project_cached(
            &registry,
            &tab_event(
                EVENT_SESSION_DELETED,
                "pty-1",
                "tab-b",
                Some("删除附带标题"),
                Some("native"),
            ),
            &|_agent_id, _native_id| {
                consulted.set(true);
                Some("缓存标题".to_string())
            },
        );

        assert!(changed);
        assert!(!consulted.get(), "Deleted 不解析标题、不查缓存");
        let entry = registry.entry("pty-1").unwrap();
        assert!(!entry.tabs.contains_key("tab-b"));
        assert_eq!(
            entry.active_tab.as_deref(),
            Some("tab-a"),
            "删 active 切到剩余 tab"
        );
        assert_eq!(entry.title, "A 标题");
        assert!(
            entry.tabs.values().all(|tab| tab.title != "删除附带标题"),
            "Deleted 载荷标题不得写入任何 tab"
        );
    }

    /// tabs 模式权威信号按目标 tab 路由，不回落旧行级写入 / 不改绑行级原生 id。
    #[test]
    fn tabs_mode_authoritative_signals_route_to_target_tab() {
        let cases: [(&str, SessionState, bool); 4] = [
            (EVENT_TURN_STARTED, SessionState::Running, true),
            (event_keys::TURN_COMPLETED, SessionState::Ready, false),
            (
                event_keys::APPROVAL_REQUESTED,
                SessionState::AwaitingApproval,
                false,
            ),
            (event_keys::SESSION_FAILED, SessionState::Failed, false),
        ];
        for (key, expected, active_moves) in cases {
            let registry = registry_with_opencode_terminal("pty-1");
            assert!(registry.report_tab_event(
                "pty-1",
                "tab-a",
                TabEventKind::Viewed,
                Some((TitleSource::Native, "A 标题"))
            ));
            let changed = project(&registry, &tab_event(key, "pty-1", "tab-b", None, None));
            assert!(changed, "{key} 必须经 tab 路由产生可见变化");

            let entry = registry.entry("pty-1").unwrap();
            let target = entry.tabs.get("tab-b").unwrap_or_else(|| {
                panic!("{key} 未路由到 report_authoritative_tab：目标 tab 未被创建")
            });
            assert_eq!(target.state, expected, "{key} 必须更新目标 tab 状态");
            assert_eq!(entry.state, expected, "{key} 行级状态 = tab 聚合");
            assert!(entry.observations.is_empty(), "{key} 不得写行级观察");
            assert_eq!(entry.turn, 0, "{key} 不得推进行级轮次");
            let expected_active = if active_moves { "tab-b" } else { "tab-a" };
            assert_eq!(
                entry.active_tab.as_deref(),
                Some(expected_active),
                "{key}：只有 TurnStarted 允许切 active"
            );
            assert_eq!(
                entry.native_session_id.as_deref(),
                Some(expected_active),
                "{key}：行级 native id 只镜像 active tab（未调用 record_native_session_id）"
            );
            assert_eq!(
                entry.title, "A 标题",
                "{key} 无标题载荷时保持 active 行标题"
            );
            assert!(!entry.line_ended, "{key} 不得把 tabs 行当成行结束");
        }
    }

    /// tabs 模式 Prompt 的「只命名一次」闸门按目标 tab 判断。
    #[test]
    fn tabs_prompt_names_only_once_per_target_tab() {
        let registry = registry_with_opencode_terminal("pty-1");
        assert!(project(
            &registry,
            &tab_event(EVENT_SESSION_VIEWED, "pty-1", "tab-a", None, None)
        ));

        // tab-a 首次 prompt 命名成功。
        assert!(project(
            &registry,
            &tab_event(
                EVENT_TURN_STARTED,
                "pty-1",
                "tab-a",
                Some("A 的第一句话"),
                Some("prompt")
            )
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.tabs.get("tab-a").unwrap().title, "A 的第一句话");
        assert_eq!(entry.title, "A 的第一句话");

        // tab-a 再次 prompt：目标 tab 已有真标题 ⇒ 不改名、无可见变化。
        let changed = project(
            &registry,
            &tab_event(
                EVENT_TURN_STARTED,
                "pty-1",
                "tab-a",
                Some("A 的第二句话"),
                Some("prompt"),
            ),
        );
        assert!(!changed, "tab-a 已命名，第二条 prompt 必须被闸门挡住");
        assert_eq!(
            registry
                .entry("pty-1")
                .unwrap()
                .tabs
                .get("tab-a")
                .unwrap()
                .title,
            "A 的第一句话"
        );

        // tab-b 没有真标题 ⇒ tab-a 的标题不阻碍 tab-b 首次命名。
        assert!(project(
            &registry,
            &tab_event(
                EVENT_TURN_STARTED,
                "pty-1",
                "tab-b",
                Some("B 的第一句话"),
                Some("prompt")
            )
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.tabs.get("tab-b").unwrap().title, "B 的第一句话");
        assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
        assert_eq!(entry.title, "B 的第一句话");

        // tab-b 再次 prompt 同样被挡住。
        let changed = project(
            &registry,
            &tab_event(
                EVENT_TURN_STARTED,
                "pty-1",
                "tab-b",
                Some("B 的第二句话"),
                Some("prompt"),
            ),
        );
        assert!(!changed);
        assert_eq!(
            registry
                .entry("pty-1")
                .unwrap()
                .tabs
                .get("tab-b")
                .unwrap()
                .title,
            "B 的第一句话"
        );
    }

    /// conversation 缓存回落按 `(agent_id, native_id)` 分 tab：只查目标 tab 且用 trim 后的 id。
    #[test]
    fn tabs_cache_fallback_is_scoped_per_target_tab_and_trimmed() {
        let registry = registry_with_opencode_terminal("pty-1");
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-a",
                Some("A 标题"),
                Some("native")
            )
        ));

        let lookups: std::cell::RefCell<Vec<(String, String)>> =
            std::cell::RefCell::new(Vec::new());
        let changed = project_cached(
            &registry,
            &tab_event(EVENT_TURN_STARTED, "pty-1", " tab-b ", None, None),
            &|agent_id, native_id| {
                lookups
                    .borrow_mut()
                    .push((agent_id.to_string(), native_id.to_string()));
                Some("缓存 B 标题".to_string())
            },
        );

        assert!(changed);
        assert_eq!(
            lookups.borrow().as_slice(),
            &[("opencode".to_string(), "tab-b".to_string())],
            "缓存键按 (agent_id, trim 后 native_id) 定址目标 tab"
        );
        let entry = registry.entry("pty-1").unwrap();
        let tab_b = entry.tabs.get("tab-b").expect("trim 后的 id 建档");
        assert_eq!(tab_b.title, "缓存 B 标题");
        assert_eq!(tab_b.title_source, TitleSource::Native);
        assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
        assert_eq!(entry.title, "缓存 B 标题");

        // 目标 tab 已有真标题 ⇒ 不再查缓存（另一事件、同样无 topic）。
        let consulted = std::cell::Cell::new(false);
        let changed = project_cached(
            &registry,
            &tab_event(EVENT_TURN_STARTED, "pty-1", "tab-b", None, None),
            &|_agent_id, _native_id| {
                consulted.set(true);
                Some("缓存里的旧标题".to_string())
            },
        );
        assert!(!consulted.get(), "已有真标题的 tab 不得回落缓存");
        assert!(!changed, "状态与标题都没变");

        // 另一个已有真标题的 tab 同样不查缓存。
        let consulted_a = std::cell::Cell::new(false);
        assert!(project_cached(
            &registry,
            &tab_event(EVENT_SESSION_VIEWED, "pty-1", "tab-a", None, None),
            &|_agent_id, _native_id| {
                consulted_a.set(true);
                Some("不该出现".to_string())
            },
        ));
        assert!(!consulted_a.get(), "tab-a 已有真标题，不查缓存");
        assert_eq!(registry.entry("pty-1").unwrap().title, "A 标题");
    }

    /// tabs 模式下未知信息事件不得绕过 `refresh_line_projection` 直接改行标题。
    #[test]
    fn tabs_informational_event_cannot_bypass_line_projection() {
        let registry = registry_with_opencode_terminal("pty-1");
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "tab-a",
                Some("A 标题"),
                Some("native")
            )
        ));
        let version = registry.version();

        let changed = project(
            &registry,
            &tab_event(
                "mystery_event",
                "pty-1",
                "tab-a",
                Some("绕过投影的标题"),
                Some("native"),
            ),
        );

        assert!(!changed, "信息事件不得直接改写行级标题");
        assert_eq!(registry.version(), version, "无可见变化不 bump");
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.title, "A 标题", "行级标题保持 active tab 投影");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert_eq!(
            entry.tabs.get("tab-a").unwrap().title,
            "A 标题",
            "非 tab 族信息事件不写目标 tab"
        );
        assert!(!entry.has_user_input);
    }

    /// 未归属（无 `neeko_session_id`）的 tab 族事件仍直接丢弃，不进入 tab 模式。
    #[test]
    fn unattributed_tab_event_is_dropped_without_entering_tab_mode() {
        let registry = registry_with_opencode_terminal("pty-1");
        let version = registry.version();
        for key in [
            EVENT_SESSION_VIEWED,
            EVENT_SESSION_RENAMED,
            EVENT_SESSION_DELETED,
        ] {
            assert!(!project(
                &registry,
                &event_with_source(key, None, Some("不该出现的标题"), Some("native"))
            ));
        }
        let entry = registry.entry("pty-1").unwrap();
        assert!(!entry.has_tabs());
        assert_eq!(entry.title, "");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
        assert_eq!(registry.version(), version);
    }

    /// 单会话 → tab 模式切换瞬间：先到的单会话权威事件被惰性迁移进旧 native id 的 tab，
    /// 后续权威信号才走 tab 路由（同会话事件按序投递的竞态前提）。
    #[test]
    fn single_session_to_tab_mode_switch_migrates_then_routes_authoritatively() {
        let registry = registry_with_opencode_terminal("pty-1");

        // 未进入 tab 模式时 tab 权威入口是 no-op（不落回旧路径，也不创建 tab）。
        assert!(!registry.report_authoritative_tab("pty-1", "agent-1", None, Signal::TurnStarted));

        // ① viewed 尚未到达：旧单会话路径照常写行级信息。
        assert!(project(
            &registry,
            &tab_event(
                event_keys::TURN_COMPLETED,
                "pty-1",
                "agent-1",
                Some("旧会话标题"),
                Some("native")
            )
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert!(!entry.has_tabs(), "未收到 tab 族事件前不进入 tab 模式");
        assert_eq!(entry.native_session_id.as_deref(), Some("agent-1"));
        assert_eq!(entry.state, SessionState::Ready);
        assert_eq!(entry.title, "旧会话标题");
        assert!(entry.has_user_input);

        // ② 首个 viewed（另一 tab）：进入 tab 模式，旧 native id 被 seed 成 tab。
        assert!(project(
            &registry,
            &tab_event(
                EVENT_SESSION_VIEWED,
                "pty-1",
                "agent-2",
                Some("新 tab 标题"),
                Some("native")
            )
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert!(entry.has_tabs());
        let seeded = entry.tabs.get("agent-1").expect("旧 native id seed 成 tab");
        assert_eq!(seeded.state, SessionState::Ready, "行级证据随 tab 迁移");
        assert_eq!(seeded.title, "旧会话标题", "行级标题迁入旧 tab");
        assert_eq!(entry.active_tab.as_deref(), Some("agent-2"));
        assert_eq!(entry.title, "新 tab 标题");
        assert_eq!(entry.native_session_id.as_deref(), Some("agent-2"));

        // ③ 之后同一 native id 的权威事件走 tab 路由，不写行级观察。
        assert!(project(
            &registry,
            &tab_event(EVENT_TURN_STARTED, "pty-1", "agent-2", None, None)
        ));
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(
            entry.tabs.get("agent-2").unwrap().state,
            SessionState::Running
        );
        assert_eq!(entry.state, SessionState::Running);
        assert!(entry.observations.is_empty(), "tab 模式下禁止行级证据写入");
        assert_eq!(entry.turn, 0);
        assert_eq!(entry.active_tab.as_deref(), Some("agent-2"));
    }

    fn register_codex_terminal(registry: &Registry, session_id: &str, cwd: &str) {
        registry.register(SessionEntry::new(
            session_id,
            SessionKind::Terminal,
            Some("codex".into()),
            WorkspaceSession::of("p1", Some(cwd.to_string())),
            cwd,
        ));
    }

    fn registry_with_codex_terminal(session_id: &str, cwd: &str) -> Registry {
        let registry = fresh_registry();
        register_codex_terminal(&registry, session_id, cwd);
        registry
    }

    #[test]
    fn codex_daemon_hook_without_hint_binds_unique_live_terminal_by_cwd() {
        let registry = registry_with_codex_terminal("codex-1", "/proj-wt");
        let event = event_with_source("turn_started", None, Some("修复登录竞态"), Some("prompt"));
        assert!(super::project(&registry, "codex", &event, &|_, _| None));
        let entry = registry.entry("codex-1").unwrap();
        assert_eq!(entry.native_session_id.as_deref(), Some("agent-1"));
        assert_eq!(entry.title, "修复登录竞态");
        assert_eq!(entry.title_source, TitleSource::Prompt);
        assert!(entry.has_user_input);
    }

    #[test]
    fn codex_daemon_hook_ambiguous_without_recent_input_is_dropped() {
        let registry = registry_with_codex_terminal("codex-1", "/proj-wt");
        register_codex_terminal(&registry, "codex-2", "/proj-wt");
        let event = event_with_source("turn_started", None, Some("不该出现的标题"), Some("prompt"));
        assert!(!super::project(&registry, "codex", &event, &|_, _| None));
        for id in ["codex-1", "codex-2"] {
            let entry = registry.entry(id).unwrap();
            assert_eq!(entry.title, "");
            assert_eq!(entry.native_session_id, None);
        }
    }

    #[test]
    fn codex_daemon_hook_uses_most_recent_input_when_ambiguous() {
        let registry = registry_with_codex_terminal("codex-1", "/proj-wt");
        register_codex_terminal(&registry, "codex-2", "/proj-wt");
        assert!(registry.report_terminal_input("codex-1", "first"));
        assert!(registry.report_terminal_input("codex-2", "second"));
        let event = event_with_source("turn_started", None, Some("修复登录竞态"), Some("prompt"));
        assert!(super::project(&registry, "codex", &event, &|_, _| None));
        assert_eq!(
            registry
                .entry("codex-2")
                .unwrap()
                .native_session_id
                .as_deref(),
            Some("agent-1")
        );
        assert_eq!(registry.entry("codex-1").unwrap().native_session_id, None);
    }

    #[test]
    fn pty_inherited_agent_without_hint_is_still_dropped() {
        let registry = registry_with_terminal("pty-1");
        let event = event_with_source("turn_completed", None, Some("不该出现"), Some("native"));
        assert!(!super::project(&registry, "claude", &event, &|_, _| None));
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.title, "");
        assert!(!entry.has_user_input);
    }

    #[test]
    fn codex_daemon_hook_exact_native_match_does_not_require_cwd() {
        let registry = registry_with_codex_terminal("codex-1", "/proj-wt");
        registry.record_native_session_id("codex-1", "agent-1", ReportAuthority::Authoritative);
        let mut event = event_with_source(
            crate::agent::hooks::ingest::event::EVENT_TITLE_CHANGED,
            None,
            Some("修复登录竞态"),
            None,
        );
        event.cwd = None;
        assert!(super::project(&registry, "codex", &event, &|_, _| None));
        assert_eq!(registry.entry("codex-1").unwrap().title, "修复登录竞态");
    }

    #[test]
    fn title_changed_updates_title_without_user_input_or_state_change() {
        let registry = registry_with_terminal("pty-1");
        let event = event_with_source(
            crate::agent::hooks::ingest::event::EVENT_TITLE_CHANGED,
            Some("pty-1"),
            Some("新会话名"),
            None,
        );
        assert!(project(&registry, &event));
        let entry = registry.entry("pty-1").unwrap();
        assert_eq!(entry.title, "新会话名");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert!(!entry.has_user_input);
        assert_eq!(entry.state, SessionState::Running);
    }
}

#[cfg(test)]
mod name_tests {
    use super::*;
    use crate::common::git::WorkspaceSession;
    use crate::live_sessions::entry::{SessionEntry, SessionKind};

    fn entry_with(source: TitleSource, title: &str) -> SessionEntry {
        let mut entry = SessionEntry::new(
            "pty-1",
            SessionKind::Terminal,
            Some("pi".into()),
            WorkspaceSession::of("p1", Some("/proj-wt".into())),
            "/proj-wt",
        );
        entry.title = title.to_string();
        entry.title_source = source;
        entry
    }

    /// **只有**用户显式改名可以写回 CLI。
    ///
    /// 这条判据的否定侧比肯定侧更重要：`Native` / `Prompt` 是我们对会话的**推断**，
    /// 写回会把推断变成 CLI 的事实（而 CLI 才是主题的生产者）。变异验证：去掉
    /// `title_source == User` 这一半，`Native` 用例立刻红。
    #[test]
    fn only_a_user_title_is_written_back_to_the_cli() {
        assert_eq!(
            writable_cli_name(&entry_with(TitleSource::User, "我自己的名字")).as_deref(),
            Some("我自己的名字")
        );
        for automatic in [
            TitleSource::Native,
            TitleSource::Prompt,
            TitleSource::Placeholder,
        ] {
            assert_eq!(
                writable_cli_name(&entry_with(automatic, "自动标题")),
                None,
                "{automatic:?} 是推断，不得写回 CLI 的命名"
            );
        }
    }

    /// 空白不是名字：`User` + 空串（损坏 / 清空后）不得把 CLI 的名字写成空。
    #[test]
    fn an_empty_title_is_never_written_back() {
        assert_eq!(writable_cli_name(&entry_with(TitleSource::User, "")), None);
    }
}
