//! `Registry` 不变量测试：重复 id 只 warn、迟到信号丢弃、状态未变不 bump、
//! 写穿保留 cursor 的既有字段、快照分组/排序、长轮询语义。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::*;
use crate::agent::chat::session_store::{
    PersistedSessionKind, PersistedTitleSource, SessionStatus,
};
use crate::common::git::WorkspaceSession;
use crate::live_sessions::entry::{SessionKind, SessionState};
use crate::AppError;

/// 记录型 store：断言写穿了什么、删掉了谁（真正的 SQLite 由 `session_store` 自测）。
#[derive(Default)]
struct RecordingStore {
    cursors: Mutex<HashMap<String, ResumeCursor>>,
    /// 每次 `save_cursor` 落下的状态（写穿节流的判据：哪些变化**真的**会落盘）。
    saves: Mutex<Vec<SessionStatus>>,
    /// 被 `delete_cursor` 删掉的会话 id（注册注销 / adopt 迁移 / 退出抑制的判据）。
    deleted: Mutex<Vec<String>>,
}

impl RecordingStore {
    fn cursor(&self, session_id: &str) -> Option<ResumeCursor> {
        self.cursors
            .lock()
            .expect("infallible: cursors")
            .get(session_id)
            .cloned()
    }

    fn seed(&self, cursor: ResumeCursor) {
        self.cursors
            .lock()
            .expect("infallible: cursors")
            .insert(cursor.session_id.clone(), cursor);
    }

    fn deleted_ids(&self) -> Vec<String> {
        self.deleted.lock().expect("infallible: deleted").clone()
    }

    /// 库里**所有**行（不按 status 过滤）：断言「根本没建行」时的判据。
    /// 只看 `list_restorable` 会漏掉「落了 Closed 行」的实现（那同样是 bug）。
    fn stored_ids(&self) -> Vec<String> {
        self.cursors
            .lock()
            .expect("infallible: cursors")
            .keys()
            .cloned()
            .collect()
    }
}

impl SessionStore for RecordingStore {
    fn save_cursor(&self, cursor: &ResumeCursor) -> Result<(), AppError> {
        self.saves
            .lock()
            .expect("infallible: saves")
            .push(cursor.status.clone());
        self.cursors
            .lock()
            .expect("infallible: cursors")
            .insert(cursor.session_id.clone(), cursor.clone());
        Ok(())
    }

    fn load_cursor(&self, session_id: &str) -> Option<ResumeCursor> {
        self.cursor(session_id)
    }

    /// 判据与 SQL 侧同源：[`ResumeCursor::is_restorable`]。测试替身不重写规则 ——
    /// 重写一份就会让「替身通过、真实库不通过」的差异只在生产上出现。
    fn list_restorable(&self) -> Vec<ResumeCursor> {
        self.cursors
            .lock()
            .expect("infallible: cursors")
            .values()
            .filter(|c| c.is_restorable())
            .cloned()
            .collect()
    }

    fn close_session(&self, session_id: &str) -> Result<(), AppError> {
        if let Some(cursor) = self
            .cursors
            .lock()
            .expect("infallible: cursors")
            .get_mut(session_id)
        {
            cursor.status = SessionStatus::Closed;
        }
        Ok(())
    }

    fn delete_cursor(&self, session_id: &str) -> Result<(), AppError> {
        self.deleted
            .lock()
            .expect("infallible: deleted")
            .push(session_id.to_string());
        self.cursors
            .lock()
            .expect("infallible: cursors")
            .remove(session_id);
        Ok(())
    }
}

fn registry() -> (Registry, Arc<RecordingStore>) {
    let store = Arc::new(RecordingStore::default());
    (Registry::new(store.clone()), store)
}

/// 夹具：生产路径经 `set_title` 写入标题；这里直接给字段，省掉每条用例一次额外写入。
/// 值必须满足 `title::admit` 的不变量（`Placeholder` ⇒ 空标题），否则夹具会造出
/// 轮次坐标：只有 `TurnStarted` 且来源够强才推进（S2 接线，design §10 决定 3）。
///
/// 这条判据是"单向门可以删除"的前提 —— 如果轮次推不动，S3 删门之后 hook 的结论会
/// 永久压制推断（正是旧 bug）。反过来若输出也能翻轮，纯 PTY 会一直冲掉真事实。
#[test]
fn the_turn_advances_only_on_a_strong_turn_started() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));

    // 纯 shell（无 agent）→ `apply_activity` 是 Activity 来源：不翻轮。
    registry.apply_activity("s1");
    assert_eq!(registry.entry("s1").unwrap().turn, 0, "输出推断不翻轮");

    // chat / hook 入口的 `TurnStarted`（声明 Cli）→ 翻轮。
    registry.apply("s1", Signal::TurnStarted);
    assert_eq!(registry.entry("s1").unwrap().turn, 1);

    // `TurnFinished` 不翻轮：它属于当前轮。
    registry.apply("s1", Signal::TurnFinished);
    assert_eq!(registry.entry("s1").unwrap().turn, 1);

    // 再开一轮。
    registry.apply("s1", Signal::TurnStarted);
    assert_eq!(registry.entry("s1").unwrap().turn, 2);
}

/// 幂等不变量（R2）：**重复的相同结论不是转变**，不得推进轮次。
///
/// 这是「电平来源不得翻轮」的结构性防御：采样型来源（前台进程组探测）每 100ms
/// 重发同一个答案，若它能翻轮，`record` 的 `retain` 就会把 hook 刚写下的高 rank
/// 结论每 100ms 抹掉一次 —— 生产上表现为「答完一轮仍显示运行中」。
#[test]
fn a_repeated_identical_claim_does_not_advance_the_turn() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));

    assert!(registry.apply("s1", Signal::TurnStarted));
    let first = registry.entry("s1").unwrap();
    assert_eq!(first.turn, 1, "第一次是真实转变");
    assert_eq!(first.observations.len(), 1);

    // 4 次重发 = 同一个结论又来了 4 遍（电平的形态）。
    for _ in 0..4 {
        assert!(
            !registry.apply("s1", Signal::TurnStarted),
            "重复的相同结论不得改变状态"
        );
    }
    let after = registry.entry("s1").unwrap();
    assert_eq!(after.turn, 1, "5 次相同结论只推进一轮");
    assert_eq!(
        after.observations.len(),
        1,
        "不新增观察（同一轮同一来源只留一条）"
    );
}

/// D1 的最小复现：hook 宣告完成后，**电平来源**每拍重发同一个 `TurnStarted`。
///
/// 修复前：每次重发都翻轮 ⇒ `record` 的 `retain(turn >= new)` 把 hook 的 `Ready`
/// 观察裁掉 ⇒ 状态永久停在 `Running`（rank 4 > 3 只在同一轮内成立）。
#[test]
fn a_finished_claim_survives_a_repeated_started_claim() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));

    // 前台探测第一次说「命令在跑」—— 它确实开了一轮，这是对的。
    assert!(registry.apply("s1", Signal::TurnStarted));
    // hook 说这一轮结束了（rank 4 > Cli 3）。
    assert!(registry.report_authoritative("s1", None, Signal::TurnFinished));
    assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

    // 此后探测每 100ms 重发同一个结论。
    for _ in 0..5 {
        assert!(
            !registry.apply("s1", Signal::TurnStarted),
            "重复的相同结论不得把 Ready 冲回 Running"
        );
    }
    assert_eq!(
        registry.snapshot()[0].state,
        SessionState::Ready,
        "hook 的结论必须活过电平的重发"
    );
    assert_eq!(registry.entry("s1").unwrap().turn, 1, "重复结论不推进轮次");
}

/// 幂等只吞掉「相同结论」，仍要刷新时间戳：同 rank 内「谁更新」继续可用。
#[test]
fn a_repeated_claim_still_refreshes_the_timestamp() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));

    assert!(registry.apply("s1", Signal::TurnStarted));
    let first_at = registry.entry("s1").unwrap().observations[0].at;

    // 毫秒级时间戳：同毫秒内的两次调用无法区分先后。
    std::thread::sleep(std::time::Duration::from_millis(2));
    assert!(!registry.apply("s1", Signal::TurnStarted));

    let observations = registry.entry("s1").unwrap().observations;
    assert_eq!(observations.len(), 1, "刷新而不是新增");
    assert!(
        observations[0].at > first_at,
        "重复的相同结论仍要刷新 at（{} 未更新）",
        observations[0].at
    );
}

/// 幂等**不得**吞掉真实转变：同一来源改主意仍要开新一轮。
#[test]
fn a_changed_claim_does_advance_the_turn() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));

    assert!(registry.apply("s1", Signal::TurnStarted));
    assert_eq!(registry.entry("s1").unwrap().turn, 1);
    assert!(registry.apply("s1", Signal::TurnFinished));
    assert_eq!(
        registry.entry("s1").unwrap().turn,
        1,
        "TurnFinished 属于当前轮"
    );
    assert!(registry.apply("s1", Signal::TurnStarted));
    assert_eq!(
        registry.entry("s1").unwrap().turn,
        2,
        "结论变了 ⇒ 真实转变 ⇒ 开新一轮"
    );
}

/// 硬事实按信号定来源：进程退出与失败不受调用点声明影响。
#[test]
fn hard_facts_keep_their_source_regardless_of_the_entry_point() {
    use crate::live_sessions::evidence::{source_of, Source};

    // 从"活动推断"入口进来的失败，来源仍然是 Hook（失败不可能被推断出来）。
    assert_eq!(source_of(Signal::Failed, Source::Activity), Source::Hook);
    // 从任何入口进来的退出，来源都是 Process。
    assert_eq!(source_of(Signal::Exited, Source::Hook), Source::Process);
    assert_eq!(source_of(Signal::Closed, Source::Activity), Source::Process);
}

/// 生产不可能出现的状态。
///
/// 默认是**已列出**的会话（`has_user_input = true`）：只有列出的会话才落盘，
/// 需要验证「不落盘」的用例自己清掉它。
fn entry(id: &str, cwd: &str) -> SessionEntry {
    let mut entry = SessionEntry::new(
        id,
        SessionKind::Chat,
        Some("pi".into()),
        WorkspaceSession::of("p1", None),
        cwd,
    )
    .with_user_input(true);
    entry.title = format!("title-{id}");
    entry.title_source = TitleSource::Prompt;
    entry
}

/// 尚未进侧栏的 chat 会话（`Silent` 建连 / hook 纯信息事件前）。
fn unlisted_entry(id: &str, cwd: &str) -> SessionEntry {
    let mut entry = entry(id, cwd).with_user_input(false);
    entry.title = String::new();
    entry.title_source = TitleSource::Placeholder;
    entry
}

/// 团队成员起的 PTY：归属在登记时写入（生产路径：`app/team_executor`）。
fn member_entry(id: &str, cwd: &str, team_id: &str, member_id: &str) -> SessionEntry {
    terminal_entry(id, cwd).with_attribution(crate::live_sessions::SessionAttribution::TeamMember {
        team_id: team_id.to_owned(),
        member_id: member_id.to_owned(),
    })
}

fn terminal_entry(id: &str, cwd: &str) -> SessionEntry {
    SessionEntry::new(
        id,
        SessionKind::Terminal,
        Some("pi".into()),
        WorkspaceSession::of("p1", Some(cwd.to_string())),
        cwd,
    )
    .with_state(SessionState::Running)
    .with_user_input(true)
}

/// 刚登记的 agent 终端：用户还没敲过字（尚未进侧栏）。
fn new_agent_terminal(id: &str, cwd: &str) -> SessionEntry {
    let mut entry = terminal_entry(id, cwd);
    entry.has_user_input = false;
    entry
}

/// 刚登记的**纯 shell**终端：没有 agent，于是也没有 hook / conversation 标题通道。
///
/// 状态与生产登记同形（`wiring::pty::register_terminal` **不预设状态**）—— 夹具若预设
/// `Running`，`apply_activity` 的第一条证据会被当成「状态没变」，用例就测不到边沿。
fn new_plain_shell_terminal(id: &str, cwd: &str) -> SessionEntry {
    SessionEntry::new(
        id,
        SessionKind::Terminal,
        None,
        WorkspaceSession::of("p1", Some(cwd.to_string())),
        cwd,
    )
}

fn cursor(runtime_mode: &str) -> ResumeCursor {
    ResumeCursor {
        session_id: "s1".into(),
        agent_kind: crate::agent::chat::adapter::AgentKind::Custom,
        agent_id: "pi".into(),
        cwd: "/proj".into(),
        model: "some-model".into(),
        runtime_mode: runtime_mode.into(),
        turn_count: 0,
        status: SessionStatus::Ready,
        last_activity: "2026-10-31T00:00:00+00:00".into(),
        kind: PersistedSessionKind::Chat,
        project_id: "p1".into(),
        worktree_path: None,
        title: "title-s1".into(),
        title_source: PersistedTitleSource::Prompt,
        has_user_input: true,
        native_session_id: None,
        docked_only: false,
        started_at: "2026-10-30T00:00:00+00:00".into(),
    }
}

#[test]
fn duplicate_registration_overrides_without_panicking() {
    let (registry, _store) = registry();
    let mut second = entry("s1", "/proj");
    second.title = "second".into();
    assert!(registry.register(entry("s1", "/proj")), "首次登记 = 新增");
    assert!(
        !registry.register(second),
        "同 id 覆盖 = 非新增（只 warn 不 panic）"
    );
    let snapshot = registry.snapshot();
    assert_eq!(snapshot.len(), 1, "重复 id 只保留一条");
    assert_eq!(snapshot[0].title, "second", "覆盖后的内容生效");
}

#[test]
fn apply_on_unknown_session_is_dropped_and_creates_nothing() {
    let (registry, _store) = registry();
    let before = registry.version();
    assert!(!registry.apply("ghost", Signal::TurnStarted));
    assert!(registry.snapshot().is_empty(), "不得为未知会话建条目");
    assert_eq!(registry.version(), before, "丢弃的信号不得 bump 版本");
}

#[test]
fn apply_without_state_change_does_not_bump() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    // `Created` 不声称任何状态（注册态由构造决定），所以它永远不改变什么。
    assert!(!registry.apply("s1", Signal::Created));
    assert_eq!(registry.snapshot()[0].state, SessionState::Unverified);

    assert!(registry.apply("s1", Signal::TurnStarted));
    let after_start = registry.version();
    // 同一轮的第二个 `TurnStarted`：结论相同 ⇒ 不 bump。
    assert!(!registry.apply("s1", Signal::TurnStarted));
    // 没有待审批时的「已解决」回执是噪声 ⇒ 不 bump。
    assert!(
        !registry.apply("s1", Signal::ApprovalResolved),
        "Running 下的审批回执是噪声"
    );
    assert_eq!(registry.version(), after_start, "状态未变不得 bump");
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
}

#[test]
fn apply_bumps_only_on_real_transitions() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    let before = registry.version();
    assert!(registry.apply("s1", Signal::TurnStarted));
    assert_eq!(registry.version(), before + 1);
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);

    assert!(registry.apply("s1", Signal::TurnFinished));
    let after_turn = registry.version();
    assert_eq!(after_turn, before + 2);
    let entry = &registry.snapshot()[0];
    assert_eq!(entry.state, SessionState::Ready);
    assert_eq!(entry.turn_count, 1, "回合结束累计一次");
}

#[test]
fn terminal_state_absorbs_late_signals() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.apply("s1", Signal::TurnStarted);
    assert!(registry.apply("s1", Signal::Failed));
    let frozen = registry.version();
    // pi 实测：Error 之后还有 TurnEnd —— 不得把失败改写回 Ready。
    assert!(!registry.apply("s1", Signal::TurnFinished));
    assert!(!registry.apply("s1", Signal::TurnStarted));
    assert!(!registry.apply("s1", Signal::Exited));
    assert_eq!(registry.version(), frozen);
    assert_eq!(registry.snapshot()[0].state, SessionState::Failed);
}

#[test]
fn approval_round_trip_walks_through_awaiting() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.apply("s1", Signal::TurnStarted);
    assert!(registry.apply("s1", Signal::ApprovalRequested));
    assert_eq!(registry.snapshot()[0].state, SessionState::AwaitingApproval);
    assert!(registry.apply("s1", Signal::ApprovalResolved));
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
}

/// `report(None, true)`：幂等，只在第一次真的改变时 bump；未知会话不建条目。
#[test]
fn engaging_without_a_title_is_idempotent_and_drops_unknown_sessions() {
    let (registry, _store) = registry();
    registry.register(unlisted_entry("s1", "/proj"));
    let before = registry.version();
    assert!(
        !registry.snapshot()[0].has_user_input,
        "刚登记 = 还没人用过"
    );

    assert!(registry.report("s1", None, true));
    assert!(registry.snapshot()[0].has_user_input);
    assert_eq!(registry.version(), before + 1);

    assert!(!registry.report("s1", None, true), "第二次不改变");
    assert_eq!(registry.version(), before + 1);

    assert!(!registry.report("ghost", None, true));
    assert_eq!(registry.snapshot().len(), 1, "不为未知会话建条目");
}

/// `report_first` 只在**第一次**生效：`Silent` 会话被用起来时补标题 + 置位，
/// 而续聊（已用过）既不改名也不 bump。
/// 恢复：新条目继承旧条目的标题与「已使用」，旧条目退场。
///
/// 不继承的话，新会话要等用户敲第一条输入才会被侧栏列出 —— 表现是「点了恢复，
/// 那一行反而消失了」。
/// 单元改名：只搬**该单元**的条目，兄弟单元（主仓）一条不动。
#[test]
fn move_unit_moves_only_that_unit() {
    let (registry, _store) = registry();
    let old = WorkspaceSession::of("p1", Some("/wt/old".into()));
    let new = WorkspaceSession::of("p1", Some("/wt/new".into()));
    registry.register(terminal_entry("wt-1", "/wt/old"));
    registry.register(terminal_entry("wt-2", "/wt/old"));
    registry.register(entry("main-1", "/proj"));
    let before = registry.version();

    assert_eq!(registry.move_unit(&old, &new), 2);
    assert_eq!(registry.version(), before + 1, "一次搬家 = 一次可见变更");

    let keys_in_unit = |session: &WorkspaceSession| -> Vec<String> {
        let mut ids: Vec<String> = registry
            .snapshot()
            .into_iter()
            .filter(|entry| entry.workspace == *session)
            .map(|entry| entry.session_id)
            .collect();
        ids.sort();
        ids
    };
    assert_eq!(keys_in_unit(&old), Vec::<String>::new(), "旧地址必须清空");
    assert_eq!(
        keys_in_unit(&new),
        vec!["wt-1".to_string(), "wt-2".to_string()]
    );
    assert_eq!(
        keys_in_unit(&WorkspaceSession::of("p1", None)),
        vec!["main-1".to_string()],
        "兄弟单元不受影响"
    );
}

