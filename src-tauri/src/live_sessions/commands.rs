//! live-sessions IPC：快照 + long-poll 版本等待（命令层极薄，红线 6）。

use std::time::Duration;

use serde::Deserialize;
use tauri::State;

use crate::live_sessions::entry::TitleSource;
use crate::live_sessions::events::{emit_changed, notify_if_changed};
use crate::live_sessions::registry::Registry;
use crate::live_sessions::view::{LiveSessionsSnapshot, LiveSessionsWait};
use crate::{AppError, AppStateWrapper};

/// 长轮询默认挂起时长（前端 25s 续挂；后端上限内自兜底）。
const WAIT_TIMEOUT_DEFAULT_MS: u64 = 25_000;
/// 后端允许的最短挂起（低于它等价于空转轮询）。
const WAIT_TIMEOUT_MIN: Duration = Duration::from_secs(1);
/// 后端允许的最长挂起（与 `terminal_drain_wait` 同为 30s 上限）。
const WAIT_TIMEOUT_MAX: Duration = Duration::from_secs(30);

/// 把请求的挂起时长钳制进允许区间（纯函数，便于单测）。
///
/// `None` / `Some(0)` = 用默认值：前端把「没想法」和「立刻返回」混为一谈时，
/// 默认值必须是一个**有用的**挂起时长（否则退化成忙循环）。
#[must_use]
fn clamp_wait_timeout(timeout_ms: Option<u64>) -> Duration {
    let requested = match timeout_ms {
        Some(ms) if ms > 0 => ms,
        _ => WAIT_TIMEOUT_DEFAULT_MS,
    };
    Duration::from_millis(requested).clamp(WAIT_TIMEOUT_MIN, WAIT_TIMEOUT_MAX)
}

/// 列出 live session 快照（**全量**，不分单元）。
///
/// 快照要同时服务三种视图（侧栏按单元 / tab 标题 / 连接页），各视图的分组口径不同；
/// 后端只交出一份完整、稳定排序的快照，按 `workspaceKey` 等值的分组由前端 selector 完成。
/// 曾经的 `workspace: Option<WorkspaceSession>` 参数从未被调用方使用，却让这里多出一套
/// 与前端并行的「单元归属」判据（`UnitScope::owns` 按 cwd 最深根 vs 前端按 key 等值）——
/// 两套判据迟早对不上，故删除。
#[tauri::command]
pub async fn list_live_sessions(
    state: State<'_, AppStateWrapper>,
) -> Result<LiveSessionsSnapshot, AppError> {
    Ok(state.live_sessions.snapshot_view())
}

/// 版本未变则挂起，直到注册表版本变化或超时（credit-pull：不推全量快照）。
///
/// 返回 `changed: false` 表示「这段时间没有任何变更」—— 前端据此续挂，**不得**当成
/// 数据到达（那会让空闲期每 25s 重拉一次快照）。
#[tauri::command]
pub async fn wait_live_sessions(
    since: u64,
    timeout_ms: Option<u64>,
    state: State<'_, AppStateWrapper>,
) -> Result<LiveSessionsWait, AppError> {
    let timeout = clamp_wait_timeout(timeout_ms);
    let version = state.live_sessions.wait_for_change(since, timeout).await;
    Ok(LiveSessionsWait {
        version,
        changed: version != since,
    })
}

