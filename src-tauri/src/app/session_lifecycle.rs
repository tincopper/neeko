//! 会话生命周期**编排**：删除一条 live session 的唯一入口。
//!
//! # 为什么这一段属于组合根
//!
//! 「怎么结束一条会话」在每个领域里都**只有一份实现**，而它分属两个生产者：
//!
//! - 终端：`TerminalRouter::close_session`（PTY / SSH 后端各自收尾）；
//! - chat：队列里的 `SessionRequest::Cancel` + `AgentChatManager::unregister`。
//!
//! 要跨两者编排，只有组合根同时认得它们。放进 `live_sessions` 会让注册表反过来依赖
//! 进程生命周期，而它的分层承诺正是「只观察信号，不拥有进程」；放进任一生产者则要
//! 让 chat 认识终端（或反过来），那是跨域私有实现依赖。
//!
//! # 归属探测而不是 `kind` 分支
//!
//! 两个探测都是「这个 id 归你管吗」的**存在性判断**，不复制任何一条终止规则：
//! 命中哪一个就走哪个生产者现成的入口。于是「怎么停」永远只有一份，
//! 而「先问谁」这件事只在这里。
//!
//! # 与「关 tab」的差别
//!
//! 关 tab 走 `lifecycle::close_and_notify`：标 `Stopped` 但**保留**条目（「点回来」的入口）。
//! 删除是用户明确要扔掉这一行 —— 结束进程之后再 `unregister_and_notify` 摘掉条目。
//!
//! # 视图侧的前置条件
//!
//! 本命令**只动后端**。前端必须先关掉承载该会话的 tab（`closeEditorTab`）：
//! tab 是「这条会话的视图」，会话没了还留一个死终端面板就只是噪声；反过来（先删条目）
//! 会让 tab 的关闭路径再去关一个已不存在的进程。顺序由前端负责，见
//! `features/live-sessions/hooks/useSessionRowActions.ts` 与
//! `.trellis/spec/backend/agent-chat-transports.md`「删除」一节。
//!
//! # 单元级拆除
//!
//! [`delete_unit_sessions`] 是「一个执行地址（`WorkspaceSession`）下的全部会话」的入口：
//! 按 `workspace.key()` 取条目（**不看**前端可见性），先过归属门，再逐条复用
//! [`delete_session`]。它服务于「删除 linked worktree 前先拆会话」：顺序（关 tab 空间 →
//! 拆条目 → `git worktree remove`）由前端的唯一实现 `deleteUnitSessions` 保证；
//! `git/commands/worktree.rs` 的 `remove_worktree` 一行不改（那道「写命令必须 status 收口」
//! 判据依赖它留在原处）。

use crate::agent::chat::events::SessionRequest;
use crate::agent::chat::manager::AgentChatManager;
use crate::app_state::AppStateWrapper;
use crate::common::error::AppError;
use crate::common::git::WorkspaceSession;
use crate::live_sessions::lifecycle::unregister_and_notify;
use crate::live_sessions::{Registry, SessionAttribution};
use crate::terminal::TerminalRouter;

/// 删除一条会话：**结束进程（若还活着）→ 摘掉注册表条目**。
///
/// 返回「是否真的删掉了一条」（幂等：未知 / 已删除的 id 返回 `false`，不 bump 版本）。
/// 归属为团队成员的会话**拒绝删除**（见 [`delete_session`]）。
///
/// 命令层只做拆参数与透传错误（红线 6）：编排与容错都在 [`delete_session`]。
#[tauri::command]
pub async fn delete_live_session(
    session_id: String,
    state: tauri::State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<bool, AppError> {
    delete_session(
        &state.live_sessions,
        &state.terminal_router,
        &state.agent_chat_manager,
        Some(&app_handle),
        &session_id,
    )
    .await
}

/// 编排本体（依赖注入，可脱离 `AppStateWrapper` 直测）。
///
/// 顺序：先停进程，再摘条目。反过来的话，注册表已摘而进程还在跑，
/// 之后再没有任何入口能定位到它（泄漏一个看不见的进程）。
///
/// # 归属门：团队成员会话不出侧栏删
///
/// 成员的生命周期只能由团队域结束（`team_close` / 归档 / 花名册）—— 侧栏不是第二条路径。
/// 这里的拒绝必须在**停进程之前**：一旦 `close_session` 先跑，团队侧只剩「成员行
/// `session.live = false`」一个表现，与「CLI 自己崩了」无法区分。
///
/// 拒绝时**不结束进程、不摘条目**，返回可读的 `Conflict`（toast 是用户对「为什么
/// 这条删不掉」的唯一解释）。归属于 `User` 的会话行为完全不变。
pub(crate) async fn delete_session(
    registry: &Registry,
    terminal_router: &TerminalRouter,
    chat: &AgentChatManager,
    app: Option<&tauri::AppHandle>,
    session_id: &str,
) -> Result<bool, AppError> {
    let belongs_to_a_team_member = registry.entry(session_id).is_some_and(|entry| {
        matches!(
            entry.attribution,
            crate::live_sessions::SessionAttribution::TeamMember { .. }
        )
    });
    if belongs_to_a_team_member {
        return Err(AppError::Conflict(team_member_refusal().to_string()));
    }
    stop_owning_process(terminal_router, chat, app, session_id).await;
    Ok(unregister_and_notify(registry, app, session_id))
}

/// 拒绝删除团队成员会话时的文案。
///
/// 会被 `AppError::Conflict` 渲染成 `Conflict: {这句}`，且是用户看到的唯一解释 ——
/// 必须能独立读懂，并指向真正可行的入口。
const fn team_member_refusal() -> &'static str {
    "This session belongs to a team member. Close it from the Team panel instead."
}