/// `from == to` 是幂等 no-op：不搬、不 bump（改名手势可能重放）。
#[test]
fn move_unit_is_a_no_op_when_the_address_is_unchanged() {
    let (registry, _store) = registry();
    registry.register(terminal_entry("wt-1", "/wt/old"));
    let unit = WorkspaceSession::of("p1", Some("/wt/old".into()));
    let before = registry.version();

    assert_eq!(registry.move_unit(&unit, &unit), 0);
    assert_eq!(registry.version(), before, "no-op 不得 bump 版本");
    assert!(registry.entry("wt-1").is_some());
}

/// 空单元同样返回 0 且不 bump（与删除口径一致：幂等）。
#[test]
fn move_unit_on_a_unit_without_sessions_is_zero() {
    let (registry, _store) = registry();
    registry.register(entry("main-1", "/proj"));
    let before = registry.version();

    assert_eq!(
        registry.move_unit(
            &WorkspaceSession::of("p1", Some("/wt/absent".into())),
            &WorkspaceSession::of("p1", Some("/wt/new".into())),
        ),
        0
    );
    assert_eq!(registry.version(), before, "no-op 不得 bump 版本");
}

/// 持久化行跟着搬：重启（同一份库的新注册表）里只有新地址的条目。
///
/// 不搬的话，`session_cursors.worktree_path` 仍指旧路径 —— 侧栏按 key 等值分组，
/// 那些行从此挂不上任何单元（重启后原样复活成孤儿）。
#[test]
fn move_unit_rewrites_the_persisted_rows() {
    let store = Arc::new(
        crate::agent::chat::session_store::SqliteSessionStore::open_in_memory()
            .expect("in-memory session store"),
    );
    let registry = Registry::new(store.clone());
    let old = WorkspaceSession::of("p1", Some("/wt/old".into()));
    let new = WorkspaceSession::of("p1", Some("/wt/new".into()));
    registry.register(terminal_entry("wt-1", "/wt/old"));
    registry.register(terminal_entry("wt-2", "/wt/old"));

    // 前置：两行真的写穿了库 —— 否则「只剩新地址」会空跑变绿。
    assert_eq!(
        Registry::new(store.clone()).restore_from_store(),
        2,
        "登记应写穿两条持久化行"
    );

    assert_eq!(registry.move_unit(&old, &new), 2);

    let restarted = Registry::new(store);
    assert_eq!(restarted.restore_from_store(), 2);
    let restored = restarted.snapshot();
    assert!(
        restored.iter().all(|entry| entry.workspace == new),
        "持久化行必须改写到新地址（否则重启后成为孤儿行）: {restored:?}"
    );
    assert!(
        restored.iter().all(|entry| entry.workspace != old),
        "旧地址一条都不能留"
    );
}

#[test]
fn adopt_moves_identity_from_a_stopped_session() {
    let (registry, store) = registry();
    let mut old = entry("old", "/proj");
    old.title = "修复登录竞态".into();
    old.title_source = TitleSource::Prompt;
    old.has_user_input = true;
    registry.register(old);
    registry.apply("old", Signal::TurnFinished);
    registry.apply("old", Signal::Stopped);
    assert!(store.cursor("old").is_some(), "旧行在库里");

    let mut fresh = terminal_entry("new", "/proj");
    fresh.title = String::new();
    fresh.title_source = TitleSource::Placeholder;
    registry.register(fresh);

    assert!(registry.adopt("old", "new"));
    let into = registry.entry("new").expect("新条目仍在");
    assert_eq!(into.title, "修复登录竞态");
    assert_eq!(into.title_source, TitleSource::Prompt);
    assert!(into.has_user_input, "继承「已使用」，否则侧栏不列它");
    assert!(registry.entry("old").is_none(), "旧条目退场");
    assert_eq!(registry.snapshot().len(), 1);

    // 库里的行也要「搬家」：旧行删掉、新行拿到继承后的标题 —— 否则重启后
    // 侧栏会同时出现「已停止的旧会话」与「没名字的新会话」。
    assert_eq!(store.deleted_ids(), vec!["old".to_string()]);
    let migrated = store.cursor("new").expect("新行必须落盘");
    assert_eq!(migrated.title, "修复登录竞态");
    assert!(migrated.has_user_input);
    assert!(store
        .list_restorable()
        .iter()
        .any(|c| c.session_id == "new"));

    // 幂等：旧条目已消失，再继承一次什么都不发生。
    assert!(!registry.adopt("old", "new"));
    assert_eq!(store.deleted_ids(), vec!["old".to_string()]);
}

/// 点击 `Stopped` 侧栏行只是续看：新 PTY 经 `adopt` 顶替旧行后，`updated_at`、组内位置
/// 与落库的 `last_activity` 都必须保持源行原值，不能退化成新进程的出生时间。
#[test]
fn adopt_keeps_source_updated_at_and_row_position() {
    let (registry, store) = registry();
    let base = Utc::now();
    let old_updated_at = base - chrono::Duration::minutes(60);
    let old_started_at = base - chrono::Duration::minutes(300);

    for (id, age_minutes) in [("newer", 30), ("older", 180)] {
        let mut neighbour = entry(id, "/proj");
        neighbour.state = SessionState::Ready;
        neighbour.updated_at = base - chrono::Duration::minutes(age_minutes);
        registry.register(neighbour);
    }

    let mut old = entry("old", "/proj");
    old.kind = SessionKind::Terminal;
    old.state = SessionState::Stopped;
    old.updated_at = old_updated_at;
    old.started_at = old_started_at;
    old.turn_count = 7;
    registry.register(old);

    let listed_ids = || -> Vec<String> {
        registry
            .snapshot()
            .into_iter()
            .map(|e| e.session_id)
            .collect()
    };
    assert_eq!(listed_ids(), vec!["newer", "old", "older"]);

    registry.register(SessionEntry::new(
        "new",
        SessionKind::Terminal,
        Some("pi".into()),
        WorkspaceSession::of("p1", None),
        "/proj",
    ));
    assert!(registry.adopt("old", "new"));

    let into = registry.entry("new").expect("新条目顶替旧行");
    assert_eq!(
        into.updated_at, old_updated_at,
        "adopt 不得把查看变成运行活动"
    );
    assert_eq!(
        into.started_at, old_started_at,
        "同一会话的延续保留开始时刻"
    );
    assert_eq!(into.turn_count, 7, "同一会话的延续保留已完成回合数");
    assert_eq!(listed_ids(), vec!["newer", "new", "older"], "行位置不变");

    let migrated = store.cursor("new").expect("新行落盘");
    assert_eq!(migrated.last_activity, old_updated_at.to_rfc3339());
    assert_eq!(migrated.started_at, old_started_at.to_rfc3339());
    assert_eq!(migrated.turn_count, 7);
}

/// 活着的会话**不得**被一次点击合并掉（否则用户点一下丢一条正在跑的会话）。
#[test]
fn adopt_refuses_a_live_source() {
    let (registry, _store) = registry();
    registry.register(entry("live", "/proj"));
    registry.register(terminal_entry("new", "/proj"));

    assert!(!registry.adopt("live", "new"));
    assert!(registry.entry("live").is_some());
    assert_eq!(registry.snapshot().len(), 2);
}

/// 团队成员会话**不得**被侧栏的续写路径继承掉（归属守卫的第三条）。
///
/// 触发路径：把成员终端 tab 以「后台运行」关掉 ⇒ 条目变 `Stopped`（进程还活着）⇒ 从侧栏
/// 点回那一行 ⇒ `sessionTabFactory` 走「已结束 ⇒ 起新进程 + adopt」。放它通过的后果是
/// 成员条目消失、进程变成**无主孤儿**，而团队侧只剩「成员 offline」—— 与「CLI 自己崩了」
/// 无法区分（与删除守卫同一个危害类别，只是触发器不同）。
#[test]
fn adopt_refuses_a_team_member_source() {
    let (registry, _store) = registry();
    registry.register(member_entry("m1", "/proj", "tm_1", "w1@tm_1"));
    registry.apply("m1", Signal::Stopped);
    registry.register(terminal_entry("new", "/proj"));

    assert!(
        !registry.adopt("m1", "new"),
        "成员会话只能由团队域接管（team_resume），侧栏续写不得摘掉它的条目"
    );
    assert!(registry.entry("m1").is_some(), "成员条目不得退场");
    assert_eq!(registry.snapshot().len(), 2);
}

/// 继承是否发生与「新条目是否已进侧栏」是两件事：`from` 没进过侧栏（`has_user_input = false`）
/// 时也要真正继承并 bump，只是不需要写库 —— 不能把「无可落盘快照」误当成「没继承」。
#[test]
fn adopt_of_an_unlisted_source_still_adopts_and_bumps() {
    let (registry, store) = registry();
    let mut old = unlisted_entry("old", "/proj");
    old.kind = SessionKind::Terminal;
    old.state = SessionState::Stopped;
    registry.register(old);
    registry.register(unlisted_entry("new", "/proj"));
    let before = registry.version();

    assert!(registry.adopt("old", "new"));
    assert_eq!(registry.version(), before + 1, "继承是一次可见变更");
    assert!(registry.entry("old").is_none(), "旧条目必须退场");
    assert!(
        store.deleted_ids().contains(&"old".to_string()),
        "旧行尝试删除（幂等）"
    );
    assert!(store.cursor("new").is_none(), "未列出的新条目不落盘");
}

/// 原生会话 id 的真值表：首次落盘不 bump、同 id 零写入、**换会话要原子转移**、
/// 信息事件不得改绑、未知会话不建条目。
#[test]
fn native_session_id_outcomes_follow_the_authority_table() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    let before = registry.version();

    assert_eq!(
        registry.record_native_session_id("s1", " native-42 ", ReportAuthority::Authoritative),
        NativeIdOutcome::Recorded
    );
    assert_eq!(
        registry.entry("s1").and_then(|e| e.native_session_id),
        Some("native-42".to_string()),
        "trim 后落库"
    );
    assert_eq!(registry.version(), before, "首次记录 UI 没变化 ⇒ 不刷快照");
    assert_eq!(
        store.cursor("s1").and_then(|c| c.native_session_id),
        Some("native-42".to_string()),
        "原生 id 必须落盘：它是点击恢复（--resume）的唯一入参"
    );

    assert_eq!(
        registry.record_native_session_id("s1", "native-42", ReportAuthority::Informational),
        NativeIdOutcome::Unchanged,
        "同一个 id 重复上报是噪声（与权威性无关）"
    );
    assert_eq!(
        registry.record_native_session_id("ghost", "native-9", ReportAuthority::Authoritative),
        NativeIdOutcome::Unknown
    );
    assert_eq!(
        registry.record_native_session_id("s1", "   ", ReportAuthority::Authoritative),
        NativeIdOutcome::Blank,
        "空白不是身份"
    );
    assert_eq!(registry.snapshot().len(), 1, "不得为未知会话建条目");
    assert_eq!(
        store.cursor("s1").and_then(|c| c.native_session_id),
        Some("native-42".to_string()),
        "被拒绝的上报不得覆盖已记下的原生 id"
    );
}

/// 现象 A 的核心：`/new` 之后这条行必须指到**新**会话（否则点行恢复执行 `--resume 旧 id`）。
/// 旧标题是旧会话的投影，必须一起回落 —— 否则新会话顶着旧主题。
#[test]
fn rebind_switches_native_id_and_resets_the_title() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.record_native_session_id("s1", "old", ReportAuthority::Authoritative);
    assert!(registry.set_title("s1", TitleSource::Native, "旧会话的主题"));

    assert_eq!(
        registry.record_native_session_id("s1", "fresh", ReportAuthority::Authoritative),
        NativeIdOutcome::Rebound
    );
    let entry = registry.entry("s1").expect("entry");
    assert_eq!(entry.native_session_id.as_deref(), Some("fresh"));
    assert_eq!(entry.title, "", "旧会话的主题不得冒充新会话");
    assert_eq!(entry.title_source, TitleSource::Placeholder);
    assert_eq!(
        store.cursor("s1").and_then(|c| c.native_session_id),
        Some("fresh".to_string()),
        "重启后恢复的目标也必须是新会话"
    );
    // 重启路径：持久化行投影回侧栏条目时携带的同样是新会话（否则重启后又回到现象 A）。
    let restored = store
        .cursor("s1")
        .and_then(|cursor| cursor.into_entry())
        .expect("restorable cursor");
    assert_eq!(restored.native_session_id.as_deref(), Some("fresh"));
}

/// 用户改过的名字属于**这一行**（那个终端），不属于某一条 CLI 会话 —— 换会话不改它。
/// 但身份仍要换：两件事同一次上报里完成。
#[test]
fn rebind_keeps_a_user_title() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.record_native_session_id("s1", "old", ReportAuthority::Authoritative);
    assert!(registry.set_title("s1", TitleSource::User, "我自己的名字"));

    assert_eq!(
        registry.record_native_session_id("s1", "fresh", ReportAuthority::Authoritative),
        NativeIdOutcome::Rebound
    );
    let entry = registry.entry("s1").expect("entry");
    assert_eq!(entry.title, "我自己的名字");
    assert_eq!(entry.title_source, TitleSource::User);
    assert_eq!(entry.native_session_id.as_deref(), Some("fresh"));
}

/// 只有权威事件能改绑：纯信息事件（只带标题）携带的 id 不参与身份判定。
///
/// 这条是第 39 轮事故的结构性防御：子 agent 的上报可能是信息事件，拿它改绑会把
/// 父行指到子会话的 transcript。
#[test]
fn informational_report_cannot_rebind_the_conversation() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.record_native_session_id("s1", "old", ReportAuthority::Authoritative);

    assert_eq!(
        registry.record_native_session_id("s1", "child", ReportAuthority::Informational),
        NativeIdOutcome::Rejected
    );
    let entry = registry.entry("s1").expect("entry");
    assert_eq!(
        entry.native_session_id.as_deref(),
        Some("old"),
        "身份不被改写"
    );
    assert_eq!(
        store.cursor("s1").and_then(|c| c.native_session_id),
        Some("old".to_string())
    );
}

/// 轮次坐标属于会话：旧会话的观察不得算进新会话（否则新会话第一轮就顶着旧结论）。
#[test]
fn rebind_clears_turn_coordinates() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.record_native_session_id("s1", "old", ReportAuthority::Authoritative);
    assert!(registry.apply("s1", Signal::TurnStarted));
    assert_eq!(registry.entry("s1").expect("entry").turn, 1);

    registry.record_native_session_id("s1", "fresh", ReportAuthority::Authoritative);
    let entry = registry.entry("s1").expect("entry");
    assert_eq!(entry.turn, 0, "新会话从第 0 轮开始");
    assert!(entry.observations.is_empty(), "旧观察一条都不留");
    assert_eq!(
        entry.state,
        SessionState::Unverified,
        "没有观察 ⇒ 不知道（不得拿旧结论充数）"
    );
}

/// 换会话同时换了标题与 conversation 定位键（两者都在 wire 上）⇒ 必须刷快照，否则前端
/// 继续拿着旧会话查上下文。
#[test]
fn rebind_bumps_the_version() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.record_native_session_id("s1", "old", ReportAuthority::Authoritative);
    let before = registry.version();

    registry.record_native_session_id("s1", "fresh", ReportAuthority::Authoritative);
    assert!(registry.version() > before, "前端必须重拉");
    assert_eq!(
        store.cursor("s1").and_then(|c| c.native_session_id),
        Some("fresh".to_string())
    );
}

#[test]
fn report_first_titles_and_engages_once_only() {
    let (registry, _store) = registry();
    registry.register(unlisted_entry("s1", "/proj"));
    let before = registry.version();

    assert!(registry.report_first("s1", &[(TitleSource::Prompt, "第一条消息")]));
    assert_eq!(registry.version(), before + 1);
    assert!(registry.snapshot()[0].has_user_input);
    assert_eq!(registry.snapshot()[0].title, "第一条消息");

    assert!(
        !registry.report_first("s1", &[(TitleSource::Prompt, "第二条消息")]),
        "续聊不改名"
    );
    assert_eq!(registry.version(), before + 1, "续聊不 bump");
    assert_eq!(registry.snapshot()[0].title, "第一条消息");

    assert!(!registry.report_first("ghost", &[]), "未知会话不建条目");
    assert_eq!(registry.snapshot().len(), 1);
}

/// hook 的纯语义事件可能先置位但没有标题；首条 prompt 仍必须补名字，
/// 否则会话会以「已输入 + 空标题」的状态永久从侧栏消失。
#[test]
fn report_first_fills_a_missing_title_after_hook_engagement() {
    let (registry, _store) = registry();
    registry.register(unlisted_entry("s1", "/proj"));

    assert!(registry.report("s1", None, true));
    assert_eq!(registry.snapshot()[0].title, "");

    assert!(
        registry.report_first("s1", &[(TitleSource::Prompt, "first prompt")]),
        "已置位但无标题时仍应补标题"
    );
    assert_eq!(registry.snapshot()[0].title, "first prompt");
}

/// `register_if_absent`：已存在 ⇒ 不覆盖、不 bump（「登记 = 首次出现」只在锁内成立一次）。
#[test]
fn register_if_absent_never_overrides() {
    let (registry, _store) = registry();
    assert!(registry.register_if_absent(entry("s1", "/proj")));
    registry.set_title("s1", TitleSource::User, "我的名字");
    let before = registry.version();

    assert!(!registry.register_if_absent(entry("s1", "/proj")));
    assert_eq!(registry.version(), before, "重复登记不 bump");
    assert_eq!(registry.snapshot().len(), 1);
    assert_eq!(registry.snapshot()[0].title, "我的名字", "已存在的不被重置");
}