/// 终端上报「用户提交过输入」—— 行文本随活动一起到达，**能否命名由注册表按会话类型裁决**。
///
/// # 源隔离仍然成立（第 35 轮），但多了一个**纯 shell** 例外（第 37 轮）
///
/// OSC 标题（`onTitleChange`）依旧完全不进注册表 —— 它与状态栏、cwd、spinner、
/// TUI 控件文本共用通道。行文本的分流在 [`Registry::report_terminal_input`]：
///
/// | 会话 | 这行能不能当标题 | 理由 |
/// | --- | --- | --- |
/// | 纯 shell（`agent_id = None`） | **能** | 它没有 hook / conversation 缓存，这是唯一素材 |
/// | agent 终端（`agent_id = Some`） | **不能** | 里面混着 `/model` 过滤词这类 TUI 面板输入 |
///
/// 命令体只有派发（红线 6）：裁决不在命令层 —— 它要读 `agent_id`，而那是注册表里的事实。
#[allow(clippy::unnecessary_wraps)] // 返回形状是 IPC 契约，不是当下的错误路径
#[tauri::command]
pub fn report_live_session_activity(
    session_id: String,
    line: String,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<bool, AppError> {
    let changed = state
        .live_sessions
        .report_terminal_input(&session_id, &line);
    notify(&state.live_sessions, &app_handle, changed);
    Ok(changed)
}

/// 侧栏行内改名：**来源恒为 `User`**，IPC 不接受前端声明的 `source`。
///
/// 这是唯一从前端写标题的入口。`Native` / `Prompt` 由各生产者直接写注册表（hook topic /
/// conversation 缓存 / 终端活动 / chat 的 prompt），不经 IPC —— 让前端可控来源等于给
/// 任意字节流开一条伪装成 provider title 的路。
#[allow(clippy::unnecessary_wraps)] // 同上：返回形状是契约
#[tauri::command]
pub fn rename_live_session(
    session_id: String,
    title: String,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<bool, AppError> {
    let changed = state
        .live_sessions
        .set_title(&session_id, TitleSource::User, &title);
    notify(&state.live_sessions, &app_handle, changed);
    Ok(changed)
}

/// 真变化才发一次版本号（载荷只有版本号，与其它生产者同口径）。
fn notify(registry: &Registry, app_handle: &tauri::AppHandle, changed: bool) {
    if changed {
        emit_changed(app_handle, registry.version());
    }
}

/// 前端写回的一条「surface 事实」：这条会话被某个 tab 承载，且是否**只由 dock** 承载。
///
/// 字段名在 wire 上是 camelCase（`sessionId` / `dockedOnly`）—— 前端 TS 镜像逐字对应。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSurfaceEntry {
    /// 会话 id（前端 tab 的 `data.sessionId` / `data.ptySessionId`）。
    pub session_id: String,
    /// 是否**只由右侧 dock** 承载（`true` = 左侧项目会话列表不该列出它）。
    pub docked_only: bool,
}

/// 前端写回「哪些会话被 tab 承载」—— 左侧列表判据的唯一输入。
///
/// # 为什么是前端写
///
/// 「这个 tab 在中心还是 dock」只有知道 tab 归属的一侧（前端编辑器布局）100% 知道；
/// 后端看不到布局，也**不该**养一份它的副本（红线 17：那是布局的影子副本）。所以数据流是
/// 单向写回：前端算事实 → 本命令入库 → 重启后左侧按库里的值判据。
///
/// # 载荷契约
///
/// 只包含**当前被 tab 承载**的会话。没有 tab 的会话保持上次的值：
/// 关闭中心 tab 仍留下可点回的恢复行，关闭 dock tab 仍保持隐藏，
/// 而启动期（一个 tab 都没有）的**空载荷不会把库里的标记擦掉**。
///
/// 命令体只有调度（红线 6）：比较 / 置位 / 写穿 / 版本号全在 [`Registry::apply_surface_entries`]；
/// 通知走既有的 `SESSIONS_EVENT` 版本号通道（不新增事件名，红线 5）。
#[allow(clippy::unnecessary_wraps)] // 返回形状是 IPC 契约，不是当下的错误路径
#[tauri::command]
pub fn sync_live_session_surfaces(
    entries: Vec<SessionSurfaceEntry>,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<bool, AppError> {
    let payload: Vec<(String, bool)> = entries
        .into_iter()
        .map(|entry| (entry.session_id, entry.docked_only))
        .collect();
    let changed = state.live_sessions.apply_surface_entries(&payload);
    Ok(notify_if_changed(
        Some(&app_handle),
        state.live_sessions.version(),
        changed,
    ))
}

/// 恢复成功后，让新会话**继承**旧会话的身份并让旧条目退场。
///
/// 关 tab 只把条目标成 `Stopped`（见 `lifecycle::close_and_notify`），于是侧栏仍留着
/// 「点回来」的入口。用户点回来后，新 PTY 是那条会话的**延续**：
///
/// - 不继承 ⇒ 新会话要等用户敲第一条输入才会被列出，表现是「点了恢复，那一行反而消失了」；
/// - 不退场 ⇒ 侧栏同时挂着「已停止」与「新会话」两行。
///
/// 语义全在 [`Registry::adopt`]：只接受**终止态**的 `from`，且只搬 `into` 缺的字段。
#[tauri::command]
pub fn adopt_live_session(
    from_session_id: String,
    into_session_id: String,
    state: State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> bool {
    let adopted = state
        .live_sessions
        .adopt(&from_session_id, &into_session_id);
    if adopted {
        emit_changed(&app_handle, state.live_sessions.version());
    }
    adopted
}

/// 这条会话的**原生恢复命令**（`["--resume", "<native id>"]` 这类）；`None` = 不支持。
///
/// 点击侧栏会话行、需要重建 tab 时调用：拿到的 args 由前端拼进 `taskCommand`，于是新建的
/// 终端是**续写**而不是重开（与 Histor 面板的恢复路径同形）。
///
/// 判据全在后端，前端不维护能力表：
/// - `native_session_id` 只来自 CLI hook（neeko 自己的 `session_id` 对 CLI 无意义，
///   拼不出 `--resume`）；
/// - 「这个 agent 支不支持原生恢复」由 adapter 回答；
/// - 无 hook 的会话（或需要 file path 的 adapter）返回 `None` —— 前端退回「新建一个同
///   agent 的终端」，不猜。
#[tauri::command]
pub fn live_session_resume_command(
    session_id: String,
    state: State<'_, AppStateWrapper>,
) -> Option<Vec<String>> {
    resume_command_for(
        &state.live_sessions,
        &state.conversation_manager,
        &session_id,
    )
}

/// [`live_session_resume_command`] 的**判据本体**（无 `State`，可直测）。
///
/// 抽出来不是为了「可测性」这一个理由：命令体带 `tauri::State`，而本仓没有 `tauri::test`
/// （全仓无先例，造不出 `State`）—— 判据留在命令体内就等于**没有测试**。
///
/// 两道门都是必须的：`agent_id` 回答「哪个 CLI」（身份可以是运行期学会的，
/// `Registry::promote_agent_identity`），`native_session_id` 回答「哪一条会话」
/// （只来自 CLI hook）。缺任一个都拼不出 `--resume`，前端退回「新建一个同 agent 的终端」。
fn resume_command_for(
    registry: &Registry,
    conversations: &crate::conversation::ConversationManager,
    session_id: &str,
) -> Option<Vec<String>> {
    let entry = registry.entry(session_id)?;
    let agent_id = entry.agent_id?;
    let native_session_id = entry.native_session_id?;
    conversations.resume_command_for_native(&agent_id, &native_session_id, &entry.cwd)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::chat::session_store::{SessionStore, SqliteSessionStore};
    use crate::common::git::WorkspaceSession;
    use crate::conversation::ConversationManager;
    use crate::live_sessions::entry::SessionEntry;
    use crate::live_sessions::{NativeIdOutcome, ReportAuthority, SessionKind};

    /// 一条刚登记的纯 shell 终端（`agent_id = None`）。
    fn plain_shell_registry() -> Registry {
        let store: std::sync::Arc<dyn SessionStore> =
            std::sync::Arc::new(SqliteSessionStore::open_in_memory().expect("memory store"));
        let registry = Registry::new(store);
        registry.register(SessionEntry::new(
            "t1",
            SessionKind::Terminal,
            None,
            WorkspaceSession::of("p1", Some("/proj-wt".into())),
            "/proj-wt",
        ));
        registry
    }

    /// 手工启动 agent 后被升级的行：**有 native id 就能 `--resume`**（PRD 验收 3）。
    ///
    /// 差分另一半见 [`a_plain_shell_row_has_no_resume_command`]：同样的 native id，
    /// 身份没升级就拿不到命令 —— 判据是 `agent_id`，不是「有没有 native id」。
    #[test]
    fn a_promoted_row_resumes_the_agent_conversation() {
        let registry = plain_shell_registry();
        // 生产路径：用户在纯 shell 里敲 `claude` ⇒ 端口把身份升成 `claude-code`。
        assert!(registry.promote_agent_identity("t1", "claude-code"));
        // hook 上报原生会话 id（`--resume` 的唯一入参）。
        assert_eq!(
            registry.record_native_session_id("t1", "native-42", ReportAuthority::Authoritative),
            NativeIdOutcome::Recorded
        );

        let conversations = ConversationManager::new(crate::conversation::adapters::all_adapters());
        assert_eq!(
            resume_command_for(&registry, &conversations, "t1"),
            Some(vec!["--resume".to_string(), "native-42".to_string()]),
            "升级后的行必须能续写，而不是新建一个裸终端"
        );
    }

    /// 同一个 native id，身份仍是纯 shell ⇒ 没有可续写的 agent 会话（不猜命令）。
    #[test]
    fn a_plain_shell_row_has_no_resume_command() {
        let registry = plain_shell_registry();
        assert_eq!(
            registry.record_native_session_id("t1", "native-42", ReportAuthority::Authoritative),
            NativeIdOutcome::Recorded
        );

        let conversations = ConversationManager::new(crate::conversation::adapters::all_adapters());
        assert_eq!(resume_command_for(&registry, &conversations, "t1"), None);
        assert_eq!(
            resume_command_for(&registry, &conversations, "ghost"),
            None,
            "未知会话同样不猜"
        );
    }

    #[test]
    fn timeout_defaults_to_25_seconds() {
        assert_eq!(clamp_wait_timeout(None), Duration::from_millis(25_000));
        assert_eq!(clamp_wait_timeout(Some(0)), Duration::from_millis(25_000));
    }

    #[test]
    fn timeout_is_clamped_into_the_allowed_range() {
        assert_eq!(clamp_wait_timeout(Some(500)), WAIT_TIMEOUT_MIN);
        assert_eq!(clamp_wait_timeout(Some(5_000)), Duration::from_secs(5));
        assert_eq!(clamp_wait_timeout(Some(60_000)), WAIT_TIMEOUT_MAX);
        assert_eq!(clamp_wait_timeout(Some(u64::MAX)), WAIT_TIMEOUT_MAX);
    }

    /// IPC 契约：改名命令**没有** `source` 参数。
    ///
    /// 前端可控的来源曾让任意终端字节流伪装成 `Native` 覆盖用户改名（第 35 轮事故）；
    /// 现在来源由命令体固定为 `User`，这条断言是它的编译期钉子。
    #[test]
    fn rename_command_takes_no_source() {
        let _: for<'a> fn(
            String,
            String,
            tauri::State<'a, AppStateWrapper>,
            tauri::AppHandle,
        ) -> Result<bool, AppError> = rename_live_session;
    }

    /// IPC 契约：终端活动命令收 `(sessionId, line)`，**不接受**来源或标题类型。
    ///
    /// 「这行能不能当标题」的裁决在 `Registry::report_terminal_input`（读 `agent_id`），
    /// 命令层只转发 —— 参数里一旦出现 `source` / `titleSource`，就说明裁决又跑回了命令层。
    #[test]
    fn activity_command_takes_only_the_line() {
        let _: for<'a> fn(
            String,
            String,
            tauri::State<'a, AppStateWrapper>,
            tauri::AppHandle,
        ) -> Result<bool, AppError> = report_live_session_activity;
    }

    /// IPC 契约：surface 写回收的是「有 tab 承载的会话 + 一个布尔」。
    ///
    /// 参数里一旦出现布局、slot、tab id 之类的东西，就说明「哪条会话只在 dock」的判据
    /// 又回到后端了（后端看不到布局，只能靠前端报事实）。
    #[test]
    fn surface_command_takes_only_the_flag() {
        let _: for<'a> fn(
            Vec<SessionSurfaceEntry>,
            tauri::State<'a, AppStateWrapper>,
            tauri::AppHandle,
        ) -> Result<bool, AppError> = sync_live_session_surfaces;

        // wire 上的字段名是 camelCase（前端 TS 镜像逐字对应）；写错只会在前端读到
        // `undefined`，静默回落成「不隐藏」。
        let json = serde_json::json!({ "sessionId": "s1", "dockedOnly": true });
        let entry: SessionSurfaceEntry = serde_json::from_value(json).expect("deserialize entry");
        assert_eq!(entry.session_id, "s1");
        assert!(entry.docked_only);
    }
}