/// 拆除一个单元的全部 live sessions：**结束进程（若还活着）→ 摘掉注册表条目**。
///
/// 返回真正删掉的条数（幂等：空单元返回 `Ok(0)`，不 bump 版本、不 emit）。
///
/// 参数取**地址对象**（`WorkspaceSession`）而不是 `(project_id, worktree_path)` 两散参：
/// 单元归属判据就是地址本身 —— 两个分量可以独立缺失 / 错配，而 key 只有一个表示
/// （同 `.trellis/spec/backend/agent-chat-transports.md` §0.1）。
///
/// 命令层只做拆参数与透传（红线 6）。
#[tauri::command]
pub async fn delete_unit_sessions(
    workspace: WorkspaceSession,
    state: tauri::State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<u32, AppError> {
    delete_unit_sessions_in(
        &state.live_sessions,
        &state.terminal_router,
        &state.agent_chat_manager,
        Some(&app_handle),
        &workspace,
    )
    .await
}

/// 单元拆除的编排本体（依赖注入，可脱离 `AppStateWrapper` 直测）。
///
/// 四步，**顺序不可换**：
///
/// 1. 从快照里按 `entry.workspace.key() == workspace.key()` 取**该单元的全部**条目 ——
///    不是前端侧栏的 `isListedSession` 口径：未命名 / 无输入 / 已停止的条目同样要清，
///    否则它们会在持久化库里，或下一次快照里复活。
/// 2. **归属门在任何删除动作之前**：单元里任一条是团队成员会话 ⇒ 整体 `Conflict`，
///    一条都不动（部分删除比不删更糟 —— 团队侧只剩「member offline」，与 CLI 自己崩了
///    无法区分）。成员的生命周期只由团队域结束，侧栏不是第二条入口。
/// 3. 逐条复用 [`delete_session`]（**不写第二份终止逻辑**）：归属探测 → 生产者自己的
///    终止入口 → `unregister_and_notify`（摘条目 + 删持久化行）。
/// 4. 累计**真正删掉**的条数返回；单条返回 `Err` 时中止并上抛（吞错误是禁区）。
///
/// 前端的前置条件是「先关掉该单元的 tab 空间」（`closeAllEditorTabs`）：反过来（先删条目）
/// 会让 tab 的关闭路径再去关一个已不存在的进程。顺序由调用方负责，唯一实现见
/// `features/live-sessions/utils/sessionRowActions.ts` 的 `deleteUnitSessions`。
pub(crate) async fn delete_unit_sessions_in(
    registry: &Registry,
    terminal_router: &TerminalRouter,
    chat: &AgentChatManager,
    app: Option<&tauri::AppHandle>,
    workspace: &WorkspaceSession,
) -> Result<u32, AppError> {
    let key = workspace.key();
    let entries: Vec<_> = registry
        .snapshot()
        .into_iter()
        .filter(|entry| entry.workspace.key() == key)
        .collect();

    if entries
        .iter()
        .any(|entry| matches!(entry.attribution, SessionAttribution::TeamMember { .. }))
    {
        return Err(AppError::Conflict(unit_team_member_refusal().to_string()));
    }

    let mut removed = 0u32;
    for entry in &entries {
        if delete_session(registry, terminal_router, chat, app, &entry.session_id).await? {
            removed += 1;
        }
    }
    Ok(removed)
}

/// 拒绝拆除「还有团队成员会话」的单元时的文案。
///
/// 与 [`team_member_refusal`] 并列但**措辞不同**：那条说的是「这一条会话删不掉」，
/// 这条说的是「这棵树里还有成员会话 —— 先去团队面板把该团队关掉」。
const fn unit_team_member_refusal() -> &'static str {
    "This workspace still hosts team-member sessions. Close the team from the Team panel first."
}