#[test]
fn set_title_upgrades_but_never_downgrades() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    assert!(registry.set_title("s1", TitleSource::Prompt, "fix the parser"));
    assert!(!registry.set_title("s1", TitleSource::Placeholder, "pi"));
    assert_eq!(registry.snapshot()[0].title, "fix the parser");

    assert!(registry.set_title("s1", TitleSource::Native, "Parser bug"));
    assert_eq!(registry.snapshot()[0].title, "Parser bug");
}

#[test]
fn set_title_same_value_does_not_bump() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.set_title("s1", TitleSource::Native, "Parser bug");
    let before = registry.version();
    assert!(!registry.set_title("s1", TitleSource::Native, "Parser bug"));
    assert!(!registry.set_title("s1", TitleSource::Native, "  Parser   bug  "));
    assert_eq!(registry.version(), before);
}

#[test]
fn user_title_survives_automatic_sources() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    assert!(registry.set_title("s1", TitleSource::User, "Mine"));
    for source in [
        TitleSource::Placeholder,
        TitleSource::Prompt,
        TitleSource::Native,
    ] {
        assert!(!registry.set_title("s1", source, "automatic"));
    }
    assert_eq!(registry.snapshot()[0].title, "Mine");
}

#[test]
fn blank_title_candidates_are_ignored() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    let before = registry.version();
    assert!(!registry.set_title("s1", TitleSource::User, "   "));
    assert_eq!(registry.version(), before);
    assert_eq!(registry.snapshot()[0].title, "title-s1");
}

#[test]
fn persist_keeps_fields_the_registry_does_not_know() {
    let (registry, store) = registry();
    store.seed(cursor("confirm"));
    registry.register(entry("s1", "/proj"));
    registry.apply("s1", Signal::TurnStarted);
    registry.apply("s1", Signal::TurnFinished);

    let saved = store.cursor("s1").expect("cursor must be written through");
    assert_eq!(saved.status, SessionStatus::Ready, "状态写穿");
    assert_eq!(saved.model, "some-model", "model 不被投影覆盖");
    assert_eq!(
        saved.runtime_mode, "confirm",
        "用户选择的运行时模式不得被一次状态变化改写回默认值"
    );
}

/// `apply` / `apply_activity` 的写穿节流：只有 `turn_count` 变化与终态落盘。
///
/// 判据是「这一列有没有读者」，而不是「状态是不是重要」——`status` 列**没有**真读者：
/// 启动恢复把每一行都投影成 `Stopped`（`cursor::into_entry`），没有任何读者按
/// `status != Closed` 查询（旧的 `list_active` 已无消费者，已删）。因此中间态
/// （`Running` / `AwaitingApproval`）写进去只会在 chat 的 16ms 合帧 emit 与 PTY 活动 tick
/// 上多做一次同步 SQLite 写（红线 3 取向，见 `persistence-and-cache.md` §4b.3b）。
///
/// 注意这条节流只适用于本路径：`report_authoritative` / `set_title` 等报告类写入**会**
/// 落盘中间态，因为它们同时携带标题 / 可见性 / 原生 id（那些列有真读者）。
#[test]
fn persist_is_throttled_to_reader_relevant_transitions() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    let after_register = store.saves.lock().expect("infallible: saves").len();
    assert_eq!(after_register, 1, "登记必须建出 cursor 行");

    // 中间态：不落盘。
    assert!(registry.apply("s1", Signal::TurnStarted));
    assert!(registry.apply("s1", Signal::ApprovalRequested));
    assert!(registry.apply("s1", Signal::ApprovalResolved));
    assert_eq!(
        store.saves.lock().expect("infallible: saves").len(),
        after_register,
        "Running / AwaitingApproval 不落盘"
    );

    // 回合结束：turn_count 变化 ⇒ 落盘一次。
    assert!(registry.apply("s1", Signal::TurnFinished));
    assert_eq!(
        store.saves.lock().expect("infallible: saves").len(),
        after_register + 1
    );

    // 终态：携带「结局」这一事实 ⇒ 落盘。
    assert!(registry.apply("s1", Signal::Failed));
    let saved = store.cursor("s1").expect("cursor");
    assert_eq!(saved.status, SessionStatus::Closed, "终态落 Closed");
}

#[test]
fn terminal_rows_are_persisted_only_once_they_are_listed() {
    let (registry, store) = registry();

    // 未列出：打开 tab / 起进程都不算「在用」。
    let unlisted = SessionEntry::new(
        "t0",
        SessionKind::Terminal,
        Some("pi".into()),
        WorkspaceSession::of("p1", Some("/proj-wt".into())),
        "/proj-wt",
    )
    .with_state(SessionState::Running);
    registry.register(unlisted);
    registry.apply("t0", Signal::TurnFinished);
    registry.apply("t0", Signal::Failed);
    assert!(
        store.stored_ids().is_empty(),
        "未列出的 terminal 一行都不落"
    );

    // 列出：行出现的那一刻开始持久化，之后状态转移沿用既有节流。
    registry.register(terminal_entry("t1", "/proj-wt"));
    let saved = store.cursor("t1").expect("列出的 terminal 必须落盘");
    assert_eq!(saved.kind, PersistedSessionKind::Terminal);
    assert_eq!(saved.project_id, "p1");
    assert_eq!(saved.worktree_path.as_deref(), Some("/proj-wt"));
    assert!(saved.has_user_input);

    registry.apply("t1", Signal::TurnStarted);
    registry.apply("t1", Signal::TurnFinished);
    assert_eq!(store.cursor("t1").expect("cursor").turn_count, 1);
}

/// 团队成员的会话**永不落盘** —— 哪怕它跑过一轮、`has_user_input` 已置位。
///
/// 落盘的后果是重启后它以「用户手机会话」的身份回到侧栏：点下去续写的是没有团队
/// MCP 端点 / 凭证 / 隔离配置目录的裸 CLI（它以为自己是队长，却调不到任何 `team_*`）。
/// 写门只有一份实现（`cursor::from_entry`），本用例守的是「没有第二个入口」——
/// `register` / `report_user_input` / `persist_entry` 都不得绕过它。
#[test]
fn a_team_members_live_session_is_never_persisted() {
    let (registry, store) = registry();
    let mut member = member_entry("s-w1", "/w", "tm_1", "w1@tm_1");
    member.has_user_input = false;
    registry.register(member);

    // 用户输入 / 权威事件都会走 `persist_entry`；两条路径都试一遍。
    assert!(registry.report_user_input("s-w1", "实现登录页"));
    assert!(registry.report_authoritative("s-w1", None, Signal::TurnFinished));
    assert!(
        store.stored_ids().is_empty(),
        "成员会话不得写入任何 cursor 行（含 Closed）：{:?}",
        store.stored_ids()
    );
    assert!(store.list_restorable().is_empty());

    assert_eq!(registry.restore_from_store(), 0, "不得把它投影回侧栏");
    assert!(registry.entry("s-w1").is_some(), "本次运行的条目照常保留");

    // 重启形态：同一个库里再也找不到这一行（不靠「本次运行已登记」的覆盖来掩盖）。
    let reborn = Registry::new(store);
    assert_eq!(reborn.restore_from_store(), 0);
    assert!(reborn.entry("s-w1").is_none(), "重启后不得出现幽灵行");
}

/// hook 的完成态是权威事实：之后 Codex TUI 重绘产生的 PTY 输出不得把 Ready 推回 Running。
/// 只有用户提交下一条输入才重新进入 Running。
#[test]
fn authoritative_completion_ignores_output_until_user_input() {
    let (registry, _store) = registry();
    // 纯 shell 夹具：字节活动仍然携带证据（agent 终端的这条腿已被注册表拒收）。
    registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

    assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
    assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

    // 进入 CLI / TUI 重绘 / 光标刷新都只是输出，不得复活为活跃态。
    assert!(!registry.apply_activity("t1"));
    assert!(!registry.apply_activity("t1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

    // 用户真正提交输入：开启新一轮，上一轮的 hook 结论随之作废（不需要"清门"）。
    // 返回值是 `true`：可见状态从「就绪」变成「未知」——那是一次真实的 UI 变化。
    assert!(registry.report_terminal_input("t1", ""));
    let entry = &registry.snapshot()[0];
    assert_eq!(entry.turn, 1, "用户输入 = 轮次边界（完成事件不开轮）");
    assert!(entry.observations.is_empty(), "旧轮次的事实立即失效");
    // 用户输入本身不宣称"正在运行"——那是旧实现唯一能做的，也是纯 PTY 会永久卡住的成因。
    assert_eq!(entry.state, SessionState::Unverified, "新的一轮还没有证据");

    // 新一轮的输出推断重新获得发言权 —— 而它只会说"在动"，说不出"结束了"。
    assert!(registry.apply_activity("t1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
    assert!(!registry.apply_activity("t1"), "重复的活动推断不改变状态");
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
}

/// 没有待审批时的「已解决」回执是噪声：不得把空闲会话推进到 Running。
///
/// 这条规则原先写在 `reduce` 的转移表里（`(Ready, ApprovalResolved) => None`）；
/// 表删掉之后它落在 `evidence_state_of`，用例跟着搬过来 —— 不搬就等于悄悄丢掉了它。
#[test]
fn a_stray_approval_receipt_does_not_wake_an_idle_session() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    // 先让一个来源宣告"空闲"，这才是 `Ready` 的合法来源。
    assert!(registry.report_authoritative("s1", None, Signal::TurnFinished));
    assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

    let before = registry.snapshot()[0].observations.len();
    assert!(!registry.apply("s1", Signal::ApprovalResolved));
    assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
    assert_eq!(
        registry.snapshot()[0].observations.len(),
        before,
        "噪声连观察都不该留"
    );
}

/// 审批往返：请求进入等待，解决后本轮回 Running（回合还没结束）。
#[test]
fn an_approval_round_trip_returns_to_running() {
    let (registry, _store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.apply("s1", Signal::TurnStarted);

    assert!(registry.apply("s1", Signal::ApprovalRequested));
    assert_eq!(registry.snapshot()[0].state, SessionState::AwaitingApproval);

    assert!(registry.apply("s1", Signal::ApprovalResolved));
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
}

/// 撤诉不写穿：`Unverified` 落库投影成 `Running`，「运行中 → 未知」在库里什么都不改。
///
/// 这条是**性能契约**而不是语义契约：撤诉每安静一个窗口就发生一次（2s），写一次就是一次
/// 纯浪费的 SELECT + UPSERT（红线 3 取向）。语义上等价，所以只能用「存了几次」来判。
#[test]
fn withdrawing_activity_never_writes_through() {
    let (registry, store) = registry();
    // 已进侧栏的纯 shell（`has_user_input` 是写门：否则一次落盘都不会发生）。
    registry.register(new_plain_shell_terminal("s1", "/proj-wt").with_user_input(true));
    let after_register = store.saves.lock().expect("infallible: saves").len();

    assert!(registry.apply_activity("s1"));
    let after_activity = store.saves.lock().expect("infallible: saves").len();
    assert_eq!(after_activity, after_register, "中间态不落盘");

    assert!(registry.revoke_activity("s1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::Unverified);
    assert_eq!(
        store.saves.lock().expect("infallible: saves").len(),
        after_activity,
        "撤诉同样不落盘（投影后库里没变）"
    );
}

/// **不变量**：`state` 恒等于 `arbitrate(observations, turn)`。
///
/// 用户提交会翻轮并清空观察。清空之后若不再仲裁，`state` 就停在上一轮的结论上 ——
/// 而撤诉只能"删掉本轮 Activity 观察再仲裁"，没有观察可删时它会提前返回，于是
/// **纯 shell 打完一条命令后永久停在「运行中」**（2026-11-30 真机反馈的根因）。
#[test]
fn clearing_observations_re_arbitrates_the_state() {
    let (registry, _store) = registry();
    // 夹具不预设状态（生产 `register_terminal` 已不再预设 `Running`）：直接构造。
    registry.register(
        SessionEntry::new(
            "t1",
            SessionKind::Terminal,
            None,
            WorkspaceSession::of("p1", Some("/proj-wt".into())),
            "/proj-wt",
        )
        .with_user_input(true),
    );

    // 有输出 ⇒ 运行中（本轮唯一一条观察）。
    assert!(registry.apply_activity("t1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);

    // 用户提交 ⇒ 新一轮，旧观察作废 ⇒ **状态必须跟着观察一起失效**。
    registry.report_terminal_input("t1", "ls");
    let entry = registry.snapshot()[0].clone();
    assert!(entry.observations.is_empty());
    assert_eq!(
        entry.state,
        SessionState::Unverified,
        "没有证据了就不能继续声称在运行"
    );

    // 撤诉在没有 Activity 观察时也必须把状态拉回仲裁结果（而不是提前返回）。
    assert!(!registry.revoke_activity("t1"), "已经是对的，无需改动");
    assert_eq!(registry.snapshot()[0].state, SessionState::Unverified);
}

/// 撤诉在"本轮没有 Activity 观察"时仍然同步状态 —— 幂等且不收窄判据。
#[test]
fn revoke_always_resyncs_even_without_an_activity_observation() {
    let (registry, _store) = registry();
    registry.register(
        SessionEntry::new(
            "t1",
            SessionKind::Terminal,
            None,
            WorkspaceSession::of("p1", Some("/proj-wt".into())),
            "/proj-wt",
        )
        .with_user_input(true),
    );

    registry.apply_activity("t1");
    // hook 开了新轮：Activity 观察属于旧轮，本轮只有 hook 的 Running。
    registry.report_authoritative("t1", None, Signal::TurnStarted);
    assert_eq!(
        registry.snapshot()[0].state,
        SessionState::Running,
        "hook 仍在说在跑"
    );

    // 撤诉只影响本轮 Activity；本轮没有它，于是**什么都不该变**（也不该提前返回后
    // 留下不一致的状态）。
    assert!(!registry.revoke_activity("t1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
}

/// **全局不变量**：任意操作序列之后，`state` 必须等于 `arbitrate(observations, turn)`。
///
/// 这条比单点用例更值钱：它是"状态只有一个判定者"的机器表述。清空观察而不同步状态
/// 的那次缺陷（纯 shell 打完命令永久显示运行中）正是它被破坏的形态 —— 当时没有这条，
/// 所以 3533 条测试全绿而真机是坏的。
///
/// 三个执行点都在序列里：`mark_entry_user_activity`（用户提交）、`revoke_activity`（撤诉）、
/// `promote_agent_identity`（身份升级）。缺最后一个时「升级后永远没人能推翻的 Running」
/// 就没有任何用例能抓到。
#[test]
fn state_always_equals_the_arbitrated_result() {
    use crate::live_sessions::evidence::arbitrate;

    let (registry, _store) = registry();
    registry.register(
        SessionEntry::new(
            "t1",
            SessionKind::Terminal,
            None,
            WorkspaceSession::of("p1", Some("/proj-wt".into())),
            "/proj-wt",
        )
        .with_user_input(true),
    );

    // 一串能触发全部入口的操作（顺序刻意混合：输出 / 用户提交 / hook / 撤诉 / 身份升级）。
    type Step = Box<dyn Fn(&Registry)>;
    let steps: Vec<Step> = vec![
        Box::new(|r: &Registry| {
            r.apply_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.apply_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.report_terminal_input("t1", "ls");
        }),
        Box::new(|r: &Registry| {
            r.apply_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.revoke_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.report_authoritative("t1", None, Signal::TurnStarted);
        }),
        Box::new(|r: &Registry| {
            r.report_authoritative("t1", None, Signal::TurnFinished);
        }),
        Box::new(|r: &Registry| {
            r.apply_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.report_terminal_input("t1", "");
        }),
        Box::new(|r: &Registry| {
            r.revoke_activity("t1");
        }),
        // ③ 身份升级是 `state` 不变量的**第三个执行点**（丢掉陈旧 `Activity` 后必须
        // 重新仲裁）。升级前先造一条 `Running`，否则这一步与「什么都没做」不可区分 ——
        // 变异验证：摘掉 `promote_agent_identity` 的重新仲裁 ⇒ 升级那一步即红。
        Box::new(|r: &Registry| {
            r.apply_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.promote_agent_identity("t1", "claude-code");
        }),
        // 升级后两条证据腿必须静默，且不得让 state 与观察分叉（§12）。
        Box::new(|r: &Registry| {
            r.apply_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.revoke_activity("t1");
        }),
        Box::new(|r: &Registry| {
            r.report_authoritative("t1", None, Signal::TurnStarted);
        }),
    ];

    for (index, step) in steps.iter().enumerate() {
        step(&registry);
        let entry = registry.snapshot()[0].clone();
        let expected =
            arbitrate(&entry.observations, entry.turn).unwrap_or(SessionState::Unverified);
        assert_eq!(
            entry.state, expected,
            "第 {index} 步之后 state 与仲裁结果分叉（turn={}, obs={:?}）",
            entry.turn, entry.observations
        );
    }
}

/// design §6 的等价性证明：**门没了，结论不变**。
///
/// | 旧行为 | 新机制 |
/// | --- | --- |
/// | 权威 `turn_completed` 之后 `TurnStarted` 推断不改状态 | hook 观察 rank 4 > 推断 rank 1 |
/// | 下一轮 `turn_started` 后推断恢复 | 翻轮 ⇒ 旧观察被裁掉 |
/// | 终止态吸收迟到信号 | 终态在记观察之前短路 |
#[test]
fn the_one_way_gate_is_replaced_by_rank_not_by_a_boolean() {
    use crate::live_sessions::evidence::Source;

    let (registry, _store) = registry();
    // 纯 shell 夹具：这里验证的是 rank 分流，而 agent 终端的字节活动已被注册表拒收
    // （`live-sessions-state.md` §12 的注册表守卫）。
    registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

    // ① hook 说完成：一条 rank 4 的观察落在第 0 轮。
    assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
    let entry = registry.snapshot()[0].clone();
    assert_eq!(entry.state, SessionState::Ready);
    assert_eq!(entry.observations.len(), 1);
    assert_eq!(entry.observations[0].source, Source::Hook);

    // ② 输出推断照样记账，只是 rank 更低 —— 于是它赢不了，也不需要被"挡住"。
    registry.apply_activity("t1");
    let entry = registry.snapshot()[0].clone();
    assert_eq!(entry.state, SessionState::Ready);
    assert_eq!(entry.observations.len(), 2, "推断也要留痕，只是赢不了");
    assert!(
        entry
            .observations
            .iter()
            .any(|o| o.source == Source::Activity),
        "旧实现里这条会被门直接扔掉；新实现里它存在但输掉"
    );

    // ③ 终止态在记观察之前短路：此后一条观察都不再增加。
    assert!(registry.apply("t1", Signal::Failed));
    let before = registry.snapshot()[0].observations.len();
    registry.apply_activity("t1");
    registry.apply("t1", Signal::TurnStarted);
    assert_eq!(registry.snapshot()[0].observations.len(), before);
    assert_eq!(registry.snapshot()[0].state, SessionState::Failed);
}

/// 审批等待同样是权威状态；PTY 的普通输出不得把它改回 Running。
#[test]
fn authoritative_approval_waits_for_user_activity() {
    let (registry, _store) = registry();
    registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

    assert!(registry.report_authoritative("t1", None, Signal::ApprovalRequested));
    assert_eq!(registry.snapshot()[0].state, SessionState::AwaitingApproval);
    assert!(!registry.apply_activity("t1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::AwaitingApproval);

    // 用户输入开新一轮：审批那条观察随旧轮次作废，状态由新证据回答。
    assert!(registry.report_terminal_input("t1", ""));
    assert!(registry.apply_activity("t1"));
    assert_eq!(registry.snapshot()[0].state, SessionState::Running);
}

#[test]
fn unregister_removes_the_entry_and_deletes_the_cursor() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.apply("s1", Signal::TurnStarted);
    let before = registry.version();
    assert!(store.cursor("s1").is_some());

    assert!(registry.unregister("s1"));
    assert_eq!(registry.version(), before + 1);
    assert!(registry.snapshot().is_empty());
    assert_eq!(store.deleted_ids(), vec!["s1".to_string()]);
    assert!(
        store.cursor("s1").is_none(),
        "注销 = 删行（不是标 Closed）：否则重启后侧栏会复活已删除的会话"
    );

    // 幂等：重复注销只返回 false，不重复删行。
    assert!(!registry.unregister("s1"));
    assert_eq!(registry.version(), before + 1);
    assert_eq!(store.deleted_ids(), vec!["s1".to_string()]);
}

/// 退出不能等价于「清空列表」：`begin_shutdown` 之后只摘内存。
/// 崩溃 / 强杀天然满足（根本没走到 `unregister`）。
#[test]
fn begin_shutdown_suppresses_cursor_deletion() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    let before = registry.version();

    registry.begin_shutdown();
    assert!(registry.unregister("s1"));
    assert_eq!(registry.version(), before + 1, "内存条目照常摘掉");
    assert!(registry.snapshot().is_empty());
    assert!(store.deleted_ids().is_empty(), "退出期间不删行");
    assert!(store.cursor("s1").is_some(), "行留给下次启动");
}

/// 启动恢复：只回填侧栏列表，状态一律 `Stopped`（没有进程在跑）。
///
/// 第 35 轮：**无名行也要回填**（可见性 ≠ 命名）；只有无法定位单元的行被挡。
#[test]
fn restore_from_store_rebuilds_stopped_rows_in_one_bump() {
    let (registry, store) = registry();
    let mut original = entry("s1", "/proj");
    original.title = "修复登录竞态".into();
    original.title_source = TitleSource::Prompt;
    original.native_session_id = Some("native-42".into());
    store.seed(ResumeCursor::from_entry(&original).expect("listed entry"));
    // 不可恢复的行（无单元）不得进表。
    store.seed(ResumeCursor {
        project_id: String::new(),
        ..ResumeCursor::from_entry(&entry("orphan", "/proj")).expect("listed entry")
    });
    // 已输入但还没有名字：**要**回填（终端首条输入不再产生标题后的常态）。
    store.seed(ResumeCursor {
        title: String::new(),
        title_source: PersistedTitleSource::Placeholder,
        ..ResumeCursor::from_entry(&entry("nameless", "/proj")).expect("listed entry")
    });

    let before = registry.version();
    assert_eq!(registry.restore_from_store(), 2);

    let restored = registry.entry("s1").expect("侧栏行必须回来");
    assert_eq!(restored.state, SessionState::Stopped, "没有进程在跑");
    assert!(restored.observations.is_empty());
    assert_eq!(restored.title, "修复登录竞态");
    assert_eq!(restored.title_source, TitleSource::Prompt);
    assert_eq!(restored.native_session_id.as_deref(), Some("native-42"));
    assert_eq!(restored.workspace, original.workspace);
    assert!(registry.entry("orphan").is_none());
    let nameless = registry.entry("nameless").expect("无名行也要回来");
    assert_eq!(nameless.title, "");
    assert_eq!(nameless.title_source, TitleSource::Placeholder);
    assert!(nameless.has_user_input, "已输入 ⇒ 侧栏列它");
    assert_eq!(registry.version(), before + 1, "一次插表只 bump 一次");

    // 重复恢复不产生重复条目，也不再 bump / 不再写库。
    assert_eq!(registry.restore_from_store(), 0);
    assert_eq!(registry.version(), before + 1);
    assert_eq!(registry.snapshot().len(), 2);
}

#[test]
fn restore_from_an_empty_store_does_not_bump() {
    let (registry, _store) = registry();
    let before = registry.version();
    assert_eq!(registry.restore_from_store(), 0);
    assert_eq!(registry.version(), before);
    assert!(registry.snapshot().is_empty());
}

/// 本次运行已经登记的会话是**更新的事实**，恢复不得覆盖它（也不得退回 `Stopped`）。
#[test]
fn restore_never_overwrites_a_live_session() {
    let (registry, store) = registry();
    store.seed(cursor("auto"));
    registry.register(entry("s1", "/proj"));
    registry.apply("s1", Signal::TurnStarted);

    assert_eq!(registry.restore_from_store(), 0);
    let live = registry.entry("s1").expect("仍是被登记的那条");
    assert_eq!(live.state, SessionState::Running, "不得被恢复成 Stopped");
}

/// 标题变化（首次命名 / 用户改名 / OSC 原生标题）都要活过重启。
#[test]
fn title_changes_are_written_through() {
    let (registry, store) = registry();
    registry.register(unlisted_entry("s1", "/proj"));
    assert!(store.stored_ids().is_empty(), "未列出不落盘");

    // 用户第一次提交：行出现 + 标题落盘（发送即出现在侧栏，不等跑完）。
    assert!(registry.report_user_input("s1", "修复登录竞态"));
    let saved = store.cursor("s1").expect("首次提交即落盘");
    assert!(saved.has_user_input);
    assert_eq!(saved.title, "修复登录竞态");
    assert_eq!(saved.title_source, PersistedTitleSource::Prompt);

    // 用户改名：更强来源覆盖，且必须落盘（用户改过的名字优先级最高）。
    assert!(registry.set_title("s1", TitleSource::User, "我的会话"));
    let saved = store.cursor("s1").expect("改名必须活过重启");
    assert_eq!(saved.title, "我的会话");
    assert_eq!(saved.title_source, PersistedTitleSource::User);

    // CLI 的 OSC / 主题上报（`report`，不置位）同样落盘标题 —— 但 `User` 不被自动来源覆盖。
    assert!(!registry.report("s1", Some((TitleSource::Native, "Parser bug")), false));
    assert_eq!(
        store.cursor("s1").expect("cursor").title,
        "我的会话",
        "User 不被自动来源覆盖"
    );
}

/// 没有用户改名时，CLI 自报的原生标题（OSC 0/2 / hook 主题）升级后立即落盘。
#[test]
fn native_titles_are_written_through() {
    let (registry, store) = registry();
    registry.register(unlisted_entry("s2", "/proj"));
    registry.report_user_input("s2", "fix the parser");
    assert!(registry.report("s2", Some((TitleSource::Native, "Parser bug")), false));
    let saved = store.cursor("s2").expect("原生标题也要活过重启");
    assert_eq!(saved.title, "Parser bug");
    assert_eq!(saved.title_source, PersistedTitleSource::Native);
}

/// 快照是**全量**的：单元分组在前端 selector（按 `workspaceKey` 等值），后端不切片。
///
/// 曾经的 `snapshot(Some(&UnitScope))` 与前端 `sessionsOfUnit` 是同一件事的两套判据
/// （cwd 最深根 vs key 等值），而带 scope 的调用方一个也没有 —— 两套判据只会各自漂移。
#[test]
fn snapshot_returns_every_unit_and_keeps_the_address_key() {
    let (registry, _store) = registry();
    registry.register(entry("main", "/proj"));
    registry.register(terminal_entry("wt", "/proj/.worktrees/dev"));

    let snapshot = registry.snapshot();
    let ids: Vec<&str> = snapshot.iter().map(|e| e.session_id.as_str()).collect();
    assert_eq!(ids.len(), 2, "两个单元的会话都在同一份快照里：{ids:?}");

    // 分组所需的身份只有 `workspace.key()` 一个（前端不做路径判定）。
    let keys: Vec<String> = snapshot.iter().map(|e| e.workspace.key()).collect();
    assert!(keys.contains(&WorkspaceSession::main("p1").key()));
    assert!(keys.contains(&WorkspaceSession::of("p1", Some("/proj/.worktrees/dev".into())).key()));
}

#[test]
fn snapshot_orders_by_unit_then_busy_group_then_recently_run() {
    let (registry, _store) = registry();
    let base = Utc::now();
    // 优先级：单元 key > 运行优先组（running / awaitingApproval）> 组内 updated_at 倒序。
    // 非运行组里 `updated_at` 最新的一条也必须排在运行组最后一条之后；运行组内部再看
    // `updated_at` 而不是 `started_at` 或状态种类。
    let mut running = entry("running", "/proj").with_state(SessionState::Running);
    running.started_at = base - chrono::Duration::seconds(600);
    running.updated_at = base - chrono::Duration::seconds(60);
    let mut approval = entry("approval", "/proj").with_state(SessionState::AwaitingApproval);
    approval.started_at = base - chrono::Duration::seconds(500);
    approval.updated_at = base - chrono::Duration::seconds(30);
    let mut ready_recent = entry("ready-recent", "/proj").with_state(SessionState::Ready);
    ready_recent.started_at = base - chrono::Duration::seconds(10);
    ready_recent.updated_at = base - chrono::Duration::seconds(5);
    let mut unverified_mid = entry("unverified-mid", "/proj").with_state(SessionState::Unverified);
    unverified_mid.started_at = base - chrono::Duration::seconds(300);
    unverified_mid.updated_at = base - chrono::Duration::seconds(20);
    let mut stopped_older = entry("stopped-older", "/proj").with_state(SessionState::Stopped);
    stopped_older.updated_at = base - chrono::Duration::seconds(120);
    let mut other_unit = entry("other", "/elsewhere").with_state(SessionState::Running);
    other_unit.workspace = WorkspaceSession::of("p2", None);
    other_unit.updated_at = base;

    registry.register(ready_recent);
    registry.register(running);
    registry.register(stopped_older);
    registry.register(other_unit);
    registry.register(unverified_mid);
    registry.register(approval);

    let ids: Vec<String> = registry
        .snapshot()
        .into_iter()
        .map(|e| e.session_id)
        .collect();
    assert_eq!(
        ids,
        vec![
            "approval".to_string(),
            "running".to_string(),
            "ready-recent".to_string(),
            "unverified-mid".to_string(),
            "stopped-older".to_string(),
            "other".to_string()
        ],
        "先按单元 key，再按运行优先组（running / awaitingApproval），组内按 updated_at 倒序"
    );
}

#[test]
fn viewing_and_renaming_tabs_do_not_refresh_updated_at_only_running_does() {
    let (registry, store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A 标题")),
    ));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnFinished));
    let after_first_turn = registry.entry("t1").unwrap();
    assert_eq!(after_first_turn.state, SessionState::Ready);
    let baseline = after_first_turn.updated_at;

    std::thread::sleep(std::time::Duration::from_millis(2));

    // 点击 / 查看另一条 tab：行级 title 与 native_session_id 投影都变了（版本 bump），
    // 但这不是运行，updated_at 必须保持不动。
    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "B 标题")),
    ));
    let after_view = registry.entry("t1").unwrap();
    assert_eq!(after_view.native_session_id.as_deref(), Some("tab-b"));
    assert_eq!(after_view.title, "B 标题");
    assert_eq!(
        after_view.updated_at, baseline,
        "Viewed 切 active tab / 换行标题不得刷新 updated_at"
    );

    assert!(registry.set_title("t1", TitleSource::User, "手动改名"));
    assert_eq!(
        registry.entry("t1").unwrap().updated_at,
        baseline,
        "改名不是运行，不得刷新 updated_at"
    );

    // 真正开跑（行聚合状态 Ready → Running）才刷新 updated_at，且内存与落库一致。
    assert!(registry.report_authoritative_signal("t1", "tab-b", Signal::TurnStarted, || None));
    let after_run = registry.entry("t1").unwrap();
    assert_eq!(after_run.state, SessionState::Running);
    assert!(after_run.updated_at > baseline);
    assert_eq!(
        store.cursor("t1").unwrap().last_activity,
        after_run.updated_at.to_rfc3339(),
        "updated_at 变化必须随写穿同步到 last_activity"
    );
}

#[test]
fn single_session_non_run_writes_and_quiet_revoke_do_not_refresh_updated_at() {
    let (registry, _store) = registry();
    registry.register(new_plain_shell_terminal("shell", "/proj"));
    let created_at = registry.entry("shell").unwrap().updated_at;

    std::thread::sleep(std::time::Duration::from_millis(2));
    assert!(registry.report_user_input("shell", "cargo test"));
    assert_eq!(
        registry.entry("shell").unwrap().updated_at,
        created_at,
        "提交输入本身（尚未观测到运行）不刷新 updated_at"
    );

    std::thread::sleep(std::time::Duration::from_millis(2));
    assert!(registry.apply_activity("shell"));
    let shell_running = registry.entry("shell").unwrap();
    assert_eq!(shell_running.state, SessionState::Running);
    let run_at = shell_running.updated_at;
    assert!(run_at > created_at);

    std::thread::sleep(std::time::Duration::from_millis(2));
    assert!(registry.set_title("shell", TitleSource::User, "改名"));
    assert_eq!(registry.entry("shell").unwrap().updated_at, run_at);

    assert!(registry.revoke_activity("shell"));
    let after_revoke = registry.entry("shell").unwrap();
    assert_eq!(after_revoke.state, SessionState::Unverified);
    assert_eq!(
        after_revoke.updated_at, run_at,
        "安静撤诉（Running → Unverified）不是运行活动，不刷新 updated_at"
    );

    std::thread::sleep(std::time::Duration::from_millis(2));
    assert!(registry.report_authoritative("shell", None, Signal::TurnStarted));
    assert!(registry.entry("shell").unwrap().updated_at > run_at);

    // agent 终端按 Enter 只置可见性（已在运行态），不刷新 updated_at。
    registry.register(new_agent_terminal("agent-new", "/proj-wt"));
    let agent_before = registry.entry("agent-new").unwrap().updated_at;
    std::thread::sleep(std::time::Duration::from_millis(2));
    assert!(registry.report_terminal_input("agent-new", "继续"));
    let agent_after = registry.entry("agent-new").unwrap();
    assert!(agent_after.has_user_input);
    assert_eq!(agent_after.updated_at, agent_before);
}

#[tokio::test]
async fn wait_returns_immediately_when_the_version_already_moved() {
    let (registry, _store) = registry();
    let current = registry.version();
    let long = std::time::Duration::from_secs(5);
    let started = std::time::Instant::now();
    let version = registry.wait_for_change(current + 1, long).await;
    assert_eq!(version, current);
    assert!(
        started.elapsed() < std::time::Duration::from_secs(1),
        "版本已不同必须立即返回"
    );
}

#[tokio::test]
async fn wait_times_out_without_spinning() {
    let (registry, _store) = registry();
    let current = registry.version();
    let timeout = std::time::Duration::from_millis(40);
    let started = std::time::Instant::now();
    let version = registry.wait_for_change(current, timeout).await;
    assert_eq!(version, current);
    assert!(started.elapsed() >= timeout, "必须真的挂起而不是空转返回");
}

#[tokio::test]
async fn wait_wakes_up_on_state_change() {
    let (registry, _store) = registry();
    let registry = Arc::new(registry);
    registry.register(entry("s1", "/proj"));
    let since = registry.version();

    let waiter = {
        let registry = Arc::clone(&registry);
        tokio::spawn(async move {
            registry
                .wait_for_change(since, std::time::Duration::from_secs(5))
                .await
        })
    };
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    registry.apply("s1", Signal::TurnStarted);

    let version = waiter.await.expect("waiter task panicked");
    assert!(version > since, "状态变化必须唤醒挂起的长轮询");
}

/// 终端字节流通道的裁决（`report_terminal_input`）。
///
/// 判据是会话自己的登记事实 `agent_id`，不是字节形状：agent 终端的 `onData` 里混着
/// TUI 面板输入（`/model` 的过滤词），纯 shell 则除这行之外没有任何标题通道。
/// 变异验证：把 `report_terminal_input` 里的 `agent_id` 分流删掉，前两条用例必须转红。
mod terminal_input {
    use super::*;

    /// agent 终端：只置可见性 / 开新一轮，**不写标题** —— 名字要等 hook / conversation / 改名。
    #[test]
    fn agent_terminal_engages_without_naming() {
        let (registry, _store) = registry();
        registry.register(new_agent_terminal("t1", "/proj-wt"));

        assert!(registry.report_terminal_input("t1", "deep"));
        let entry = &registry.snapshot()[0];
        assert!(entry.has_user_input, "用户确实提交过输入");
        assert_eq!(
            entry.title, "",
            "agent 会话只认 hook topic / conversation 标题"
        );
        assert_eq!(entry.title_source, TitleSource::Placeholder);
    }

    /// 纯 shell：首条输入就是它唯一的标题素材（`admit` 仍会拒掉斜杠命令 / 纯符号）。
    #[test]
    fn plain_shell_first_input_names_the_session() {
        let (registry, _store) = registry();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

        assert!(registry.report_terminal_input("t1", "  npm  test \t"));
        let entry = &registry.snapshot()[0];
        assert_eq!(
            entry.title, "npm test",
            "空白折叠 + 去首尾（`title::truncate`）"
        );
        assert_eq!(entry.title_source, TitleSource::Prompt);
        assert!(entry.has_user_input);
    }

    /// 纯 shell 有名字后，后续输入不改名、不重复 bump。
    #[test]
    fn plain_shell_later_input_keeps_the_first_title() {
        let (registry, _store) = registry();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.report_terminal_input("t1", "ls"));
        let version = registry.version();

        assert!(
            !registry.report_terminal_input("t1", "pwd"),
            "第二次提交不改变"
        );
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "ls");
        assert_eq!(entry.title_source, TitleSource::Prompt);
        assert_eq!(registry.version(), version);
    }

    /// 斜杠命令不是主题（`title::admit` 判负），但仍算一次用户提交。
    #[test]
    fn plain_shell_slash_command_does_not_name_the_session() {
        let (registry, _store) = registry();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

        assert!(registry.report_terminal_input("t1", "/model"));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "", "斜杠命令不是主题");
        assert!(entry.has_user_input);
    }

    /// CLI 已经命名的会话不被终端输入改写（`should_upgrade` 是唯一覆盖序判据）。
    #[test]
    fn terminal_input_never_downgrades_a_cli_title() {
        let (registry, _store) = registry();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.set_title("t1", TitleSource::Native, "Parser bug"));

        assert!(registry.report_terminal_input("t1", "npm test"));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "Parser bug");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert!(entry.has_user_input);
    }

    /// agent 终端回合中途按 Enter（排队消息 / 弹窗确认 / 空回车）**不是**轮次边界。
    ///
    /// 回归（真机）：Claude 回合进行中按 Enter 会走 `report_terminal_input`；旧实现把它当
    /// 「新一轮开始」清空观察 ⇒ 唯一那条 `Running` 退场 ⇒ 侧栏绿点消失，直到本轮 `Stop`
    /// 才恢复。轮次边界只来自结构化来源（hook `turn_started` / CLI 自报）。
    #[test]
    fn agent_terminal_enter_mid_turn_keeps_running() {
        let (registry, _store) = registry();
        registry.register(new_agent_terminal("t1", "/proj-wt"));
        assert!(registry.report_authoritative("t1", None, Signal::TurnStarted));
        let before = registry.entry("t1").unwrap();
        assert_eq!(before.state, SessionState::Running);
        let turn = before.turn;

        registry.report_terminal_input("t1", "");

        let after = registry.entry("t1").unwrap();
        assert_eq!(
            after.state,
            SessionState::Running,
            "回合中途 Enter 不得清掉运行中状态"
        );
        assert_eq!(after.turn, turn, "轮次边界由 hook / CLI 自报决定");
        assert!(!after.observations.is_empty(), "本轮观察不得被清空");
    }

    /// agent 终端的终端 Enter 只置 `has_user_input`（可见性）；已置位后再来是幂等空写。
    #[test]
    fn agent_terminal_input_is_visibility_only_and_idempotent() {
        let (registry, _store) = registry();
        registry.register(new_agent_terminal("t1", "/proj-wt"));

        let before = registry.entry("t1").unwrap();
        assert!(registry.report_terminal_input("t1", "hello"));
        let entry = registry.entry("t1").unwrap();
        assert!(entry.has_user_input, "终端 Enter 置可见性");
        assert_eq!(entry.turn, before.turn, "不翻轮");
        assert_eq!(entry.state, before.state, "不改状态");
        assert_eq!(
            entry.observations.len(),
            before.observations.len(),
            "不记观察"
        );

        let version = registry.version();
        assert!(
            !registry.report_terminal_input("t1", "again"),
            "已置位后不再有可见变化"
        );
        assert_eq!(registry.version(), version, "幂等：不 bump");
    }

    /// 未知会话不建条目（终端活动可能在注销之后才到）。
    #[test]
    fn terminal_input_for_unknown_sessions_is_dropped() {
        let (registry, _store) = registry();
        assert!(!registry.report_terminal_input("ghost", "ls"));
        assert!(!registry.set_title("ghost", TitleSource::Native, "Parser bug"));
        assert!(registry.snapshot().is_empty());
    }
}