/// 让拥有这个 id 的生产者停掉它。**两个探测都不命中 ⇒ 什么都不做**。
///
/// 探测顺序固定（终端在前）：一个 id 不可能同时是 PTY 会话与 chat 会话，
/// 两条分支是互斥的归属判断，不是优先级策略。
///
/// 「怎么停」由生产者自己的入口定义（[`TerminalRouter::close_session`] 幂等地返回
/// 是否由它处理；chat 走 `Cancel` + `unregister`），本函数不复制任何一条规则。
async fn stop_owning_process(
    terminal_router: &TerminalRouter,
    chat: &AgentChatManager,
    app: Option<&tauri::AppHandle>,
    session_id: &str,
) {
    if terminal_router.close_session(session_id, app) {
        return;
    }
    if chat.get(session_id).is_none() {
        return;
    }
    // 失败可忽略：会话可能在这一刻刚好结束（管理器已摘条目）。
    // 与 `agent_stream_cancel` 同一条容错口径 —— 两者都是「停止 chat 会话」的同一语义。
    let _ = chat.send(session_id, SessionRequest::Cancel).await;
    chat.unregister(session_id);
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::sync::mpsc;

    use super::*;
    use crate::agent::chat::manager::SessionHandle;
    use crate::agent::chat::session_store::SqliteSessionStore;
    use crate::common::git::WorkspaceSession;
    use crate::live_sessions::{SessionEntry, SessionKind, SessionState};

    /// 只组装这条编排用得到的三件东西（不构造整个 `AppStateWrapper`：它需要
    /// 数据库 / 运行时 / 通知中心，而本编排的正确性与它们无关）。
    struct Fixture {
        registry: Registry,
        router: TerminalRouter,
        chat: AgentChatManager,
        /// 持久化后端：`delete_unit_sessions_leaves_the_persistent_rows_empty` 要用它
        /// 造一个「重启视角」的注册表（同一份库）。
        store: Arc<SqliteSessionStore>,
    }

    fn fixture() -> Fixture {
        let store = Arc::new(SqliteSessionStore::open_in_memory().expect("in-memory store"));
        let registry = Registry::new(store.clone());
        // router 接同一个注册表：它关会话时也会走 `close_and_notify`。
        let router = TerminalRouter::with_live_sessions(Arc::new(Registry::new(store.clone())));
        Fixture {
            registry,
            router,
            chat: AgentChatManager::with_store(store.clone()),
            store,
        }
    }

    /// linked worktree 单元 —— 与主仓是**两个**执行上下文（地址是身份，不是字符串前缀）。
    fn worktree_unit() -> WorkspaceSession {
        WorkspaceSession::of("p1", Some("/proj-wt".into()))
    }

    /// 在某单元登记一条终端会话（`has_user_input = true` ⇒ 同时写穿持久化行）。
    fn registered_in(registry: &Registry, session_id: &str, workspace: WorkspaceSession) {
        registry.register(
            SessionEntry::new(
                session_id,
                SessionKind::Terminal,
                None,
                workspace,
                "/proj-wt",
            )
            .with_state(SessionState::Running)
            .with_user_input(true),
        );
    }

    /// 该单元的全部条目 id（排序后，便于与期望集合逐字比较）。
    fn ids(registry: &Registry) -> Vec<String> {
        let mut ids: Vec<String> = registry
            .snapshot()
            .into_iter()
            .map(|entry| entry.session_id)
            .collect();
        ids.sort();
        ids
    }

    fn registered(registry: &Registry, session_id: &str, kind: SessionKind) {
        registry.register(
            SessionEntry::new(
                session_id,
                kind,
                None,
                WorkspaceSession::of("p1", None),
                "/proj",
            )
            .with_state(SessionState::Running),
        );
    }

    /// 团队成员起的 PTY（生产路径：`app/team_executor` 在起进程那一刻写入归属）。
    fn registered_for_a_member(registry: &Registry, session_id: &str) {
        registry.register(
            SessionEntry::new(
                session_id,
                SessionKind::Terminal,
                Some("pi".into()),
                WorkspaceSession::of("p1", None),
                "/proj",
            )
            .with_state(SessionState::Running)
            .with_user_input(true)
            .with_attribution(crate::live_sessions::SessionAttribution::TeamMember {
                team_id: "tm_1".into(),
                member_id: "w1@tm_1".into(),
            }),
        );
    }

    fn chat_session(chat: &AgentChatManager, session_id: &str) {
        chat.register(
            session_id.into(),
            SessionHandle {
                agent_id: "opencode".into(),
                workspace: WorkspaceSession::of("p1", None),
                request_tx: mpsc::channel(8).0,
            },
            None,
        );
    }

    /// 两个生产者都不认领 ⇒ 只摘条目，幂等（第二次返回 `false`，不 bump）。
    #[tokio::test]
    async fn unknown_id_only_unregisters() {
        let f = fixture();
        registered(&f.registry, "s1", SessionKind::Terminal);
        let before = f.registry.version();

        assert!(
            delete_session(&f.registry, &f.router, &f.chat, None, "s1")
                .await
                .expect("unknown id 不是错误，是幂等 no-op"),
            "未登记的生产者仍要走摘条目这条路径"
        );
        assert!(f.registry.entry("s1").is_none(), "条目必须摘掉");
        assert!(f.registry.version() > before, "摘条目是一次可见变更");

        let after = f.registry.version();
        assert!(
            !delete_session(&f.registry, &f.router, &f.chat, None, "s1")
                .await
                .expect("重复删除也不是错误"),
            "重复删除是 no-op"
        );
        assert_eq!(f.registry.version(), after, "no-op 不得 bump 版本");
    }

    /// chat 会话：Cancel + unregister，管理器不再持有它（不留下无主的请求通道）。
    #[tokio::test]
    async fn chat_session_is_cancelled_and_unregistered() {
        let f = fixture();
        registered(&f.registry, "c1", SessionKind::Chat);
        chat_session(&f.chat, "c1");

        assert!(delete_session(&f.registry, &f.router, &f.chat, None, "c1")
            .await
            .expect("chat 会话可删"));
        assert!(f.chat.get("c1").is_none(), "chat 管理器条目必须摘掉");
        assert!(f.registry.entry("c1").is_none());
    }

    /// 终端会话：走 router 的关闭入口（它同时把条目标 `Stopped`），随后删除把它摘掉。
    #[tokio::test]
    async fn terminal_session_is_closed_then_removed() {
        let f = fixture();
        registered(&f.registry, "t1", SessionKind::Terminal);
        // 只登记归属，不起真实进程：路由判定与终止派发都是纯表操作。
        f.router.register_owner_for_test("t1");

        assert!(delete_session(&f.registry, &f.router, &f.chat, None, "t1")
            .await
            .expect("terminal 会话可删"));
        assert!(!f.router.owns_terminal_session("t1"), "关闭后归属必须释放");
        assert!(f.registry.entry("t1").is_none());
    }

    /// 拆除**该单元**的全部会话，兄弟单元（主仓）一条不动。
    ///
    /// 口径是注册表的 `workspace.key()`（不是前端的 `isListedSession`）：未命名 / 无输入 /
    /// 已停止的条目同样要清，否则它们会在库里或后续快照里复活。
    #[tokio::test]
    async fn delete_unit_sessions_clears_only_that_unit() {
        let f = fixture();
        registered(&f.registry, "main-1", SessionKind::Terminal);
        registered_in(&f.registry, "wt-1", worktree_unit());
        registered_in(&f.registry, "wt-2", worktree_unit());

        let removed =
            delete_unit_sessions_in(&f.registry, &f.router, &f.chat, None, &worktree_unit())
                .await
                .expect("拆除一个单元不是错误");

        assert_eq!(removed, 2, "两条都属于该单元");
        assert_eq!(
            ids(&f.registry),
            vec!["main-1".to_string()],
            "兄弟单元的会话必须完好"
        );
    }

    /// 单元里只要有一条**团队成员**会话 ⇒ 整体拒绝：一条都不动。
    ///
    /// 部分删除比不删更糟 —— 团队侧只剩「member offline」，与 CLI 自己崩了无法区分。
    #[tokio::test]
    async fn delete_unit_sessions_refuses_when_a_team_member_lives_there() {
        let f = fixture();
        registered_in(&f.registry, "wt-user", worktree_unit());
        f.registry.register(
            SessionEntry::new(
                "wt-member",
                SessionKind::Terminal,
                Some("pi".into()),
                worktree_unit(),
                "/proj-wt",
            )
            .with_state(SessionState::Running)
            .with_user_input(true)
            .with_attribution(crate::live_sessions::SessionAttribution::TeamMember {
                team_id: "tm_1".into(),
                member_id: "w1@tm_1".into(),
            }),
        );
        let before = f.registry.version();

        let err = delete_unit_sessions_in(&f.registry, &f.router, &f.chat, None, &worktree_unit())
            .await
            .expect_err("单元里还有成员会话时必须整体拒绝");
        assert!(
            matches!(err, AppError::Conflict(_)),
            "拒绝必须是 Conflict（可读的业务冲突），实际：{err:?}"
        );
        assert!(
            err.to_string().contains("Team panel"),
            "文案要指向真正可行的入口：{err}"
        );

        assert_eq!(
            ids(&f.registry),
            vec!["wt-member".to_string(), "wt-user".to_string()],
            "一条都不能动（含用户自己的那条）"
        );
        assert_eq!(f.registry.version(), before, "拒绝不是一次可见变更");
    }

    /// 持久化行同样被摘掉：重启（同一份库的新注册表）不再恢复孤儿行。
    #[tokio::test]
    async fn delete_unit_sessions_leaves_the_persistent_rows_empty() {
        let f = fixture();
        registered_in(&f.registry, "main-1", WorkspaceSession::of("p1", None));
        registered_in(&f.registry, "wt-1", worktree_unit());
        registered_in(&f.registry, "wt-2", worktree_unit());

        // 前置：三条都真的写穿了持久化行 —— 否则删除后的「只剩 1」会空跑变绿。
        assert_eq!(
            Registry::new(f.store.clone()).restore_from_store(),
            3,
            "登记应写穿三条持久化行"
        );

        delete_unit_sessions_in(&f.registry, &f.router, &f.chat, None, &worktree_unit())
            .await
            .expect("拆除一个单元不是错误");

        // 重启视角：同一份库 → 新注册表。只剩主仓那条。
        let restored = Registry::new(f.store.clone()).restore_from_store();
        assert_eq!(restored, 1, "被拆除单元的持久化行不得在重启后复活");
    }

    /// 空单元是幂等 no-op：返回 0、不 bump 版本。
    #[tokio::test]
    async fn delete_unit_sessions_on_an_empty_unit_is_zero() {
        let f = fixture();
        registered(&f.registry, "main-1", SessionKind::Terminal);
        let before = f.registry.version();

        let removed =
            delete_unit_sessions_in(&f.registry, &f.router, &f.chat, None, &worktree_unit())
                .await
                .expect("空单元不是错误");

        assert_eq!(removed, 0);
        assert_eq!(f.registry.version(), before, "no-op 不得 bump 版本");
        assert!(f.registry.entry("main-1").is_some(), "兄弟单元不受影响");
    }

    /// 团队成员会话：侧栏删除**必须判负**，且一步都不能动 ——
    /// 进程不停（router 仍拥有它）、条目不摘（侧栏行不消失）。
    ///
    /// 成员的生命周期只能由团队域结束（`team_close` / 归档 / 花名册）。
    #[tokio::test]
    async fn a_team_members_session_is_refused_and_left_untouched() {
        let f = fixture();
        registered_for_a_member(&f.registry, "m1");
        f.router.register_owner_for_test("m1");
        let before = f.registry.version();

        let err = delete_session(&f.registry, &f.router, &f.chat, None, "m1")
            .await
            .expect_err("团队成员会话不得从侧栏删除");
        assert!(
            matches!(err, AppError::Conflict(_)),
            "拒绝必须是 Conflict（可读的业务冲突），实际：{err:?}"
        );
        assert!(
            err.to_string().contains("Team panel"),
            "文案要指向真正可行的入口：{err}"
        );

        assert!(
            f.router.owns_terminal_session("m1"),
            "进程不得被停（否则团队侧只剩 session.live=false，与 CLI 自己崩了无法区分）"
        );
        assert!(f.registry.entry("m1").is_some(), "侧栏行不得消失");
        assert_eq!(f.registry.version(), before, "拒绝不是一次可见变更");
    }
}