/// 手工启动 agent 的身份升级（`agent_id` 是**行**可以学会一次的事实）。
///
/// 判据本身在 agent 域（`AgentManager::resolve_command`），注册表只认端口 —— 所以这里的
/// 替身是一张命令表，与 `AgentManager` 的实现无关（红线 17 的另一面：本域不复制命令表）。
mod agent_identity {
    use super::*;
    use crate::live_sessions::agent_commands::AgentCommandResolver;

    /// 判据替身：`首 token → agent id`。生产实现是 `AgentManager`（组合根注入）。
    struct ScriptedCommands(&'static [(&'static str, &'static str)]);

    impl AgentCommandResolver for ScriptedCommands {
        fn resolve(&self, line: &str) -> Option<String> {
            let first = line.split_whitespace().next()?;
            self.0
                .iter()
                .find(|(command, _)| *command == first)
                .map(|(_, agent_id)| (*agent_id).to_string())
        }
    }

    /// 会计数的判据替身：用来钉「身份已定时不再问端口」（热路径短路）。
    struct CountingCommands {
        calls: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl AgentCommandResolver for CountingCommands {
        fn resolve(&self, _line: &str) -> Option<String> {
            self.calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Some("codex".to_string())
        }
    }

    fn registry_with_commands() -> (Registry, Arc<RecordingStore>) {
        let store = Arc::new(RecordingStore::default());
        let registry =
            Registry::new(store.clone()).with_agent_commands(Arc::new(ScriptedCommands(&[
                ("claude", "claude-code"),
                ("codex", "codex"),
            ])));
        (registry, store)
    }

    /// 未注入端口 ⇒ 识别不发生：纯 shell 的既有行为逐字不变（这一行仍是标题）。
    ///
    /// 这条是「纯新增可单独可留」的回滚点：`with_agent_commands` 撤掉就回到今天。
    #[test]
    fn a_registry_without_a_resolver_never_promotes_identity() {
        let (registry, _store) = registry();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

        assert!(registry.report_terminal_input("t1", "claude"));
        let entry = registry.entry("t1").unwrap();
        assert_eq!(entry.agent_id, None, "未注入判据 ⇒ 身份不升级");
        assert_eq!(entry.title, "claude", "纯 shell 的首条输入仍命名");
    }

    /// 启动命令 ⇒ 身份升级；**这行命令不当标题**（R4：只认 agent 自己的标题）。
    #[test]
    fn a_launch_command_promotes_the_row_and_does_not_name_it() {
        let (registry, store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

        assert!(registry.report_terminal_input("t1", "claude"));
        let entry = registry.entry("t1").unwrap();
        assert_eq!(entry.agent_id.as_deref(), Some("claude-code"));
        assert_eq!(entry.title, "", "启动命令不是这次会话的主题");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
        assert!(entry.has_user_input, "用户确实提交过输入");
        // 全链路（promote → report_user_input）的终态：用户提交是轮次边界，
        // 观察被清空 ⇒ 没有证据 ⇒ 不知道。`promotion_*` 的单步用例只覆盖 promote 那半。
        assert_eq!(
            entry.state,
            SessionState::Unverified,
            "升级 + 翻轮之后不得留下上一轮的结论"
        );
        // R6：升级后的身份进持久化行（重启后仍是 agent 会话）。
        assert_eq!(
            store.cursor("t1").map(|cursor| cursor.agent_id),
            Some("claude-code".to_string())
        );
    }

    /// **热路径短路**：身份已定的行不再问端口（agent TUI 里每发一条消息都走这条路径）。
    ///
    /// 判据是「不调用」，不是「调用了但结果被丢弃」：端口背后是一次全局锁 + 一张命令表，
    /// 而答案在第一次升级之后就不会再变（一次性 + 单向）。
    /// 变异验证：把 `report_terminal_input` 的 `!session_has_agent` 短路摘掉 ⇒ 本用例转红。
    #[test]
    fn a_settled_row_never_asks_the_resolver_again() {
        let store = Arc::new(RecordingStore::default());
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let registry = Registry::new(store).with_agent_commands(Arc::new(CountingCommands {
            calls: Arc::clone(&calls),
        }));
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

        // 第一次提交：身份未定 ⇒ 问一次端口（并且真的升了级）。
        assert!(registry.report_terminal_input("t1", "anything"));
        assert_eq!(
            registry.entry("t1").unwrap().agent_id.as_deref(),
            Some("codex")
        );
        assert_eq!(calls.load(std::sync::atomic::Ordering::Relaxed), 1);

        // 之后每条消息都不再问（agent TUI 的常态）。返回值只是「有没有变化」，这里不关心。
        for _ in 0..5 {
            let _ = registry.report_terminal_input("t1", "anything else");
        }
        assert_eq!(
            calls.load(std::sync::atomic::Ordering::Relaxed),
            1,
            "身份已定 ⇒ 不再为一行文本付一次全局锁 + 表扫描"
        );
    }

    /// 一次性 + 单向：第二次提交别的 agent 命令 ⇒ 零写入、版本号不涨。
    #[test]
    fn promotion_is_one_way() {
        let (registry, _store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.report_terminal_input("t1", "claude"));
        let version = registry.version();

        assert!(
            !registry.report_terminal_input("t1", "codex"),
            "身份已定 ⇒ 不改判、不 bump"
        );
        assert_eq!(
            registry.entry("t1").unwrap().agent_id.as_deref(),
            Some("claude-code")
        );
        assert_eq!(registry.version(), version);
    }

    /// 升级前的 `Prompt` 标题是**命令文本**，必须回落：否则侧栏出现「Claude 图标 + `npm test`」。
    ///
    /// 这条用例是 `title::survives_agent_promotion` 的消费点（纯判据的用例在
    /// `common::agent::title::tests`）—— 两侧都钉：只测判据会让「判据写了但没人用」也绿。
    #[test]
    fn promotion_drops_the_shell_command_title() {
        let (registry, _store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.report_terminal_input("t1", "npm test"));
        assert_eq!(registry.entry("t1").unwrap().title, "npm test");

        assert!(registry.report_terminal_input("t1", "claude"));
        let entry = registry.entry("t1").unwrap();
        assert_eq!(entry.title, "", "上一次 shell 命令不得冒充 agent 会话");
        assert_eq!(entry.title_source, TitleSource::Placeholder);
    }

    /// 用户亲手写的名字跨身份升级存活（与换会话同一条理由：它属于**这一行**）。
    #[test]
    fn promotion_keeps_a_user_title() {
        let (registry, _store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.set_title("t1", TitleSource::User, "我的会话"));

        assert!(registry.report_terminal_input("t1", "claude"));
        let entry = registry.entry("t1").unwrap();
        assert_eq!(entry.title, "我的会话");
        assert_eq!(entry.title_source, TitleSource::User);
    }

    /// 升级瞬间的陈旧 `Activity` 观察必须作废，并**重新仲裁** `state`。
    ///
    /// 否则它就是一条永远没人能推翻的 `Running`：升级后 `revoke_activity` 已被守卫拦住
    /// （`live-sessions-state.md` §12）。
    #[test]
    fn promotion_drops_stale_activity_and_re_arbitrates() {
        let (registry, _store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.apply_activity("t1"));
        assert_eq!(registry.entry("t1").unwrap().state, SessionState::Running);
        let version = registry.version();

        assert!(registry.promote_agent_identity("t1", "claude-code"));
        let entry = registry.entry("t1").unwrap();
        assert_eq!(entry.state, SessionState::Unverified, "没有证据 ⇒ 不知道");
        assert!(entry.observations.is_empty(), "Activity 观察必须被丢掉");
        assert_eq!(
            entry.state,
            crate::live_sessions::evidence::arbitrate(&entry.observations, entry.turn)
                .unwrap_or(SessionState::Unverified),
            "state 恒等于仲裁结果（第三个执行点）"
        );
        assert_eq!(registry.version(), version + 1, "升级是一次真实的可见变化");
    }

    /// 只丢 `Activity`：hook 的结论不依赖会话形态，仍然作数。
    #[test]
    fn promotion_keeps_the_hook_conclusion() {
        let (registry, _store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
        assert_eq!(registry.entry("t1").unwrap().state, SessionState::Ready);

        assert!(registry.promote_agent_identity("t1", "claude-code"));
        assert_eq!(
            registry.entry("t1").unwrap().state,
            SessionState::Ready,
            "hook 说的是会话事实，不随终端形态失效"
        );
    }

    /// 已是 agent 的行不改判（agent tab / 团队会话的身份不得被用户输入改写）。
    ///
    /// 第三个夹具是 **chat 行且 `agent_id = None`**：今天不可达（chat 登记恒带 agent），
    /// 所以它钉的是**形态判据**（`kind == Terminal`）而不是「恰好有 agent_id」——
    /// PRD R1 的「只对终端会话生效」在实现里有一条对应的门。
    #[test]
    fn promotion_is_refused_for_agent_and_chat_rows() {
        let (registry, _store) = registry_with_commands();
        registry.register(entry("chat", "/proj"));
        registry.register(new_agent_terminal("t1", "/proj-wt"));
        registry.register(SessionEntry::new(
            "chat-without-agent",
            SessionKind::Chat,
            None,
            WorkspaceSession::of("p1", Some("/proj".into())),
            "/proj",
        ));
        let version = registry.version();

        assert!(!registry.promote_agent_identity("chat", "claude-code"));
        assert!(!registry.promote_agent_identity("t1", "claude-code"));
        assert!(!registry.promote_agent_identity("chat-without-agent", "claude-code"));
        assert_eq!(registry.version(), version, "零写入");
        assert_eq!(
            registry.entry("chat").unwrap().agent_id.as_deref(),
            Some("pi")
        );
        assert_eq!(
            registry.entry("t1").unwrap().agent_id.as_deref(),
            Some("pi")
        );
        assert_eq!(
            registry.entry("chat-without-agent").unwrap().agent_id,
            None,
            "chat 行不是终端会话，用户敲的字不能给它认领一个 CLI"
        );
    }

    /// 撤诉的守卫是**对称防御**：即使一条 `Activity` 观察以别的方式落在 agent 行上，
    /// 撤诉也不得改写它的状态（`live-sessions-state.md` §12）。
    ///
    /// 生产路径下这个状态不可达（升级会丢掉 `Activity`，`apply_activity` 也被拦），
    /// 所以这条用例直接种一条观察 —— 否则那条守卫就是一条**变异验证 0 红**的死分支
    /// （实测：摘掉它，全库 212 条注册表用例无一变红）。
    #[test]
    fn revoke_activity_never_touches_a_row_that_has_an_agent() {
        use crate::live_sessions::evidence::{Observation, Source};

        let (registry, _store) = registry();
        let mut row = new_agent_terminal("t1", "/proj-wt");
        row.observations.push(Observation {
            state: SessionState::Running,
            source: Source::Activity,
            turn: row.turn,
            at: 0,
        });
        row.state = SessionState::Running;
        registry.register(row);
        let version = registry.version();

        assert!(
            !registry.revoke_activity("t1"),
            "agent 行的撤诉零写入（否则它会拿字节推断改写 agent 的状态）"
        );
        let entry = registry.entry("t1").unwrap();
        assert_eq!(entry.state, SessionState::Running, "状态不动");
        assert_eq!(entry.observations.len(), 1, "观察不动");
        assert_eq!(registry.version(), version, "版本号不抖");
    }

    /// 终止态的行不复活（与 `report_user_input` 同一条短路）。
    #[test]
    fn promotion_is_refused_for_a_terminal_state_row() {
        let (registry, _store) = registry_with_commands();
        let mut stopped = new_plain_shell_terminal("t1", "/proj-wt");
        stopped.state = SessionState::Stopped;
        registry.register(stopped);
        let version = registry.version();

        assert!(!registry.promote_agent_identity("t1", "claude-code"));
        assert_eq!(registry.entry("t1").unwrap().agent_id, None);
        assert_eq!(registry.entry("t1").unwrap().state, SessionState::Stopped);
        assert_eq!(registry.version(), version);
    }

    /// 未知会话不建条目（不为一条没人创建的会话造幽灵行）。
    #[test]
    fn promotion_for_an_unknown_session_does_not_create_a_row() {
        let (registry, _store) = registry_with_commands();
        assert!(!registry.promote_agent_identity("ghost", "claude-code"));
        assert!(registry.snapshot().is_empty());
        assert!(!registry.session_has_agent("ghost"));
    }

    /// 差分夹具：**同样一行文本**，身份不同 ⇒ 两种结论。
    ///
    /// ① 纯 shell（未注入判据）⇒ 这一行就是标题（既有行为）；
    /// ② 同一个纯 shell（注入判据）⇒ 身份升级，且这行命令不命名。
    #[test]
    fn a_plain_shell_still_names_the_row_from_its_input() {
        let (plain, _store) = registry();
        plain.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(plain.report_terminal_input("t1", "claude"));
        let plain_entry = plain.entry("t1").unwrap();
        assert_eq!(plain_entry.agent_id, None);
        assert_eq!(plain_entry.title, "claude");

        let (wired, _store) = registry_with_commands();
        wired.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(wired.report_terminal_input("t1", "claude"));
        let wired_entry = wired.entry("t1").unwrap();
        assert_eq!(wired_entry.agent_id.as_deref(), Some("claude-code"));
        assert_eq!(wired_entry.title, "", "同一行文本，不同身份 ⇒ 不同结论");
    }

    /// 廉价读：`session_has_agent` 是 watcher 每拍（100ms）的判据，语义与 `agent_id` 一致。
    #[test]
    fn session_has_agent_answers_for_unknown_plain_and_agent_rows() {
        let (registry, _store) = registry_with_commands();
        assert!(!registry.session_has_agent("ghost"));

        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(!registry.session_has_agent("t1"));

        assert!(registry.promote_agent_identity("t1", "claude-code"));
        assert!(registry.session_has_agent("t1"));
    }

    /// 空白 agent id 不是身份（不造一个名叫 "" 的 agent）。
    #[test]
    fn promotion_refuses_a_blank_agent_id() {
        let (registry, _store) = registry_with_commands();
        registry.register(new_plain_shell_terminal("t1", "/proj-wt"));
        assert!(!registry.promote_agent_identity("t1", "   "));
        assert_eq!(registry.entry("t1").unwrap().agent_id, None);
    }
}

/// 同级可覆盖：同一条 `Native` 后到的可能更完整（CLI 每回合重绘任务标题）。
#[test]
fn native_title_replaces_another_native_title() {
    let (registry, _store) = registry();
    registry.register(unlisted_entry("s1", "/proj"));
    assert!(registry.set_title("s1", TitleSource::Native, "Fix login bug"));
    assert!(registry.set_title("s1", TitleSource::Native, "Fix login bug in the parser"));

    let entry = &registry.snapshot()[0];
    assert_eq!(entry.title, "Fix login bug in the parser");
    assert_eq!(entry.title_source, TitleSource::Native);
}

/// 改名（`User`）只写标题，不置位可见性 —— 侧栏的「用过」只由输入与 hook 翻转。
#[test]
fn user_rename_does_not_engage_the_session() {
    let (registry, _store) = registry();
    registry.register(new_plain_shell_terminal("t1", "/proj-wt"));

    assert!(registry.set_title("t1", TitleSource::User, "/model"));
    let entry = &registry.snapshot()[0];
    assert_eq!(entry.title, "/model", "用户改名不套任何清理 / 准入拒绝");
    assert_eq!(entry.title_source, TitleSource::User);
    assert!(!entry.has_user_input, "改名不是「用过」");
}

// ─────────────────────────────────────────────────────────────────
// 成员归属：团队的「它在哪」只有一个权威（红线 17）
// ─────────────────────────────────────────────────────────────────

/// 归属写对了就查得到；查不到别的成员，也查不到别的团队。
#[test]
fn a_members_live_session_is_found_by_its_attribution() {
    let (registry, _store) = registry();
    registry.register(member_entry("s-w1", "/w", "tm_1", "w1@tm_1"));
    registry.register(member_entry("s-w2", "/w", "tm_1", "w2@tm_1"));
    registry.register(member_entry("s-o1", "/o", "tm_2", "w1@tm_2"));

    assert_eq!(
        registry
            .live_session_for_member("tm_1", "w1@tm_1")
            .as_deref(),
        Some("s-w1")
    );
    assert_eq!(
        registry
            .live_session_for_member("tm_1", "w2@tm_1")
            .as_deref(),
        Some("s-w2")
    );
    // 同名的成员在不同队里是**两个人**：团队 id 是键的一半。
    assert_eq!(
        registry
            .live_session_for_member("tm_2", "w1@tm_2")
            .as_deref(),
        Some("s-o1")
    );
    assert_eq!(registry.live_session_for_member("tm_2", "w1@tm_1"), None);
    // 用户自己的终端不属任何成员（归属默认 `User`）。
    registry.register(terminal_entry("s-user", "/w"));
    assert_eq!(
        registry.live_session_for_member("tm_1", "w1@tm_1"),
        Some("s-w1".to_owned())
    );
    assert_eq!(registry.live_session_for_member("tm_1", "user@tm_1"), None);
}

/// 终止态的条目不算活会话 —— 否则「点开一个已经退出的成员」会拿到一个死句柄。
///
/// 两种终止形态都覆盖：显式关闭保留 `Stopped` 行（点回来的入口），自然退出整行删除。
#[test]
fn a_terminal_session_is_not_live_anymore() {
    let (registry, _store) = registry();
    registry.register(member_entry("s-w1", "/w", "tm_1", "w1@tm_1"));
    assert_eq!(
        registry
            .live_session_for_member("tm_1", "w1@tm_1")
            .as_deref(),
        Some("s-w1")
    );

    // ① 显式关闭：状态变了，行还在（夹具直接给状态，省掉一次真实关闭）。
    registry.unregister("s-w1");
    let mut stopped = member_entry("s-w1", "/w", "tm_1", "w1@tm_1");
    stopped.state = SessionState::Stopped;
    registry.register(stopped);
    assert!(
        registry.entry("s-w1").is_some(),
        "前提：行还在（这是「点回来」的入口）"
    );
    assert_eq!(
        registry.live_session_for_member("tm_1", "w1@tm_1"),
        None,
        "Stopped 的会话不是活会话（哪怕行仍在侧栏里可点）"
    );

    // ② 自然退出：整行消失（同一判据，另一个形态）。
    registry.register(member_entry("s-w2", "/w", "tm_1", "w2@tm_1"));
    registry.unregister("s-w2");
    assert_eq!(registry.live_session_for_member("tm_1", "w2@tm_1"), None);
}

/// **回归钉（外部输入不得让日志 panic）**：`native_session_id` 来自 CLI 上报，是任意 UTF-8。
///
/// 旧实现用 `&id[..id.len().min(8)]` 打日志前缀 —— 非 ASCII id 会 panic，而 panic 点在
/// `report_*` 的**锁外收尾**里：那条上报的后续步骤（bump / 落盘 / 其余 sink）整条消失，
/// 症状是「偶发没更新」，与 id 的语言毫无关系的表象。
///
/// 判据取「改绑成功 + 换绑后的旧 id 也能正常打日志」两半：只断言不 panic 的话，
/// 把日志整行删掉也能通过。
#[test]
fn a_non_ascii_native_id_rebinds_and_logs_without_panicking() {
    let (registry, store) = registry();
    registry.register(entry("s1", "/proj"));
    registry.record_native_session_id("s1", "旧会话-日本語", ReportAuthority::Authoritative);

    // Rejected 分支（debug 日志）也走同一条短 id 实现。
    assert_eq!(
        registry.record_native_session_id("s1", "子会话-日本語", ReportAuthority::Informational),
        NativeIdOutcome::Rejected
    );
    // Rebound 分支（info 日志）。
    assert_eq!(
        registry.record_native_session_id(
            "s1",
            "新会话-日本語セッションです",
            ReportAuthority::Authoritative
        ),
        NativeIdOutcome::Rebound
    );

    let entry = registry.entry("s1").expect("entry");
    assert_eq!(
        entry.native_session_id.as_deref(),
        Some("新会话-日本語セッションです"),
        "id 必须逐字保存（日志里截断，状态里不截断）"
    );
    assert_eq!(
        store.cursor("s1").and_then(|c| c.native_session_id),
        Some("新会话-日本語セッションです".to_string()),
        "落盘同样不截断：--resume 要的是完整 id"
    );
}

/// 前端写回的 surface 事实必须**同时**进内存与持久化：左侧判据读快照字段，
/// 重启后又要靠库里这一列恢复同一结论。
#[test]
fn surface_entries_set_the_flag_and_persist() {
    let (registry, store) = registry();
    registry.register(terminal_entry("t1", "/proj-wt"));
    assert!(
        !store
            .cursor("t1")
            .expect("列出的 terminal 建行")
            .docked_only,
        "前提：新登记的会话不属于 dock"
    );

    assert!(
        registry.apply_surface_entries(&[("t1".to_string(), true)]),
        "真变化 ⇒ 返回 true（调用方据此发版本号）"
    );
    assert!(registry.entry("t1").expect("entry").docked_only, "内存置位");
    assert!(
        store.cursor("t1").expect("cursor").docked_only,
        "写穿：重启后左侧仍然不列这一行"
    );
    assert!(
        store.cursor("t1").expect("cursor").has_user_input,
        "其它列不受影响（本路径只改这一列）"
    );
}

/// 恒等写入是 **no-op**：不 bump、不写盘。
///
/// 判据是「防自激环」：前端写回 → 快照变化 → 前端再次写回，若相等也写就会转成
/// 永久循环（每次布局通知都把版本号推一格）。
#[test]
fn same_value_is_a_no_op() {
    let (registry, store) = registry();
    registry.register(terminal_entry("t1", "/proj-wt"));
    assert!(registry.apply_surface_entries(&[("t1".to_string(), true)]));

    let version = registry.version();
    let saves = store.saves.lock().expect("infallible: saves").len();
    assert!(
        !registry.apply_surface_entries(&[("t1".to_string(), true)]),
        "相同的值不产生变化"
    );
    assert_eq!(registry.version(), version, "不得 bump（否则自激环）");
    assert_eq!(
        store.saves.lock().expect("infallible: saves").len(),
        saves,
        "不得写盘"
    );
}

/// 未注册的 session id **跳过**：不 panic、不建条目、不建行。
///
/// 前端可能在条目注销之后才发出一次布局快照（tab 先关、IPC 后到），
/// 那时为一个不存在的会话落一行就是凭空造出一个幽灵行。
#[test]
fn unknown_session_is_skipped() {
    let (registry, store) = registry();
    let version = registry.version();
    assert!(
        !registry.apply_surface_entries(&[("ghost".to_string(), true)]),
        "未知会话不产生变化"
    );
    assert!(registry.entry("ghost").is_none(), "不得凭空建条目");
    assert!(store.stored_ids().is_empty(), "不得凭空建行");
    assert_eq!(registry.version(), version, "不得 bump");
}

/// 中心优先：同一会话先写 `true` 再写 `false` ⇒ 内存与库里都是 `false`。
///
/// 生产路径就是「把 tab 从 dock 拖回中心」（或同一会话两侧都开着）。
#[test]
fn center_wins_on_the_next_write() {
    let (registry, store) = registry();
    registry.register(terminal_entry("t1", "/proj-wt"));
    assert!(registry.apply_surface_entries(&[("t1".to_string(), true)]));
    assert!(
        registry.entry("t1").expect("entry").docked_only,
        "前提：先落到 dock"
    );

    assert!(
        registry.apply_surface_entries(&[("t1".to_string(), false)]),
        "拖回中心是一次真实变化"
    );
    assert!(
        !registry.entry("t1").expect("entry").docked_only,
        "内存置回"
    );
    assert!(
        !store.cursor("t1").expect("cursor").docked_only,
        "落库为 false（否则重启后又从左栏消失）"
    );
}

/// 空载荷 = **什么都不写**（启动期没有 tab 时绝不发「全部 false」）。
#[test]
fn an_empty_payload_keeps_the_stored_flag() {
    let (registry, store) = registry();
    registry.register(terminal_entry("t1", "/proj-wt"));
    store.seed(ResumeCursor {
        docked_only: true,
        ..ResumeCursor::from_entry(&terminal_entry("t1", "/proj-wt")).expect("listed entry")
    });

    let version = registry.version();
    assert!(!registry.apply_surface_entries(&[]), "空载荷不产生变化");
    assert_eq!(registry.version(), version);
    assert!(
        store.cursor("t1").expect("cursor").docked_only,
        "库里的标记不得被启动期的空载荷擦掉"
    );
}

// ── 多 tab 聚合：惰性进入 / Viewed / Renamed ─────────────────────────────

/// opencode 终端夹具：agent 已识别、尚未进入 tab 模式、也还没有用户输入。
fn opencode_terminal(id: &str, cwd: &str) -> SessionEntry {
    SessionEntry::new(
        id,
        SessionKind::Terminal,
        Some("opencode".into()),
        WorkspaceSession::of("p1", Some(cwd.to_string())),
        cwd,
    )
}

/// 首个 tab 族事件把行级证据迁移进旧 native id 的 tab，并清空行级坐标。
#[test]
fn lazy_entry_migrates_row_evidence_and_keeps_previous_title() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    registry.record_native_session_id("t1", "old-tab", ReportAuthority::Authoritative);
    assert!(registry.report_authoritative(
        "t1",
        Some((TitleSource::Native, "old title")),
        Signal::TurnStarted
    ));
    assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));

    let before = registry.entry("t1").unwrap();
    assert_eq!(before.state, SessionState::Ready);
    assert_eq!(before.native_session_id.as_deref(), Some("old-tab"));
    assert_eq!(before.turn, 1);
    assert_eq!(before.observations.len(), 1);
    assert!(!before.has_tabs());

    assert!(registry.report_tab_event("t1", "new-tab", TabEventKind::Viewed, None));
    let after = registry.entry("t1").unwrap();
    assert!(after.has_tabs());
    assert_eq!(after.active_tab.as_deref(), Some("new-tab"));
    assert_eq!(after.native_session_id.as_deref(), Some("new-tab"));
    assert!(after.observations.is_empty(), "行级观察迁走并清空");
    assert_eq!(after.turn, 0, "行级轮次坐标冻结为 0");
    assert_eq!(after.title, "old title", "新 tab 无标题时保留上一个真标题");
    assert_eq!(after.title_source, TitleSource::Native);
    assert_eq!(after.state, SessionState::Ready);

    let old = after
        .tabs
        .get("old-tab")
        .expect("旧 native id 被 seed 成 tab");
    assert_eq!(old.state, SessionState::Ready);
    assert_eq!(old.turn, 1);
    assert_eq!(old.observations.len(), 1);
    assert_eq!(old.title, "old title");
    assert_eq!(old.title_source, TitleSource::Native);

    let new = after.tabs.get("new-tab").expect("新 tab");
    assert_eq!(new.state, SessionState::Unverified);
    assert_eq!(new.title, "");
    assert_eq!(new.title_source, TitleSource::Placeholder);
}

/// 行级 `User` 标题属于这一行，不随惰性进入复制进 tab；行级字段保持不变。
#[test]
fn lazy_entry_does_not_migrate_user_title_into_seeded_tab() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    registry.record_native_session_id("t1", "old-tab", ReportAuthority::Authoritative);
    assert!(registry.set_title("t1", TitleSource::User, "我的会话"));

    assert!(registry.report_tab_event("t1", "new-tab", TabEventKind::Viewed, None));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的会话");
    assert_eq!(entry.title_source, TitleSource::User);

    let old = entry.tabs.get("old-tab").expect("seeded old tab");
    assert_eq!(old.title, "", "User 标题不迁入 tab");
    assert_eq!(old.title_source, TitleSource::Placeholder);
}

/// Viewed：创建未知 tab、切换 active、标题升级目标 tab，并刷新行级投影。
#[test]
fn viewed_creates_unknown_tab_switches_active_and_updates_projection() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));

    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    let first = registry.entry("t1").unwrap();
    assert_eq!(first.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(first.native_session_id.as_deref(), Some("tab-a"));
    assert_eq!(first.state, SessionState::Unverified);
    assert_eq!(first.title, "");
    assert_eq!(first.tabs.len(), 1);
    assert!(!first.has_user_input, "Viewed 不是用户输入，不置位");

    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "B title"))
    ));
    let second = registry.entry("t1").unwrap();
    assert_eq!(second.active_tab.as_deref(), Some("tab-b"));
    assert_eq!(second.native_session_id.as_deref(), Some("tab-b"));
    assert_eq!(second.title, "B title");
    assert_eq!(second.title_source, TitleSource::Native);
    assert_eq!(second.tabs["tab-b"].title, "B title");
    assert_eq!(second.tabs["tab-a"].title, "");

    // 切回无标题的 tab-a：active 跟着切，但行标题保留上一个真标题（不闪）。
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    let third = registry.entry("t1").unwrap();
    assert_eq!(third.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(third.native_session_id.as_deref(), Some("tab-a"));
    assert_eq!(third.title, "B title");
    assert_eq!(third.title_source, TitleSource::Native);
}

/// Viewed 幂等：同值不 bump；已存在 tab 携带标题时必须刷新投影。
#[test]
fn viewed_is_idempotent_and_refreshes_existing_tab_projection() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));

    let version = registry.version();
    assert!(!registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert_eq!(registry.version(), version, "同值 Viewed 不重复 bump");

    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "A title");
    assert_eq!(entry.title_source, TitleSource::Native);
    assert_eq!(entry.tabs["tab-a"].title, "A title");
}

/// Renamed：只改目标 tab；后台 tab 改名不改 active / 行标题，也不 bump。
#[test]
fn renamed_updates_target_tab_without_changing_active() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "B title"))
    ));
    assert_eq!(
        registry.entry("t1").unwrap().active_tab.as_deref(),
        Some("tab-b")
    );

    let version = registry.version();
    assert!(!registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "A renamed"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
    assert_eq!(entry.title, "B title");
    assert_eq!(entry.tabs["tab-a"].title, "A renamed");
    assert_eq!(registry.version(), version, "后台改名不改行投影 ⇒ 不 bump");

    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "B renamed"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
    assert_eq!(entry.title, "B renamed");
    assert_eq!(entry.title_source, TitleSource::Native);
    assert_eq!(entry.tabs["tab-b"].title, "B renamed");

    // 后台未知 tab 改名：创建 tab，但不抢 active、不改行标题。
    assert!(!registry.report_tab_event(
        "t1",
        "tab-c",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "C title"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-b"));
    assert_eq!(entry.title, "B renamed");
    assert_eq!(entry.tabs["tab-c"].title, "C title");
}

/// Prompt 只命名一次；弱来源（Prompt）永不覆盖强来源（Native）。
#[test]
fn renamed_prompt_names_only_once_and_weak_source_does_not_overwrite() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));

    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Renamed,
        Some((TitleSource::Prompt, "fix parser"))
    ));
    assert_eq!(
        registry.entry("t1").unwrap().tabs["tab-a"].title,
        "fix parser"
    );
    assert_eq!(registry.entry("t1").unwrap().title, "fix parser");

    assert!(!registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Renamed,
        Some((TitleSource::Prompt, "another prompt"))
    ));
    assert_eq!(
        registry.entry("t1").unwrap().tabs["tab-a"].title,
        "fix parser"
    );

    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "Native title"))
    ));
    assert!(!registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Renamed,
        Some((TitleSource::Prompt, "weak prompt"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.tabs["tab-a"].title, "Native title");
    assert_eq!(entry.tabs["tab-a"].title_source, TitleSource::Native);
}

// ── 多 tab 聚合：权威事件路由 / active 信号 / Deleted / User 标题 ─────────

/// 权威事件在 tab 模式下只更新目标 tab；新 tab 的 `TurnStarted` 把 active 切过去并置位可见性。
#[test]
fn authoritative_tab_updates_target_tab_and_aggregates_line_state() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert!(!registry.entry("t1").unwrap().has_user_input);

    assert!(registry.report_authoritative_tab(
        "t1",
        "tab-b",
        Some((TitleSource::Native, "B title")),
        Signal::TurnStarted
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(
        entry.active_tab.as_deref(),
        Some("tab-b"),
        "TurnStarted 是交互信号"
    );
    assert_eq!(entry.native_session_id.as_deref(), Some("tab-b"));
    assert_eq!(entry.title, "B title");
    assert_eq!(entry.title_source, TitleSource::Native);
    assert_eq!(entry.state, SessionState::Running);
    assert!(entry.has_user_input, "权威事件置位 has_user_input");
    assert_eq!(entry.turn_count, 0);
    assert_eq!(entry.tabs["tab-b"].state, SessionState::Running);
    assert_eq!(entry.tabs["tab-b"].title, "B title");

    // 已存在 tab 的 TurnStarted 也把 active 切过去（用户刚在该 tab 发消息）。
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.tabs["tab-a"].state, SessionState::Running);
    assert_eq!(
        entry.title, "B title",
        "active tab 无真标题时保留上一个真标题"
    );

    // 后台 tab B 完成 / 审批 / 失败：只改 B 的 tab 状态与聚合，不改 active、不抢标题。
    assert!(registry.report_authoritative_tab("t1", "tab-b", None, Signal::TurnFinished));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.tabs["tab-b"].state, SessionState::Ready);
    assert_eq!(
        entry.turn_count, 1,
        "TurnFinished 状态变化使行级 turn_count +1"
    );
    assert_eq!(entry.state, SessionState::Running, "Running > Ready");
    assert_eq!(entry.title, "B title");

    assert!(registry.report_authoritative_tab("t1", "tab-b", None, Signal::ApprovalRequested));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.tabs["tab-b"].state, SessionState::AwaitingApproval);
    assert_eq!(
        entry.state,
        SessionState::AwaitingApproval,
        "AwaitingApproval 聚合优先"
    );
    assert_eq!(entry.title, "B title");
    assert_eq!(entry.turn_count, 1);

    assert!(registry.report_authoritative_tab("t1", "tab-b", None, Signal::Failed));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.tabs["tab-b"].state, SessionState::Failed);
    assert_eq!(
        entry.state,
        SessionState::Running,
        "后台 Failed 不压过 active Running"
    );
    assert!(!entry.line_ended, "tab 级 Failed 不是行结束");
}

/// 后台 tab 完成一轮：不抢 active、不改行标题，行状态按聚合更新。
#[test]
fn background_tab_completion_does_not_steal_title_or_active() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(registry.report_authoritative_tab(
        "t1",
        "tab-b",
        Some((TitleSource::Native, "B title")),
        Signal::TurnStarted
    ));
    assert_eq!(
        registry.entry("t1").unwrap().active_tab.as_deref(),
        Some("tab-b")
    );

    // 切回 A（Viewed 已读 tab 也切 active）后 B 完成：不得抢回 active / 标题。
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert_eq!(registry.entry("t1").unwrap().title, "A title");

    assert!(registry.report_authoritative_tab("t1", "tab-b", None, Signal::TurnFinished));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.native_session_id.as_deref(), Some("tab-a"));
    assert_eq!(entry.title, "A title");
    assert_eq!(entry.title_source, TitleSource::Native);
    assert_eq!(entry.tabs["tab-b"].state, SessionState::Ready);
    assert_eq!(
        entry.state,
        SessionState::Ready,
        "A Unverified + B Ready = Ready"
    );
    assert_eq!(entry.turn_count, 1);

    assert!(registry.report_authoritative_tab("t1", "tab-b", None, Signal::ApprovalRequested));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.title, "A title");
    assert_eq!(
        entry.state,
        SessionState::AwaitingApproval,
        "后台审批聚合到行状态"
    );
}

/// `turn_count` 与 turn 幂等对齐；`updated_at` 只在行级运行状态变化时刷新（后台 tab 变化不刷）。
#[test]
fn authoritative_tab_turn_count_and_updated_at_follow_row_projection() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));

    // 创建后台 tab B（状态仍 Unverified）：不改变行投影。
    assert!(!registry.report_tab_event("t1", "tab-b", TabEventKind::Renamed, None));

    let before = registry.entry("t1").unwrap();
    std::thread::sleep(std::time::Duration::from_millis(2));
    // 后台 B 变成 Failed（rank 3 < active A Running rank 4）：聚合 / 标题 / active / turn_count 全不变。
    assert!(
        !registry.report_authoritative_tab("t1", "tab-b", None, Signal::Failed),
        "后台 tab 纯状态变化且行投影未变 ⇒ 不报告变化"
    );
    let after = registry.entry("t1").unwrap();
    assert_eq!(after.tabs["tab-b"].state, SessionState::Failed);
    assert_eq!(after.state, SessionState::Running);
    assert_eq!(
        after.updated_at, before.updated_at,
        "行级运行状态未变不刷新 updated_at"
    );
    assert!(!after.line_ended, "tab 级 Failed 不置 line_ended");

    // active tab 状态变化：turn_count 仅在 TurnFinished 状态变化时 +1。
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnFinished));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.tabs["tab-a"].state, SessionState::Ready);
    assert_eq!(entry.turn_count, 1);
    assert!(entry.updated_at > before.updated_at);

    // 重复 TurnFinished：同结论幂等，不 +1，不报告变化。
    let turn_before_finished = registry.entry("t1").unwrap().tabs["tab-a"].turn;
    assert!(!registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnFinished));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.turn_count, 1);
    assert_eq!(entry.tabs["tab-a"].turn, turn_before_finished);

    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    assert_eq!(
        registry.entry("t1").unwrap().turn_count,
        1,
        "TurnStarted 不增加 turn_count"
    );
    let turn_before = registry.entry("t1").unwrap().tabs["tab-a"].turn;
    assert!(!registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(
        entry.tabs["tab-a"].turn, turn_before,
        "重复 TurnStarted 不翻轮"
    );
    assert_eq!(entry.state, SessionState::Running);
}

/// 重复的 `TurnFinished` 不重复累加 `turn_count`。
#[test]
fn repeated_tab_turn_finished_does_not_double_count() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnFinished));
    assert_eq!(registry.entry("t1").unwrap().turn_count, 1);
    assert!(!registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnFinished));
    assert_eq!(registry.entry("t1").unwrap().turn_count, 1);
}

/// Deleted 非 active：不影响 active / 标题，也不改行投影（不 bump）。
#[test]
fn deleted_non_active_keeps_active_and_title() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(!registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "B title"))
    ));

    let version = registry.version();
    assert!(!registry.report_tab_event("t1", "tab-b", TabEventKind::Deleted, None));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));
    assert_eq!(entry.native_session_id.as_deref(), Some("tab-a"));
    assert_eq!(entry.title, "A title");
    assert!(!entry.tabs.contains_key("tab-b"));
    assert_eq!(
        registry.version(),
        version,
        "删后台 tab 不改行投影 ⇒ 不 bump"
    );
}

/// Deleted active：继任者取 `last_activity_at` 最大者；同刻按 native id 字典序升序。
#[test]
fn deleted_active_picks_most_recent_tab_with_native_id_tiebreak() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    for tab in ["tab-a", "tab-b", "tab-c"] {
        assert!(registry.report_tab_event("t1", tab, TabEventKind::Viewed, None));
    }
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    let base = Utc::now();
    registry.mutate("t1", |entry| {
        entry.tabs.get_mut("tab-a").unwrap().last_activity_at =
            base - chrono::Duration::seconds(30);
        entry.tabs.get_mut("tab-b").unwrap().last_activity_at =
            base - chrono::Duration::seconds(10);
        entry.tabs.get_mut("tab-c").unwrap().last_activity_at =
            base - chrono::Duration::seconds(10);
    });

    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Deleted, None));
    let entry = registry.entry("t1").unwrap();
    assert!(!entry.tabs.contains_key("tab-a"));
    assert_eq!(
        entry.active_tab.as_deref(),
        Some("tab-b"),
        "同刻取 native id 较小者"
    );
    assert_eq!(entry.native_session_id.as_deref(), Some("tab-b"));

    // 再删 active 继任者：只剩 C，无论时间戳。
    assert!(registry.report_tab_event("t1", "tab-b", TabEventKind::Deleted, None));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.active_tab.as_deref(), Some("tab-c"));
    assert_eq!(entry.native_session_id.as_deref(), Some("tab-c"));
}

/// 删最后一个 tab：非 User 行回 Placeholder/Unverified/None；User 行保留标题且仍可列出。
#[test]
fn deleted_last_tab_resets_placeholder_projection_but_keeps_user_title() {
    let (plain_registry, _store) = registry();
    plain_registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(plain_registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(plain_registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    assert!(plain_registry.report_tab_event("t1", "tab-a", TabEventKind::Deleted, None));
    let entry = plain_registry.entry("t1").unwrap();
    assert!(entry.tabs.is_empty());
    assert!(entry.active_tab.is_none());
    assert_eq!(entry.title, "");
    assert_eq!(entry.title_source, TitleSource::Placeholder);
    assert_eq!(entry.state, SessionState::Unverified);
    assert_eq!(entry.native_session_id, None);
    assert!(entry.has_user_input);
    assert!(!entry.line_ended);

    // User 标题：删除最后一个 tab 后仍保留。
    let (user_registry, _store) = registry();
    user_registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(user_registry.set_title("t1", TitleSource::User, "我的名字"));
    assert!(user_registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(user_registry.report_tab_event("t1", "tab-a", TabEventKind::Deleted, None));
    let entry = user_registry.entry("t1").unwrap();
    assert!(entry.tabs.is_empty());
    assert_eq!(entry.title, "我的名字");
    assert_eq!(entry.title_source, TitleSource::User);
    assert_eq!(entry.state, SessionState::Unverified);
    assert_eq!(entry.native_session_id, None);
    assert!(
        ResumeCursor::from_entry(&entry).is_some(),
        "User 改名行仍计入持久化"
    );
}

/// 边界：`session_deleted` 命中**行自身的 native id**（尚未进入 tab 模式）。
///
/// 首个 tab 族事件惰性 seed 出该 tab，随即被删除清掉 —— 行回到「无 tab / 无 native id /
/// 无标题」的 `Unverified`，但 `line_ended` 保持 false（PTY 可能还活着，CLI 可以再开
/// 新会话）。这不是「行结束」，所以迟到的 tab 族事件仍应被接受。
#[test]
fn deleted_on_the_rows_own_native_id_seeds_then_clears_without_ending_the_line() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    registry.record_native_session_id("t1", "tab-a", ReportAuthority::Authoritative);
    assert_eq!(
        registry.entry("t1").unwrap().native_session_id.as_deref(),
        Some("tab-a")
    );

    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Deleted, None));
    let entry = registry.entry("t1").unwrap();
    assert!(entry.tabs.is_empty());
    assert!(entry.active_tab.is_none());
    assert_eq!(entry.native_session_id, None);
    assert_eq!(entry.state, SessionState::Unverified);
    assert_eq!(entry.title, "");
    assert_eq!(entry.title_source, TitleSource::Placeholder);
    assert!(!entry.line_ended, "删除会话不等于 PTY 结束");

    // 行未结束：之后到达的新 tab 事件仍被接受。
    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "B title"))
    ));
    assert_eq!(
        registry.entry("t1").unwrap().active_tab.as_deref(),
        Some("tab-b")
    );
}

/// 行级 `User` 标题在 tab 切换 / 改名 / 删除过程中永不被覆盖。
#[test]
fn user_title_survives_tab_switch_rename_and_delete() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(registry.set_title("t1", TitleSource::User, "我的名字"));

    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "B title"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的名字");
    assert_eq!(entry.title_source, TitleSource::User);
    assert_eq!(entry.tabs["tab-b"].title, "B title");

    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "B renamed"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的名字");
    assert_eq!(entry.title_source, TitleSource::User);
    assert_eq!(entry.tabs["tab-b"].title, "B renamed");

    assert!(registry.report_tab_event("t1", "tab-b", TabEventKind::Deleted, None));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的名字");
    assert_eq!(entry.title_source, TitleSource::User);
    assert_eq!(entry.active_tab.as_deref(), Some("tab-a"));

    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Deleted, None));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的名字");
    assert_eq!(entry.title_source, TitleSource::User);
}

/// tabs 模式下 `report` 不得绕过 `refresh_line_projection` 改行标题（`User` 例外）。
#[test]
fn report_in_tabs_mode_cannot_bypass_line_projection() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));

    let version = registry.version();
    assert!(!registry.report("t1", Some((TitleSource::Native, "bypass")), false));
    assert_eq!(registry.version(), version, "被拒绝的绕行不得 bump");
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "A title", "行级标题保持 active tab 投影");
    assert_eq!(entry.tabs["tab-a"].title, "A title");

    // engage 仍然只是行级可见性写入。
    assert!(registry.report("t1", None, true));
    assert!(registry.entry("t1").unwrap().has_user_input);

    // User 标题与 `set_title` 同源：允许直接写行级。
    assert!(registry.report("t1", Some((TitleSource::User, "我的名字")), false));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的名字");
    assert_eq!(entry.title_source, TitleSource::User);
}

/// tabs 模式下 `report_authoritative`（单会话权威入口）不得改写行级 state / title。
///
/// 这是**并发窗口的兜底**：`report_authoritative_signal` 的路由读与写入不在同一把锁里，
/// 窗口内从单会话切到 tab 模式时，本入口必须拒绝写入，否则会破坏 §15 不变量
/// `entry.state == aggregate_states(tabs)`。
#[test]
fn report_authoritative_cannot_bypass_tab_aggregation() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    let before = registry.entry("t1").unwrap();
    let version = registry.version();

    assert!(!registry.report_authoritative(
        "t1",
        Some((TitleSource::Native, "bypass")),
        Signal::TurnFinished
    ));
    assert_eq!(registry.version(), version, "被拒绝的旁路不得 bump");
    let after = registry.entry("t1").unwrap();
    assert_eq!(after.state, before.state, "行级状态保持 tab 聚合");
    assert_eq!(after.title, "A title", "行级标题保持投影");
    assert_eq!(after.tabs["tab-a"].state, SessionState::Running);
}

/// `updated_at` 只跟**行级运行状态迁移**走：User 标题遮蔽下重命名 active tab
/// 只 bump 版本号、不刷新 `updated_at` —— tab 族事件与无状态迁移的权威信号同一口径。
#[test]
fn user_title_shadowed_tab_rename_bumps_without_refreshing_updated_at() {
    // 两条腿各跑一遍：`Renamed`（tab 族）与「无状态变化的权威信号」。
    for authoritative in [false, true] {
        let (registry, _store) = registry();
        registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
        assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
        assert!(registry.report("t1", Some((TitleSource::User, "我的名字")), false));

        let before = registry.entry("t1").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));

        // 权威腿用 `ApprovalResolved`：无待审批时是噪声，不产生状态变化，只剩标题升级。
        let changed = if authoritative {
            registry.report_authoritative_tab(
                "t1",
                "tab-a",
                Some((TitleSource::Native, "tab 名")),
                Signal::ApprovalResolved,
            )
        } else {
            registry.report_tab_event(
                "t1",
                "tab-a",
                TabEventKind::Renamed,
                Some((TitleSource::Native, "tab 名")),
            )
        };

        let after = registry.entry("t1").unwrap();
        assert!(
            changed,
            "active tab 标题变化必须上报（authoritative={authoritative}）"
        );
        assert_eq!(after.tabs["tab-a"].title, "tab 名");
        assert_eq!(after.title, "我的名字", "User 标题遮蔽行级标题");
        assert_eq!(
            after.updated_at, before.updated_at,
            "行级运行状态未变不得刷新 updated_at（authoritative={authoritative}）"
        );
    }
}

// ── 多 tab：行终态守卫 / 非终态信号 / 输入 / 持久化 / 全局不变量 ──────────

/// PTY 终止信号在 tabs 模式清空 tabs/active、落对应行终态并置 `line_ended`；
/// 迟到的 tab 族事件与权威事件全部被吸收。
#[test]
fn terminal_signal_in_tabs_mode_clears_tabs_and_ends_line() {
    for (signal, expected_state) in [
        (Signal::Exited, SessionState::Stopped),
        (Signal::Failed, SessionState::Failed),
        (Signal::Stopped, SessionState::Stopped),
        (Signal::Closed, SessionState::Stopped),
    ] {
        let (registry, _store) = registry();
        registry.register(opencode_terminal("t1", "/proj"));
        assert!(registry.report_tab_event(
            "t1",
            "tab-a",
            TabEventKind::Viewed,
            Some((TitleSource::Native, "A title"))
        ));
        assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));

        assert!(registry.apply("t1", signal), "{signal:?} 必须报告变化");
        let entry = registry.entry("t1").unwrap();
        assert!(entry.tabs.is_empty(), "{signal:?} 清空 tabs");
        assert!(entry.active_tab.is_none());
        assert!(entry.line_ended, "{signal:?} 置 line_ended");
        assert_eq!(entry.state, expected_state, "{signal:?} 落行终态");
        assert_eq!(
            entry.native_session_id.as_deref(),
            Some("tab-a"),
            "保留恢复目标"
        );
        assert_eq!(entry.title, "A title", "保留展示标题");
        assert_eq!(entry.title_source, TitleSource::Native);
        assert!(entry.has_user_input);

        let version = registry.version();
        assert!(!registry.report_tab_event("t1", "late", TabEventKind::Viewed, None));
        assert!(!registry.report_tab_event(
            "t1",
            "late",
            TabEventKind::Renamed,
            Some((TitleSource::Native, "late title"))
        ));
        assert!(!registry.report_tab_event("t1", "late", TabEventKind::Deleted, None));
        assert!(!registry.report_authoritative_tab("t1", "late", None, Signal::TurnStarted));
        assert!(!registry.report_user_input("t1", "ls"));
        assert!(!registry.apply("t1", Signal::TurnStarted));
        assert_eq!(registry.version(), version, "迟到事件不得 bump");
        assert_eq!(registry.entry("t1").unwrap().state, expected_state);
    }
}

/// 单会话行在 PTY 终止后也不再被迟到的 tab 族事件复活。
#[test]
fn pt_exit_guard_ignores_late_tab_events_for_single_session_rows() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    registry.record_native_session_id("t1", "old-tab", ReportAuthority::Authoritative);
    assert!(registry.report_authoritative("t1", None, Signal::TurnStarted));
    assert!(registry.apply("t1", Signal::Stopped));

    let version = registry.version();
    assert!(!registry.report_tab_event("t1", "late-tab", TabEventKind::Viewed, None));
    assert!(!registry.report_tab_event(
        "t1",
        "late-tab",
        TabEventKind::Renamed,
        Some((TitleSource::Native, "late"))
    ));
    let entry = registry.entry("t1").unwrap();
    assert!(!entry.has_tabs(), "终态行不进入 tab 模式");
    assert_eq!(entry.state, SessionState::Stopped);
    assert_eq!(entry.native_session_id.as_deref(), Some("old-tab"));
    assert_eq!(registry.version(), version);
}

/// tabs 模式下 `apply` 只能做 PTY 终止转移：非终态行级信号全部忽略。
#[test]
fn non_terminal_row_signals_are_ignored_in_tabs_mode() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));

    let version = registry.version();
    assert!(!registry.apply("t1", Signal::TurnFinished));
    assert!(!registry.apply("t1", Signal::TurnStarted));
    assert!(!registry.apply("t1", Signal::ApprovalRequested));
    assert!(!registry.apply_activity("t1"));
    assert!(!registry.revoke_activity("t1"));
    assert_eq!(registry.version(), version);

    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.state, SessionState::Running);
    assert_eq!(entry.turn, 0, "行级轮次冻结");
    assert!(entry.observations.is_empty(), "行级观察冻结为空");
    assert_eq!(entry.tabs["tab-a"].state, SessionState::Running);
    assert_eq!(entry.tabs["tab-a"].turn, 1, "tab 内证据继续正常记账");
    assert_eq!(entry.tabs["tab-a"].observations.len(), 1);
}

/// tabs 模式下 `report_user_input` / `mark_entry_user_activity` 只置位可见性，
/// 不碰行级状态 / 轮次 / 观察。
#[test]
fn report_user_input_in_tabs_mode_only_sets_user_input() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert!(registry.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None));
    assert!(!registry.entry("t1").unwrap().has_user_input);

    assert!(registry.report_user_input("t1", "ls"));
    let entry = registry.entry("t1").unwrap();
    assert!(entry.has_user_input);
    assert_eq!(entry.state, SessionState::Unverified, "不重仲裁行级状态");
    assert_eq!(entry.turn, 0, "不翻行级轮次");
    assert!(entry.observations.is_empty());
    assert_eq!(entry.title, "", "tab 模式标题由投影唯一写入");
    assert_eq!(entry.title_source, TitleSource::Placeholder);

    let version = registry.version();
    assert!(!registry.report_user_input("t1", "ls again"));
    assert_eq!(registry.version(), version, "已置位不重复 bump");

    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    assert!(!registry.report_user_input("t1", "next"));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.state, SessionState::Running);
    assert_eq!(entry.tabs["tab-a"].state, SessionState::Running);
    assert_eq!(entry.tabs["tab-a"].observations.len(), 1);
    assert_eq!(entry.turn, 0);
    assert!(entry.observations.is_empty());

    // 直接调用内部入口也必须带 tab 守卫。
    let mut snapshot = registry.entry("t1").unwrap();
    snapshot.has_user_input = false;
    snapshot.turn = 7;
    snapshot.state = SessionState::Ready;
    snapshot.observations.clear();
    assert!(mark_entry_user_activity(&mut snapshot));
    assert!(snapshot.has_user_input);
    assert_eq!(
        snapshot.turn, 7,
        "tabs 模式 mark_entry_user_activity 不翻轮"
    );
    assert_eq!(snapshot.state, SessionState::Ready);
    assert!(snapshot.observations.is_empty());
    assert!(!mark_entry_user_activity(&mut snapshot));
}

/// 进入 tabs 模式后 `record_native_session_id` 被拒绝（行身份由 active tab 投影维护）。
#[test]
fn record_native_session_id_is_rejected_in_tab_mode() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert_eq!(
        registry.record_native_session_id("t1", "tab-a", ReportAuthority::Authoritative),
        NativeIdOutcome::Recorded
    );
    assert!(registry.report_tab_event("t1", "tab-b", TabEventKind::Viewed, None));

    let version = registry.version();
    assert_eq!(
        registry.record_native_session_id("t1", "other", ReportAuthority::Authoritative),
        NativeIdOutcome::Rejected
    );
    assert_eq!(
        registry.record_native_session_id("t1", "tab-b", ReportAuthority::Authoritative),
        NativeIdOutcome::Rejected
    );
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.native_session_id.as_deref(), Some("tab-b"));
    assert_eq!(entry.tabs.len(), 2);
    assert_eq!(registry.version(), version);
}

/// 没有 tab 族事件时旧单会话路径（含换会话改绑）完全不经过 tab 逻辑。
#[test]
fn single_session_path_never_enters_tab_mode_without_tab_events() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    assert_eq!(
        registry.record_native_session_id("t1", "old", ReportAuthority::Authoritative),
        NativeIdOutcome::Recorded
    );
    assert!(registry.report_authoritative("t1", None, Signal::TurnStarted));
    assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
    assert!(registry.set_title("t1", TitleSource::Native, "旧会话"));
    assert!(!registry.entry("t1").unwrap().has_tabs());

    assert_eq!(
        registry.record_native_session_id("t1", "fresh", ReportAuthority::Authoritative),
        NativeIdOutcome::Rebound
    );
    let entry = registry.entry("t1").unwrap();
    assert!(!entry.has_tabs());
    assert_eq!(entry.native_session_id.as_deref(), Some("fresh"));
    assert_eq!(entry.title, "");
    assert_eq!(entry.title_source, TitleSource::Placeholder);
}

/// 持久化投影只落 active tab 的 native id 与行级展示；恢复不重建 tabs。
#[test]
fn persistence_projects_active_tab_and_restore_never_creates_tabs() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj").with_user_input(true));
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "A title"))
    ));
    assert!(registry.report_authoritative_tab("t1", "tab-a", None, Signal::TurnStarted));
    assert!(registry.report_tab_event(
        "t1",
        "tab-b",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "B title"))
    ));
    assert!(registry.report_authoritative_tab("t1", "tab-b", None, Signal::TurnFinished));

    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.state, SessionState::Running);
    let cursor = ResumeCursor::from_entry(&entry).expect("listed entry");
    assert_eq!(cursor.native_session_id.as_deref(), Some("tab-b"));
    assert_eq!(cursor.title, "B title");
    assert_eq!(cursor.title_source, PersistedTitleSource::Native);
    assert_eq!(cursor.status, SessionStatus::from(entry.state));
    assert_eq!(cursor.turn_count, 1);

    let restored = cursor.into_entry().expect("restorable");
    assert!(!restored.has_tabs());
    assert!(restored.tabs.is_empty());
    assert!(restored.active_tab.is_none());
    assert_eq!(restored.state, SessionState::Stopped);
    assert_eq!(restored.native_session_id.as_deref(), Some("tab-b"));
    assert_eq!(restored.title, "B title");
}

/// `adopt` 只继承行级身份（标题 / 可见性 / native id），不继承 tabs。
#[test]
fn adopt_does_not_inherit_tabs() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("old", "/proj").with_user_input(true));
    assert!(registry.report_tab_event(
        "old",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "Old title"))
    ));
    assert!(registry.report_authoritative_tab("old", "tab-a", None, Signal::Failed));
    assert!(!registry.entry("old").unwrap().line_ended);
    assert!(registry.entry("old").unwrap().has_tabs());

    registry.register(opencode_terminal("new", "/proj"));
    assert!(registry.adopt("old", "new"));
    let adopted = registry.entry("new").unwrap();
    assert!(!adopted.has_tabs(), "adopt 不继承 tabs");
    assert!(adopted.tabs.is_empty());
    assert!(adopted.active_tab.is_none());
    assert_eq!(adopted.title, "Old title");
    assert_eq!(adopted.title_source, TitleSource::Native);
    assert!(adopted.has_user_input);
    assert_eq!(adopted.native_session_id.as_deref(), Some("tab-a"));
    assert!(registry.entry("old").is_none());
}

fn assert_tab_invariants(entry: &SessionEntry, step: usize) {
    use crate::live_sessions::evidence::{aggregate_states, arbitrate};

    assert_eq!(
        entry.has_tabs(),
        entry.active_tab.is_some(),
        "第 {step} 步：has_tabs() 必须等价于 active_tab.is_some()"
    );
    assert_eq!(
        entry.title_source == TitleSource::Placeholder,
        entry.title.is_empty(),
        "第 {step} 步：Placeholder 必须等价于空标题"
    );
    if entry.has_tabs() {
        let active = entry.active_tab.as_deref().expect("active");
        assert!(
            entry.tabs.contains_key(active),
            "第 {step} 步：active tab 必须在 tabs 集合中"
        );
        let expected = aggregate_states(entry.tabs.values().map(|tab| tab.state))
            .unwrap_or(SessionState::Unverified);
        assert_eq!(
            entry.state, expected,
            "第 {step} 步：行级状态必须等于 tab 聚合"
        );
        for (id, tab) in &entry.tabs {
            let tab_expected =
                arbitrate(&tab.observations, tab.turn).unwrap_or(SessionState::Unverified);
            assert_eq!(
                tab.state, tab_expected,
                "第 {step} 步：tab {id} 必须等于仲裁结果"
            );
            assert_eq!(tab.native_session_id, *id);
        }
    } else {
        let expected =
            arbitrate(&entry.observations, entry.turn).unwrap_or(SessionState::Unverified);
        assert_eq!(
            entry.state, expected,
            "第 {step} 步：单会话行级状态必须等于仲裁结果"
        );
    }
}

/// 全局不变量：任意 tab 操作序列之后，行级 / tab 级状态都与仲裁 / 聚合一致。
#[test]
fn tab_invariants_hold_across_all_tab_operations() {
    let (registry, _store) = registry();
    registry.register(opencode_terminal("t1", "/proj"));
    type Step = Box<dyn Fn(&Registry)>;
    let steps: Vec<Step> = vec![
        Box::new(|r| {
            assert_eq!(
                r.record_native_session_id("t1", "tab-a", ReportAuthority::Authoritative),
                NativeIdOutcome::Recorded
            );
        }),
        Box::new(|r| {
            r.report_authoritative(
                "t1",
                Some((TitleSource::Native, "A title")),
                Signal::TurnStarted,
            );
        }),
        Box::new(|r| {
            r.report_tab_event("t1", "tab-b", TabEventKind::Viewed, None);
        }),
        Box::new(|r| {
            r.report_tab_event(
                "t1",
                "tab-b",
                TabEventKind::Renamed,
                Some((TitleSource::Native, "B title")),
            );
        }),
        Box::new(|r| {
            r.report_authoritative_tab("t1", "tab-b", None, Signal::TurnStarted);
        }),
        Box::new(|r| {
            r.report_authoritative_tab("t1", "tab-b", None, Signal::TurnFinished);
        }),
        Box::new(|r| {
            r.report_authoritative_tab("t1", "tab-a", None, Signal::ApprovalRequested);
        }),
        Box::new(|r| {
            r.report_tab_event("t1", "tab-a", TabEventKind::Viewed, None);
        }),
        Box::new(|r| {
            r.report_tab_event("t1", "tab-a", TabEventKind::Deleted, None);
        }),
        Box::new(|r| {
            r.report_authoritative_tab("t1", "tab-b", None, Signal::TurnStarted);
        }),
        Box::new(|r| {
            r.report_authoritative_tab("t1", "tab-b", None, Signal::TurnFinished);
        }),
        Box::new(|r| {
            r.report_user_input("t1", "next");
        }),
        Box::new(|r| {
            r.apply("t1", Signal::TurnStarted);
        }),
        Box::new(|r| {
            r.set_title("t1", TitleSource::Prompt, "should be ignored");
        }),
        Box::new(|r| {
            r.report_tab_event("t1", "tab-b", TabEventKind::Deleted, None);
        }),
        Box::new(|r| {
            r.report_tab_event(
                "t1",
                "tab-c",
                TabEventKind::Viewed,
                Some((TitleSource::Native, "C title")),
            );
        }),
        Box::new(|r| {
            r.apply("t1", Signal::Exited);
        }),
    ];

    for (index, step) in steps.iter().enumerate() {
        step(&registry);
        let entry = registry.entry("t1").expect("entry");
        assert_tab_invariants(&entry, index);
        if index == steps.len() - 1 {
            assert!(entry.line_ended);
            assert!(entry.tabs.is_empty());
            assert_eq!(entry.state, SessionState::Stopped);
        }
    }
}

#[test]
fn set_title_for_native_updates_the_matching_live_row_only() {
    let (registry, _) = registry();
    let mut row = terminal_entry("t1", "/proj");
    row.agent_id = Some("codex".into());
    row.native_session_id = Some("native-1".into());
    row.title.clear();
    row.title_source = TitleSource::Placeholder;
    registry.register(row);

    assert!(registry.set_title_for_native(
        "codex",
        "native-1",
        TitleSource::Native,
        "修复登录竞态"
    ));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "修复登录竞态");
    assert_eq!(entry.title_source, TitleSource::Native);

    assert!(!registry.set_title_for_native("pi", "native-1", TitleSource::Native, "不该命中"));
    assert_eq!(registry.entry("t1").unwrap().title, "修复登录竞态");

    registry.set_title("t1", TitleSource::User, "我的会话");
    assert!(!registry.set_title_for_native("codex", "native-1", TitleSource::Native, "弱来源"));
    assert_eq!(registry.entry("t1").unwrap().title, "我的会话");
}

#[test]
fn resolve_hook_session_matches_unique_live_terminal_ignoring_stopped_rows() {
    let (registry, _) = registry();
    let mut live = new_agent_terminal("live", "/proj");
    live.agent_id = Some("codex".into());
    registry.register(live);

    let mut old = terminal_entry("old", "/proj");
    old.agent_id = Some("codex".into());
    old.state = SessionState::Stopped;
    registry.register(old);

    assert_eq!(
        registry
            .resolve_hook_session("codex", "native-1", Some("/proj"))
            .as_deref(),
        Some("live")
    );
    assert_eq!(
        registry.resolve_hook_session("codex", "native-1", Some("/other")),
        None
    );
}

#[test]
fn resolve_hook_session_uses_latest_user_input_to_break_ambiguity() {
    let (registry, _) = registry();
    for id in ["a", "b"] {
        let mut entry = new_agent_terminal(id, "/proj");
        entry.agent_id = Some("codex".into());
        registry.register(entry);
    }
    assert_eq!(
        registry.resolve_hook_session("codex", "native-1", Some("/proj")),
        None
    );

    assert!(registry.report_terminal_input("a", "first prompt"));
    assert!(registry.report_terminal_input("b", "second prompt"));
    assert_eq!(
        registry
            .resolve_hook_session("codex", "native-1", Some("/proj"))
            .as_deref(),
        Some("b")
    );

    assert_eq!(
        registry.record_native_session_id("b", "native-1", ReportAuthority::Authoritative),
        NativeIdOutcome::Recorded
    );
    assert_eq!(
        registry
            .resolve_hook_session("codex", "native-1", Some("/elsewhere"))
            .as_deref(),
        Some("b"),
        "bound native id routes exactly even with a different cwd"
    );
    assert_eq!(
        registry
            .resolve_hook_session("codex", "native-1", None)
            .as_deref(),
        Some("b"),
        "bound native id routes exactly even without cwd"
    );
}

#[test]
fn set_title_for_native_ignores_ended_rows() {
    let (registry, _) = registry();
    let mut row = terminal_entry("ended", "/proj");
    row.agent_id = Some("codex".into());
    row.native_session_id = Some("native-1".into());
    row.state = SessionState::Stopped;
    registry.register(row);

    assert!(!registry.set_title_for_native("codex", "native-1", TitleSource::Native, "迟到标题"));
    assert_eq!(registry.entry("ended").unwrap().title, "");
}

#[test]
fn set_title_for_native_keeps_user_title_on_row_in_tab_mode() {
    let (registry, _) = registry();
    let mut row = terminal_entry("t1", "/proj");
    row.agent_id = Some("codex".into());
    registry.register(row);
    assert!(registry.report_tab_event(
        "t1",
        "tab-a",
        TabEventKind::Viewed,
        Some((TitleSource::Native, "原始标题"))
    ));

    assert!(registry.set_title_for_native("codex", "tab-a", TitleSource::User, "我的会话"));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.title, "我的会话");
    assert_eq!(entry.title_source, TitleSource::User);
    assert_eq!(
        entry.tabs.get("tab-a").unwrap().title_source,
        TitleSource::Native,
        "User 标题属于行，不得写入 tab"
    );
}

#[test]
fn set_title_for_native_does_not_refresh_tab_activity() {
    let (registry, _) = registry();
    let mut row = terminal_entry("t1", "/proj");
    row.agent_id = Some("codex".into());
    row.native_session_id = Some("tab-a".into());
    row.active_tab = Some("tab-a".into());
    row.tabs.insert(
        "tab-a".into(),
        crate::live_sessions::entry::TabState {
            native_session_id: "tab-a".into(),
            state: SessionState::Running,
            title: "原始标题".into(),
            title_source: TitleSource::Native,
            turn: 0,
            observations: Vec::new(),
            last_activity_at: chrono::DateTime::from_timestamp(1_600_000_000, 0).unwrap(),
        },
    );
    registry.register(row);

    assert!(registry.set_title_for_native("codex", "tab-a", TitleSource::Native, "扫描新标题"));
    let entry = registry.entry("t1").unwrap();
    assert_eq!(entry.tabs.get("tab-a").unwrap().title, "扫描新标题");
    assert_eq!(
        entry.tabs.get("tab-a").unwrap().last_activity_at,
        chrono::DateTime::from_timestamp(1_600_000_000, 0).unwrap(),
        "扫描标题回调不是用户活动，不得刷新 tab 活动时间"
    );
}
