use super::*;
use crate::agent::team::fixtures::{fixture_member, fixture_task as task, fixture_team};
use crate::agent::team::store::TeamStore;
use crate::agent::team::types::{
    Artifact, ArtifactKind, DoneVerification, MemberRole, MemberSignal, MemberState, RolePreset,
    TaskRef, Team, TeamMember, TeamState, TeamTaskState, Workspace,
};
use crate::common::error::AppError;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Barrier};

const TEAM: &str = "tm_1";
const LEAD: &str = "lead@tm_1";
const W1: &str = "w1@tm_1";
const W2: &str = "w2@tm_1";

/// 夹具路径一律由 `CARGO_MANIFEST_DIR` 推导（红线 13）。
fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn team(id: &str) -> Team {
    fixture_team(id)
}

fn member(id: &str, name: &str, role: MemberRole, team_id: &str) -> TeamMember {
    TeamMember {
        name: name.into(),
        role,
        ..fixture_member(id, team_id)
    }
}

/// 角色库：save → list（稳定序）→ resolve；同名校 = 编辑。
#[test]
fn roles_save_list_and_resolve_through_the_manager() {
    let manager = seeded();
    for (name, created_at) in [("实现者", 2i64), ("研究员", 1i64)] {
        manager
            .save_role(RolePreset {
                name: name.into(),
                preamble: format!("{name} preamble."),
                cli_preference: None,
                approval_policy: None,
                default_workspace: None,
                created_at,
            })
            .unwrap();
    }
    // 稳定序：created_at 再 name（面板两次读到两个顺序会让 diff 变成噪音）。
    let names: Vec<String> = manager
        .list_roles()
        .iter()
        .map(|r| r.name.clone())
        .collect();
    assert_eq!(names, vec!["研究员", "实现者"]);

    let resolved = manager.resolve_role("研究员").unwrap();
    assert_eq!(resolved.preamble, "研究员 preamble.");

    // 同名 = 编辑（列表长度不变）。
    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "Edited.".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        })
        .unwrap();
    assert_eq!(manager.list_roles().len(), 2);
    assert_eq!(manager.resolve_role("研究员").unwrap().preamble, "Edited.");
}

/// 校验在**保存时**拒绝：空名 / 空正文 / 超长正文 / 控制字符（persona 会进 argv）。
#[test]
fn a_role_that_fails_validation_is_refused_at_save() {
    let manager = seeded();
    let base = |name: &str, preamble: &str| RolePreset {
        name: name.into(),
        preamble: preamble.into(),
        cli_preference: None,
        approval_policy: None,
        default_workspace: None,
        created_at: 1,
    };
    for role in [
        base("", "p"),
        base(
            "研
究员",
            "p",
        ),
        base("研究员", ""),
        base(
            "研究员",
            &"x".repeat(crate::agent::team::identity::MAX_PERSONA_CHARS + 1),
        ),
        base(
            "研究员",
            "p
Q",
        ),
    ] {
        let err = manager.save_role(role).unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    }
    assert!(manager.list_roles().is_empty(), "被拒的保存不得落库");
}

/// 删除未知角色 ⇒ `NotFound`（不合成假成功）；删掉后 resolve 也 NotFound。
#[test]
fn deleting_an_unknown_role_is_not_found() {
    let manager = seeded();
    let err = manager.delete_role("研究员").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");

    manager
        .save_role(RolePreset {
            name: "研究员".into(),
            preamble: "R".into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        })
        .unwrap();
    manager.delete_role("研究员").unwrap();
    assert!(manager.resolve_role("研究员").is_err());
}

fn seeded() -> TeamManager {
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    manager.create_team(team(TEAM)).unwrap();
    manager
        .add_member(member(LEAD, "lead", MemberRole::Lead, TEAM))
        .unwrap();
    manager
        .add_member(member(W1, "w1", MemberRole::Worker, TEAM))
        .unwrap();
    manager
        .add_member(member(W2, "w2", MemberRole::Worker, TEAM))
        .unwrap();
    manager
}

/// 不变量 1（AC）：两个线程同时抢同一个任务，**恰好一个**成功。
///
/// 用真实线程 + `Barrier` 而不是顺序调用：顺序调用只能证明「第二次被拒」，
/// 证明不了「读-判-写」不是两段（真正的竞态窗口在中间）。
#[test]
fn exactly_one_of_two_concurrent_claims_wins() {
    let manager = Arc::new(seeded());
    manager.create_task(task("t1")).unwrap();

    let barrier = Arc::new(Barrier::new(2));
    let handles: Vec<_> = [W1, W2]
        .into_iter()
        .map(|member_id| {
            let manager = Arc::clone(&manager);
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                manager
                    .claim_task(&TaskRef::new(TEAM, "t1"), member_id, 1_000)
                    .map(|task| task.owner.unwrap_or_default())
            })
        })
        .collect();

    let outcomes: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    let winners: Vec<&String> = outcomes.iter().filter_map(|o| o.as_ref().ok()).collect();

    assert_eq!(winners.len(), 1, "exactly one claim must win: {outcomes:?}");
    assert_eq!(outcomes.iter().filter(|o| o.is_err()).count(), 1);

    // 库里那一行的 owner 必须就是赢家（不变量 1：有且只有一个 owner）。
    let persisted = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
    assert_eq!(persisted.owner.as_deref(), Some(winners[0].as_str()));
    assert_eq!(persisted.state, TeamTaskState::Claimed);
}

/// 唤醒契约：**写路径**抬代数并唤醒等待者，**读路径**什么都不动。
///
/// 保护的不变量（`team_wait` 的正确性全押在这三条上）：
///
/// 1. 读路径不置位 —— 否则什么都没变也会惊动所有等待者（长轮次等待里的空转）；
/// 2. 写路径在**释放锁之后**才唤醒 —— 持锁 notify 会让被唤醒者立刻去抢同一把锁；
/// 3. 顺序是「先置位、后 notify」—— 唤醒者读到的代数因此保证是**新**的，不会被
///    `wait::wait` 的二次比对误判成「没变过」而重新进入 await（唤醒被吞）。
///
/// `enable()` 是同步注册：只创建 `notified()` 而不 poll 不算注册，那一刻的
/// `notify_waiters()` 会被丢弃（同 `pi_rpc::annotate` 的坑）。
#[tokio::test]
async fn write_paths_bump_the_epoch_and_read_paths_do_not() {
    let manager = Arc::new(seeded());
    let wake = manager.wake_handle();
    let before = manager.epoch();

    let notified = wake.notifier().notified();
    tokio::pin!(notified);
    let _ = notified.as_mut().enable();

    // 读路径：代数必须纹丝不动。
    assert_eq!(manager.team(TEAM).unwrap().id, TEAM);
    let _ = manager.tasks(TEAM);
    let _ = manager.member(W1);
    assert_eq!(manager.epoch(), before, "读路径不得改动代数");

    // 写路径：另一个线程改状态，等待者必须被叫醒。
    let writer = {
        let manager = Arc::clone(&manager);
        std::thread::spawn(move || manager.create_task(task("t1")).unwrap())
    };
    notified.as_mut().await;
    writer.join().unwrap();

    assert!(
        manager.epoch() > before,
        "写路径必须抬高代数（否则 wait 的二次比对会误判「没变过」）"
    );
    // 又一次写：认领也要抬。
    let after_create = manager.epoch();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    assert!(manager.epoch() > after_create, "认领也是写路径");
}

/// 失效脉冲：**一次写 → 恰好一次脉冲**，且 `rev` 严格递增。
///
/// 「恰好一次」与「递增」是两个独立的失败模式：
/// - 少了 → 前端面板停在旧快照上（用户看到的是没有变化的旧数据，比崩溃更难发现）；
/// - 多了 → 每次写都白拉一次全量快照（脉冲退化成轮询）；
/// - 不递增 → 去重逻辑把新变化当旧事件丢掉。
///
/// 这条测试保护的是**守卫挂钩的结构事实**（`WriteGuard::drop`）：任何写路径都发脉冲，
/// 包括 `?` 早退的失败路径。
#[test]
fn a_write_emits_exactly_one_pulse_with_a_strictly_increasing_revision() {
    use crate::agent::team::fixtures::RecordingNotifier;

    let manager = seeded();
    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    assert!(recorder.pulses().is_empty(), "设置端口本身不是写路径");

    manager.create_task(task("t1")).unwrap();
    assert_eq!(recorder.pulses().len(), 1, "一次写恰好一次脉冲");
    let after_create = manager.epoch();
    assert_eq!(recorder.pulses()[0], after_create, "rev = 写之后的代数");

    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    assert_eq!(recorder.pulses().len(), 2, "认领也是一次写");
    assert!(
        recorder.pulses()[1] > recorder.pulses()[0],
        "rev 必须严格递增（否则前端去重会把新变化当旧事件丢掉）: {:?}",
        recorder.pulses()
    );
    assert_eq!(recorder.pulses()[1], manager.epoch());
}

/// 读路径**零脉冲**：`team_snapshot` / `team_status` 会被前端反复调用，任何一次多余的
/// 脉冲都会立刻引发下一轮全量拉取 —— 自我维持的拉取风暴。
#[test]
fn read_paths_emit_no_pulses_and_leave_the_revision_alone() {
    use crate::agent::team::fixtures::RecordingNotifier;

    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    let before = manager.epoch();

    assert_eq!(manager.team(TEAM).unwrap().id, TEAM);
    let _ = manager.tasks(TEAM);
    let _ = manager.task(&TaskRef::new(TEAM, "t1"));
    let _ = manager.member(W1);
    let _ = manager.member_with_verification(W1);
    let _ = manager.verification(W1);

    assert!(recorder.pulses().is_empty(), "读路径不得发脉冲");
    assert_eq!(manager.epoch(), before, "读路径不得改动代数");
}

/// 未设置端口时写路径照常工作（静默不发）：启动期 hydrate 与无前端的测试态都走这条路。
///
/// 反向断言同样重要：**设置端口之后**同一条写路径必须开始发脉冲 —— 否则「晚绑定」
/// 会退化成「永不绑定」（`RwLock<Option<..>>` 写进去了却没人读）。
#[test]
fn writes_without_a_notifier_are_silent_and_never_panic() {
    use crate::agent::team::fixtures::RecordingNotifier;

    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            None,
            None,
            2_000,
        )
        .unwrap();
    assert_eq!(recorder.pulses().len(), 1, "晚绑定必须立刻生效");
}

/// 不变量 1：顺序第二次认领必须被拒（任务已有 owner）。
#[test]
fn second_sequential_claim_is_rejected() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_001)
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager
            .task(&TaskRef::new(TEAM, "t1"))
            .unwrap()
            .owner
            .as_deref(),
        Some(W1)
    );
}

/// 指派闸门（R3 / AC4）：**有 assignee 时只有被指派者能认领**。
///
/// 两条断言分别锁住两半：别人抢 ⇒ `Conflict`（且文案点名被指派者 + 下一步动作），
/// 被指派者自己抢 ⇒ 成功且 `owner` 落成它。
///
/// 闸门的地位是「缩小候选集」，不是「自动认领」：认领仍要真调用 `claim_task`，
/// 所以才会写下 `owner` / `claimed_at` 并开始算租约。
#[test]
fn an_assigned_task_can_only_be_claimed_by_its_assignee() {
    let manager = seeded();
    let mut assigned = task("t1");
    assigned.assignee = Some(W1.into());
    manager.create_task(assigned).unwrap();

    // ① 别人抢 → Conflict（等一等/换个人就好，与 target_blocked 同一类判据）。
    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_000)
        .unwrap_err();
    let AppError::Conflict(message) = &err else {
        panic!("被指派给别人的任务必须 Conflict，实际 {err:?}");
    };
    assert!(message.contains(W1), "必须点名被指派者：{message}");
    assert!(
        message.contains("assignee"),
        "必须指出下一步（让队长改派），否则模型只能反复试探：{message}"
    );
    // 被拒的认领不得留下任何执行痕迹。
    let after = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
    assert_eq!(after.owner, None);
    assert_eq!(after.state, TeamTaskState::Pending);
    assert_eq!(after.claimed_at, None);

    // ② 被指派者自己抢 → 成功，owner / state / claimed_at 一并落位。
    let claimed = manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    assert_eq!(claimed.owner.as_deref(), Some(W1));
    assert_eq!(claimed.state, TeamTaskState::Claimed);
    assert_eq!(claimed.claimed_at, Some(1_000));
    assert_eq!(
        claimed.assignee.as_deref(),
        Some(W1),
        "指派是历史事实，认领不改它"
    );
}

/// 回归（R3 / AC4）：**未指派**任务保持「谁先到谁得」。
///
/// 这条不是闸门的正面用例，而是「闸门没有把 `None` 当成拒绝理由」的反证：
/// 漏了 `Some`/`None` 的区分会让老任务（v24 之前全是 `None`）再也没人能认领。
#[test]
fn an_unassigned_task_can_still_be_claimed_by_any_member() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();

    let claimed = manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_000)
        .unwrap();
    assert_eq!(claimed.owner.as_deref(), Some(W2));
    assert_eq!(claimed.state, TeamTaskState::Claimed);
}

/// 不变量 3：依赖未 `done` 时不可认领。
#[test]
fn claim_rejected_when_dependency_is_not_done() {
    let manager = seeded();
    let mut blocked = task("t2");
    blocked.depends_on = vec!["t1".into()];
    manager.create_task(task("t1")).unwrap();
    manager.create_task(blocked).unwrap();

    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t2")).unwrap().state,
        TeamTaskState::Pending
    );
}

/// 不变量 3（正例）：依赖 `done` 之后可以认领。
#[test]
fn claim_allowed_once_dependency_is_done() {
    let manager = seeded();
    let mut blocked = task("t2");
    blocked.depends_on = vec!["t1".into()];
    manager.create_task(task("t1")).unwrap();
    manager.create_task(blocked).unwrap();

    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W2, 1_200)
        .unwrap();

    assert_eq!(
        manager
            .task(&TaskRef::new(TEAM, "t2"))
            .unwrap()
            .owner
            .as_deref(),
        Some(W2)
    );
}

/// 不变量 3：依赖指向不存在的任务时必须拒绝，而不是「当作已完成」。
#[test]
fn claim_rejected_when_dependency_is_missing() {
    let manager = seeded();
    let mut blocked = task("t2");
    blocked.depends_on = vec!["nope".into()];
    manager.create_task(blocked).unwrap();

    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
        .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}

/// 跨队认领必须被拒：任务与成员不同队时 owner 关系毫无意义。
#[test]
fn cross_team_claim_is_rejected() {
    let manager = seeded();
    manager.create_team(team("tm_2")).unwrap();
    manager
        .add_member(member("w9@tm_2", "w9", MemberRole::Worker, "tm_2"))
        .unwrap();
    manager.create_task(task("t1")).unwrap();

    let err = manager
        .claim_task(&TaskRef::new(TEAM, "t1"), "w9@tm_2", 1_000)
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
}

/// 不变量 2：`done` 只能由 owner 触达 —— 别人（哪怕同队的另一个成员）不行。
#[test]
fn done_is_reachable_only_by_the_owner() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let err = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W2,
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_ne!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );

    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some("ok"),
            None,
            1_200,
        )
        .unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );
}

/// 不变量 2：队长 `force_done` 是**唯一**的越权路径，且必须留审计。
#[test]
fn force_done_by_lead_records_an_audit_row() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let done = manager
        .force_done(&TaskRef::new(TEAM, "t1"), LEAD, "stuck", 1_100)
        .unwrap();
    assert_eq!(done.state, TeamTaskState::Done);

    let events = manager.events(TEAM).unwrap();
    let audit = events
        .iter()
        .find(|e| e.kind == EVENT_FORCE_DONE)
        .expect("force_done must leave an audit row");
    assert_eq!(audit.actor, LEAD);
    assert_eq!(audit.subject.as_deref(), Some("t1"));
    assert!(audit
        .detail
        .as_deref()
        .unwrap_or_default()
        .contains("reason=stuck"));
}

/// 不变量 2 / 授权矩阵（design §3.2）：成员不得冒用队长的 `force_done`。
#[test]
fn force_done_by_a_worker_is_rejected() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let err = manager
        .force_done(&TaskRef::new(TEAM, "t1"), W2, "mine now", 1_100)
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );
}

/// `done` / `failed` / `blocked` 是吸收态：不能被重新打开（否则「完成」可被撤销）。
#[test]
fn terminal_tasks_cannot_be_reopened() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap();

    let err = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            None,
            None,
            1_200,
        )
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );
}

/// 不变量 5：`state != pending` 后 `workspace` 不可变（改指向会让产物落在错的地方）。
#[test]
fn workspace_is_immutable_once_claimed() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let err = manager
        .set_task_workspace(
            &TaskRef::new(TEAM, "t1"),
            Workspace::Worktree {
                path: root().join("wt"),
            },
            W1,
        )
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().workspace,
        Workspace::Shared
    );
}

/// 不变量 5（正例）：`pending` 时可以指定工作区。
#[test]
fn workspace_is_mutable_while_pending() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    let target = Workspace::Worktree {
        path: root().join("wt"),
    };
    manager
        .set_task_workspace(&TaskRef::new(TEAM, "t1"), target.clone(), LEAD)
        .unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().workspace,
        target
    );
}

/// 不变量 4：回收 3 次之后第 4 次过期必须冻结成 `blocked`，
/// 且**不再**被任何后续回收触碰（防无限重试）。
#[test]
fn reclaim_over_limit_blocks_the_task_for_good() {
    let manager = seeded();
    let mut t = task("t1");
    t.reclaim_count = 3;
    manager.create_task(t).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let reclaimed = manager.reclaim_expired(1_000 + 1_800_000).unwrap();
    assert_eq!(reclaimed, vec![TaskRef::new(TEAM, "t1")]);

    let frozen = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
    assert_eq!(frozen.state, TeamTaskState::Blocked);
    assert_eq!(frozen.owner, None);
    assert_eq!(frozen.reclaim_count, 4);

    // 再等一万年也不回收（不是 active 态）。
    assert!(manager
        .reclaim_expired(1_000 + 10_000_000_000)
        .unwrap()
        .is_empty());
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Blocked
    );
    assert!(manager
        .events(TEAM)
        .unwrap()
        .iter()
        .any(|e| e.kind == EVENT_BLOCKED));
}

// ═══════════════════════════════════════════════════════════════════
// retry_task（任务动作 R1-R3，2026-11-13 用户裁决）
// ═══════════════════════════════════════════════════════════════════

/// R1 / AC2：`failed → pending` 是一次**人工重试 = 新预算** —— owner / claimed_at
/// 清空、`reclaim_count` 归零，而 `summary` 与 `body`（交接内容）**保留**：
/// 重试的全部价值就是让下一个接手的人读到上一轮留下了什么。
#[test]
fn retry_puts_a_failed_task_back_to_pending_with_a_fresh_budget() {
    let manager = seeded();
    let mut t = task("t1");
    t.assignee = Some(W1.into());
    manager.create_task(t).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Failed,
            Some("blocked on X"),
            None,
            1_100,
        )
        .unwrap();

    let retried = manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
        .unwrap();

    assert_eq!(retried.state, TeamTaskState::Pending);
    assert_eq!(retried.owner, None);
    assert_eq!(retried.claimed_at, None);
    assert_eq!(retried.reclaim_count, 0);
    // 计划事实与交接内容都保留：assignee 不动、summary 不洗掉。
    assert_eq!(retried.assignee.as_deref(), Some(W1));
    assert_eq!(retried.summary.as_deref(), Some("blocked on X"));
    assert_eq!(retried.body, "body");
}

/// R1：`blocked`（回收超限的冻结态）也能被人工重试拉回 —— 那是它唯一的出路
/// （自动回收对它已永久关闭）。
#[test]
fn retry_also_frees_a_blocked_task() {
    let manager = seeded();
    let mut t = task("t1");
    t.reclaim_count = 3;
    manager.create_task(t).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager.reclaim_expired(1_000 + 1_800_000).unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Blocked
    );

    let retried = manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 2_800_000)
        .unwrap();
    assert_eq!(retried.state, TeamTaskState::Pending);
    assert_eq!(retried.reclaim_count, 0);
}

/// R1：`done` 是终态 —— 重开它等于撤销「完成」这一声明。正确动作是
/// **建新任务并声明依赖**，拒绝信息必须把这条路指出来。
#[test]
fn a_done_task_cannot_be_retried() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap();

    let err = manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    let message = format!("{err}");
    assert!(
        message.contains("task_create"),
        "done 的拒绝要给出可行动下一步（建新任务）：{message}"
    );
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );
}

/// R1：其余五个状态一律拒绝（穷尽；谁被重试成功说明状态门漏了）。
#[test]
fn retry_rejects_every_state_other_than_failed_and_blocked() {
    let mut seq = 0;
    for state in [
        TeamTaskState::Pending,
        TeamTaskState::Claimed,
        TeamTaskState::InProgress,
        TeamTaskState::AwaitingApproval,
        TeamTaskState::Proposed,
    ] {
        seq += 1;
        let id = format!("t{seq}");
        let manager = seeded();
        // 只有 pending / proposed 能作为初态落库（`create_task` 的判据）；
        // claimed / in_progress / awaiting_approval 走真实迁移到达。
        let mut t = task(&id);
        t.state = match state {
            TeamTaskState::Pending | TeamTaskState::Proposed => state,
            _ => TeamTaskState::Pending,
        };
        manager.create_task(t).unwrap();
        if matches!(
            state,
            TeamTaskState::Claimed | TeamTaskState::InProgress | TeamTaskState::AwaitingApproval
        ) {
            manager
                .claim_task(&TaskRef::new(TEAM, &id), W1, 1_000)
                .unwrap();
        }
        if matches!(
            state,
            TeamTaskState::InProgress | TeamTaskState::AwaitingApproval
        ) {
            manager
                .update_task(&TaskRef::new(TEAM, &id), W1, state, None, None, 1_100)
                .unwrap();
        }

        let err = manager
            .retry_task(&TaskRef::new(TEAM, &id), LEAD, None, 1_200)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{state:?}: {err:?}");
    }
}

/// 授权（design §3.2）：重试是**队长**的动作 —— 成员不得重试，状态原地不动。
#[test]
fn retry_by_a_worker_is_rejected() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Failed,
            None,
            None,
            1_100,
        )
        .unwrap();

    let err = manager
        .retry_task(&TaskRef::new(TEAM, "t1"), W2, None, 1_200)
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Failed
    );
}

/// AC3：审计行 `kind = retry`、actor、subject = 队内 task id、detail 带**原状态**
/// （面板的步骤轨迹靠它回答「这次重试是从哪来的」）。
#[test]
fn retry_records_an_audit_row_with_the_previous_state() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Failed,
            None,
            None,
            1_100,
        )
        .unwrap();

    manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
        .unwrap();

    let audit = manager
        .events(TEAM)
        .unwrap()
        .into_iter()
        .find(|e| e.kind == EVENT_RETRY)
        .expect("retry must leave an audit row");
    assert_eq!(audit.actor, LEAD);
    assert_eq!(audit.subject.as_deref(), Some("t1"));
    assert!(audit
        .detail
        .as_deref()
        .unwrap_or_default()
        .contains("Failed"));
}

/// R3：改派走 `task_retry` 的可选 `assignee` —— 校验与 `task_create` 同一条规则
/// （本队成员；尚未 spawn 的**计划成员** `name@{team}` 也合法）。别队 / 乱写 ⇒ 拒绝
/// 并列出花名册。
#[test]
fn retry_can_reassign_and_validates_the_assignee() {
    let manager = seeded();
    let mut t = task("t1");
    t.assignee = Some(W1.into());
    manager.create_task(t).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Failed,
            None,
            None,
            1_100,
        )
        .unwrap();

    let retried = manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, Some(W2), 1_200)
        .unwrap();
    assert_eq!(retried.assignee.as_deref(), Some(W2));

    // 重新失败（改派后的认领闸门要求 W2 来认领），再试「计划成员」分支。
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W2, 2_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W2,
            TeamTaskState::Failed,
            None,
            None,
            2_100,
        )
        .unwrap();
    let replanned = manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, Some("planned@tm_1"), 2_200)
        .unwrap();
    assert_eq!(replanned.assignee.as_deref(), Some("planned@tm_1"));

    // 别队成员 / 乱写 ⇒ 拒绝并列出本队花名册。用第二个失败任务承载：
    // 上面的 t1 已被合法改派回 `pending`，状态门会先拒绝（那是它自己的判据）。
    manager.create_task(task("t2")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 3_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t2"),
            W1,
            TeamTaskState::Failed,
            None,
            None,
            3_100,
        )
        .unwrap();

    let err = manager
        .retry_task(&TaskRef::new(TEAM, "t2"), LEAD, Some("w1@other"), 3_200)
        .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    assert!(
        format!("{err}").contains("w1@tm_1"),
        "拒绝信息应列出本队花名册：{err}"
    );

    // 连 `@` 都没有：InvalidInput（同一份判据的另一条腿）。
    let err = manager
        .retry_task(&TaskRef::new(TEAM, "t2"), LEAD, Some("nope"), 3_300)
        .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
}

// ═══════════════════════════════════════════════════════════════════
// 交接改引用制（R2-R3：summary 入口拒绝 / artifacts 可写 + 路径校验）
// ═══════════════════════════════════════════════════════════════════

/// 交接用例的夹具：团队根 = `team_root`，共享区根 = `share_root`（都在 tempdir 里，
/// 不碰真实 `~/.neeko`）。判据与生产同一份：`update_task` 的校验路径。
fn handoff_seeded(team_root: &Path, share_root: &Path) -> TeamManager {
    let manager = TeamManager::with_share_root(
        TeamStore::open_in_memory().unwrap(),
        share_root.to_path_buf(),
    );
    let mut team = fixture_team(TEAM);
    team.project_path = team_root.to_path_buf();
    manager.create_team(team).unwrap();
    manager
        .add_member(member(LEAD, "lead", MemberRole::Lead, TEAM))
        .unwrap();
    manager
        .add_member(member(W1, "w1", MemberRole::Worker, TEAM))
        .unwrap();
    manager
}

/// AC3：超长 `summary` ⇒ `InvalidInput`（**不是**静默截断），文案含共享区变量名
/// 与 artifacts 指引；被拒的请求不在板上留下半个状态。
#[test]
fn an_oversized_summary_is_rejected_with_an_actionable_message() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    // 中文 3 字节/字：4096 个字远超 4096 字节上限。
    let long = "长".repeat(crate::agent::team::store::SUMMARY_MAX_BYTES);
    let err = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some(&long),
            None,
            1_100,
        )
        .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    let message = format!("{err}");
    assert!(
        message.contains(crate::agent::team::identity::TEAM_SHARE_DIR_ENV),
        "文案必须指向共享区 env：{message}"
    );
    assert!(
        message.contains("artifacts"),
        "文案必须给出 artifacts 指引：{message}"
    );
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );
}

/// AC3：恰好等于上限 ⇒ 通过（闭区间），且新写入不再产生 `summary_truncated`。
#[test]
fn a_summary_of_exactly_the_cap_is_accepted() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let exact = "x".repeat(crate::agent::team::store::SUMMARY_MAX_BYTES);
    let updated = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            Some(&exact),
            None,
            1_100,
        )
        .unwrap();
    assert_eq!(updated.summary.as_deref(), Some(exact.as_str()));
    assert!(!updated.summary_truncated);
    assert!(
        !manager
            .task(&TaskRef::new(TEAM, "t1"))
            .unwrap()
            .summary_truncated
    );
}

/// R3：重试 / 无 summary 的更新都**不得**洗掉老行的截断标记 ——
/// 「摘要已截断」的可见提示要活到有人真的写入新 summary 为止。
#[test]
fn retry_and_flagless_updates_preserve_a_legacy_truncation_flag() {
    let manager = seeded();
    let mut t = task("t1");
    t.summary = Some("旧的被截摘要".to_owned());
    t.summary_truncated = true;
    manager.create_task(t).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    // 无 summary 的状态更新：标记不动。
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Failed,
            None,
            None,
            1_100,
        )
        .unwrap();
    assert!(
        manager
            .task(&TaskRef::new(TEAM, "t1"))
            .unwrap()
            .summary_truncated
    );

    // 重试：summary 一并原样保留。
    manager
        .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
        .unwrap();
    let after = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
    assert!(after.summary_truncated, "重试不得洗掉老标记");
    assert_eq!(after.summary.as_deref(), Some("旧的被截摘要"));
}

/// R2 / AC2：`artifacts` 落库并可读回；按 (kind, value) 去重；`None` 不动既有产物。
/// 团队根内与共享区内的文件都是合法引用。
#[test]
fn task_update_accepts_artifacts_and_dedupes() {
    let team_root = tempfile::tempdir().unwrap();
    let share_base = tempfile::tempdir().unwrap();
    let manager = handoff_seeded(team_root.path(), share_base.path());
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    let in_root = team_root.path().join("out.md");
    std::fs::write(&in_root, b"hi").unwrap();
    let in_share = crate::common::paths::team_share_dir_under(share_base.path(), TEAM).join("a.md");
    std::fs::create_dir_all(in_share.parent().unwrap()).unwrap();
    std::fs::write(&in_share, b"hi").unwrap();

    let first = vec![
        Artifact {
            kind: ArtifactKind::Path,
            value: in_root.display().to_string(),
        },
        Artifact {
            kind: ArtifactKind::Commit,
            value: "abc123".to_owned(),
        },
    ];
    let updated = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            None,
            Some(&first),
            1_100,
        )
        .unwrap();
    assert_eq!(updated.artifacts.len(), 2);

    // 再带一条共享区路径 + 重复的 commit ⇒ 只增 1（去重）。
    let share_ref = Artifact {
        kind: ArtifactKind::Path,
        value: in_share.display().to_string(),
    };
    let more = vec![
        Artifact {
            kind: ArtifactKind::Commit,
            value: "abc123".to_owned(),
        },
        share_ref.clone(),
    ];
    let updated = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            None,
            Some(&more),
            1_200,
        )
        .unwrap();
    assert_eq!(updated.artifacts.len(), 3);
    assert!(updated.artifacts.contains(&share_ref));

    // `None` = 本轮不动既有产物。
    let untouched = manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            1_300,
        )
        .unwrap();
    assert_eq!(untouched.artifacts.len(), 3);
    assert_eq!(
        manager
            .task(&TaskRef::new(TEAM, "t1"))
            .unwrap()
            .artifacts
            .len(),
        3
    );
}

/// R2 / 红线 8：相对路径 / 不存在的路径 / 存在但在允许根之外的路径都被拒。
#[test]
fn task_update_rejects_relative_missing_and_out_of_root_artifacts() {
    let team_root = tempfile::tempdir().unwrap();
    let share_base = tempfile::tempdir().unwrap();
    let manager = handoff_seeded(team_root.path(), share_base.path());
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    let key = TaskRef::new(TEAM, "t1");

    // 相对路径：明确拒绝（不按 cwd 猜）。
    let relative = vec![Artifact {
        kind: ArtifactKind::Path,
        value: "out.md".to_owned(),
    }];
    let err = manager
        .update_task(
            &key,
            W1,
            TeamTaskState::InProgress,
            None,
            Some(&relative),
            1_100,
        )
        .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(format!("{err}").contains("must be absolute"), "{err}");

    // 路径不存在：拒绝（引用一个真的写出来的文件）。
    let missing = vec![Artifact {
        kind: ArtifactKind::Path,
        value: team_root.path().join("nope.md").display().to_string(),
    }];
    let err = manager
        .update_task(
            &key,
            W1,
            TeamTaskState::InProgress,
            None,
            Some(&missing),
            1_150,
        )
        .unwrap_err();
    assert!(format!("{err}").contains("does not exist"), "{err}");

    // 存在但越界（允许根 = 团队根 ∪ 共享区）。
    let outside_dir = tempfile::tempdir().unwrap();
    let outside_file = outside_dir.path().join("x.md");
    std::fs::write(&outside_file, b"hi").unwrap();
    let outside = vec![Artifact {
        kind: ArtifactKind::Path,
        value: outside_file.display().to_string(),
    }];
    let err = manager
        .update_task(
            &key,
            W1,
            TeamTaskState::InProgress,
            None,
            Some(&outside),
            1_200,
        )
        .unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    assert!(
        format!("{err}").contains("outside the allowed roots"),
        "{err}"
    );

    // 板上没有留下任何产物。
    assert!(manager.task(&key).unwrap().artifacts.is_empty());
}

/// AC3：成员被杀 → 租约到期 → 任务回 `pending`、owner 清空、成员落 `Stalled`，
/// 依赖它的任务因此不会被永久堵死。
#[test]
fn expired_lease_returns_task_to_pending_and_stalls_owner() {
    let manager = seeded();
    let mut dependent = task("t2");
    dependent.depends_on = vec!["t1".into()];
    manager.create_task(task("t1")).unwrap();
    manager.create_task(dependent).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    // 未到期：什么都不发生。
    assert!(manager
        .reclaim_expired(1_000 + 1_799_999)
        .unwrap()
        .is_empty());
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );

    let reclaimed = manager.reclaim_expired(1_000 + 1_800_000).unwrap();
    assert_eq!(reclaimed, vec![TaskRef::new(TEAM, "t1")]);

    let task = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
    assert_eq!(task.state, TeamTaskState::Pending);
    assert_eq!(task.owner, None);
    assert_eq!(task.claimed_at, None);
    assert_eq!(task.reclaim_count, 1);
    assert_eq!(manager.member(W1).unwrap().state, MemberState::Stalled);

    // 回收后任务可被重新认领（依赖链不会永久堵死）。
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_000 + 1_800_001)
        .unwrap();
}

/// AC2：`turn_completed` 后成员落 `Idle` + `Unverified`，**任务仍在进行中**。
#[test]
fn turn_completed_leaves_the_task_in_progress_and_the_member_unverified() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            None,
            None,
            1_050,
        )
        .unwrap();

    let state = manager
        .observe_signal(W1, MemberSignal::TurnCompleted, 1_100)
        .unwrap();
    assert_eq!(state, MemberState::Idle);
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::InProgress
    );
    assert_eq!(
        manager.verification(W1),
        Some(DoneVerification::Unverified),
        "无 L2 必须标记为未声明"
    );
}

/// design §6 硬规则 2/3：显式 `task_update(done)` 之后取证为 `verified`，
/// 且随后迟到的 `TurnCompleted` 不得把它降级。
#[test]
fn explicit_done_is_verified_and_survives_late_signals() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap();
    assert_eq!(manager.verification(W1), Some(DoneVerification::Verified));

    manager
        .observe_signal(W1, MemberSignal::TurnCompleted, 1_200)
        .unwrap();
    assert_eq!(manager.verification(W1), Some(DoneVerification::Verified));
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );
}

/// 建队 + 队长**一次写入**：两步之间没有「没有队长」的中间态。
#[test]
fn a_team_and_its_lead_are_created_in_one_step() {
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    let new_team = team("tm_2");
    let lead = TeamMember {
        team_id: "tm_2".into(),
        role: MemberRole::Lead,
        ..fixture_member("lead@tm_2", "tm_2")
    };
    manager
        .create_team_with_lead(new_team, lead)
        .expect("一次写入");

    assert!(manager.team("tm_2").is_some());
    assert_eq!(
        manager.member("lead@tm_2").map(|m| m.role),
        Some(MemberRole::Lead)
    );
    // 库与镜像同源（第二次启动靠库重建）。
    assert_eq!(manager.store().list_teams().expect("teams").len(), 1);
    assert_eq!(
        manager.store().list_members("tm_2").expect("members").len(),
        1
    );
}

/// 拒绝条件与两个单步方法同源：跨队的队长、非队长角色、已存在的团队 id。
#[test]
fn creating_a_team_with_a_mismatched_lead_is_refused() {
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());

    // ① 队长的 team_id 与团队不符 —— 否则会写出一个孤儿成员。
    let err = manager
        .create_team_with_lead(
            team("tm_2"),
            TeamMember {
                team_id: "tm_other".into(),
                role: MemberRole::Lead,
                ..fixture_member("lead@tm_other", "tm_other")
            },
        )
        .expect_err("跨队");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");

    // ② 角色不是 Lead：这个方法存在的理由就是「同时建队长」。
    let err = manager
        .create_team_with_lead(
            team("tm_2"),
            TeamMember {
                role: MemberRole::Worker,
                ..fixture_member("w@tm_2", "tm_2")
            },
        )
        .expect_err("非队长");
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");

    // ③ 团队 id 已存在（覆盖写会静默丢掉整队状态）。
    manager.create_team(team("tm_2")).unwrap();
    let err = manager
        .create_team_with_lead(
            team("tm_2"),
            TeamMember {
                role: MemberRole::Lead,
                ..fixture_member("lead@tm_2", "tm_2")
            },
        )
        .expect_err("重名");
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    // 拒绝时**没有**留下成员行。
    assert!(manager.member("lead@tm_2").is_none());
}

/// 归档成员 = **封存**（用户意图）+ 撤凭证；不写任何进程句柄。
///
/// v22 起成员行没有 `terminal_id` 列，`Team` 也没有 `lead_session_id` —— 句柄是
/// 进程期资源，「关掉它」这件事只剩 `sealed_at` 与空 `token_hash` 两个可持久事实。
#[test]
fn archiving_a_member_seals_it_and_revokes_its_credential() {
    let manager = seeded();
    assert_eq!(manager.member(W1).expect("member").sealed_at, None);

    manager.finish_member_close(W1, 1_000).expect("archive");

    let member = manager.member(W1).expect("member");
    assert_eq!(member.state, MemberState::Offline);
    assert_eq!(member.sealed_at, Some(1_000), "封存时刻必须落库");
    assert!(member.token_hash.is_empty(), "凭证必须立即作废");

    let stored = manager
        .store()
        .list_members(TEAM)
        .expect("members")
        .into_iter()
        .find(|row| row.id == W1)
        .expect("row");
    assert_eq!(stored.sealed_at, Some(1_000), "库与镜像同源");

    // 幂等：再封一次不报错，且时刻不被覆盖（第一次封存的时刻才是用户意图）。
    manager.finish_member_close(W1, 2_000).expect("re-archive");
    assert_eq!(manager.member(W1).expect("member").sealed_at, Some(1_000));
}

/// 签发会**轮换**：旧凭证立即失效。
///
/// 保护的不变量：执行层重试 `issue_token` 时不会留下两把能用的钥匙
/// （旧 hash 被覆盖，旧明文立刻解析不到主体）。
#[test]
fn issuing_twice_rotates_the_credential() {
    let manager = seeded();
    let first = manager.issue_token(W1, 1_000).expect("first");
    let second = manager.issue_token(W1, 2_000).expect("second");
    assert_ne!(first, second, "两次签发必须得到不同明文");

    let stored = manager.member(W1).expect("member").token_hash;
    assert_eq!(
        stored,
        crate::agent::team::identity::hash_token(&second),
        "库里必须是最近一次的 hash"
    );
    assert_ne!(
        stored,
        crate::agent::team::identity::hash_token(&first),
        "旧明文必须失效"
    );
}

/// 硬规则：取证按任务重置 —— 上一件任务的 `Verified` 不得延续到新任务。
///
/// 这条是 `recompute_all_verification` 与 `claim_task` 的共同判据：
/// 「成员完成过 t1」不等于「t2 也已被声明完成」。
#[test]
fn claim_resets_verification_for_the_new_task() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager.create_task(task("t2")).unwrap();

    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            1_100,
        )
        .unwrap();
    assert_eq!(manager.verification(W1), Some(DoneVerification::Verified));

    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_200)
        .unwrap();
    assert_eq!(
        manager.verification(W1),
        Some(DoneVerification::Unverified),
        "领新任务即回到未声明"
    );

    // 新任务回合结束但未声明：仍为 Unverified，不得借用上一件的 Verified。
    manager
        .observe_signal(W1, MemberSignal::TurnCompleted, 1_300)
        .unwrap();
    assert_eq!(manager.verification(W1), Some(DoneVerification::Unverified));
}

/// design §6.1：审批请求把成员摆到 `Awaiting`、任务摆到 `awaiting_approval`。
#[test]
fn approval_request_moves_both_member_and_task() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    manager
        .observe_signal(W1, MemberSignal::ApprovalRequested, 1_100)
        .unwrap();
    assert_eq!(manager.member(W1).unwrap().state, MemberState::Awaiting);
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::AwaitingApproval
    );
}

/// 杀进程（`Exited`）→ 成员 `Offline`，任务仍 `InProgress` 等租约回收
/// （`advance` 不替成员判死任务，design §2.1）。
#[test]
fn exited_marks_member_offline_and_leaves_reclaim_to_the_lease() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    manager
        .observe_signal(W1, MemberSignal::Exited, 1_100)
        .unwrap();
    assert_eq!(manager.member(W1).unwrap().state, MemberState::Offline);
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Claimed
    );

    manager.reclaim_expired(1_000 + 1_800_000).unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Pending
    );
    // 终态成员不得被洗成 Stalled。
    assert_eq!(manager.member(W1).unwrap().state, MemberState::Offline);
}

/// 重启恢复：板从库里读回，取证按任务板推导（硬规则 3），不需要第二份持久化状态。
#[test]
fn reload_restores_the_board_and_derives_verification() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    {
        let manager = TeamManager::new(TeamStore::open(&db).unwrap());
        manager.create_team(team(TEAM)).unwrap();
        manager
            .add_member(member(W1, "w1", MemberRole::Worker, TEAM))
            .unwrap();
        manager
            .add_member(member(W2, "w2", MemberRole::Worker, TEAM))
            .unwrap();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                Some("done"),
                None,
                1_100,
            )
            .unwrap();
    }

    let reloaded = TeamManager::load(
        TeamStore::open(&db).unwrap(),
        crate::common::paths::app_dir(),
    )
    .unwrap();
    assert_eq!(
        reloaded.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Done
    );
    assert_eq!(reloaded.team(TEAM).unwrap().name, "T");
    assert_eq!(reloaded.verification(W1), Some(DoneVerification::Verified));
    assert_eq!(
        reloaded.verification(W2),
        Some(DoneVerification::Unverified)
    );
    assert!(
        !reloaded.events(TEAM).unwrap().is_empty(),
        "audit survives reload"
    );
}

/// 一个团队只能有一个队长：第二个 `Lead` 被拒（否则两个主体都能 `team_close`）。
#[test]
fn second_lead_in_the_same_team_is_rejected() {
    let manager = seeded();
    let err = manager
        .add_member(member("lead2@tm_1", "lead2", MemberRole::Lead, TEAM))
        .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
}

/// 非正租约是配置错误：一认领就到期会让任务在板上「反复消失」。
#[test]
fn non_positive_lease_ttl_is_rejected_at_creation() {
    let manager = seeded();
    let mut t = task("t1");
    t.lease_ttl = 0;
    let err = manager.create_task(t).unwrap_err();
    assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
}

/// **租约是活性信号，不是时长上限**：owner 一有动静就续期。
///
/// 没有这条，回收器一上线就会去抢健康成员手里的活（一个跑 40 分钟的任务在
/// `lease_ttl=1800s` 处被回收，成员还在写代码，而 `reclaim_count` 却往上加）。
#[test]
fn an_owner_update_renews_the_lease() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
        Some(1_000)
    );

    // 1_700s 后报进度：起租时间前移。
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::InProgress,
            Some("half"),
            None,
            1_000 + 1_700_000,
        )
        .unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
        Some(1_000 + 1_700_000),
        "owner 的活动必须续期"
    );

    // 于是按**最初**的起租时间判也不到期了。
    assert!(
        manager
            .reclaim_expired(1_000 + 1_800_000 + 1)
            .unwrap()
            .is_empty(),
        "续期后的任务不该被回收"
    );
}

/// hook 上报同样是活性证据（`turn_completed` 说明这个成员刚刚干完一轮）。
#[test]
fn a_hook_signal_from_the_owner_renews_the_lease() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    manager
        .observe_signal(W1, MemberSignal::TurnCompleted, 1_000 + 1_700_000)
        .unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
        Some(1_000 + 1_700_000)
    );
    assert!(manager
        .reclaim_expired(1_000 + 1_800_000 + 1)
        .unwrap()
        .is_empty());
}

/// 死亡信号**不**续期：`Exited` 之后按原起租时间就该回收，不能因为「它说它退出了」
/// 又宽限一个 ttl（AC3 要的是尽快放手）。
#[test]
fn a_death_signal_does_not_renew_the_lease() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    manager
        .observe_signal(W1, MemberSignal::Exited, 1_000 + 1_700_000)
        .unwrap();
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
        Some(1_000),
        "死亡信号不是活性证据"
    );
    assert_eq!(
        manager.reclaim_expired(1_000 + 1_800_000 + 1).unwrap(),
        vec![TaskRef::new(TEAM, "t1")]
    );
}

/// 没有活动的任务**仍然会**过期 —— 续期不能把 AC3 一起续掉。
#[test]
fn a_silent_task_still_expires() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();

    assert_eq!(
        manager.reclaim_expired(1_000 + 1_800_000 + 1).unwrap(),
        vec![TaskRef::new(TEAM, "t1")]
    );
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
        TeamTaskState::Pending
    );
}

// ───────────────────────────────────────────────────────────────
// 关闭（两相位的「归档」那一半，design §7.1）
// ───────────────────────────────────────────────────────────────

/// 单成员归档：`Offline` + 凭证作废 + 在飞任务回 `pending`，且 `reclaim_count` **不变**。
///
/// 变异验证：把 `reclaim_count + 1` 加回来时本用例变红 —— 手动关队不是任务失败，
/// 让它背锅会让「反复失败」这个指标失去意义（四轮之后任务会被冻结成 `blocked`）。
#[test]
fn finish_member_close_archives_and_releases_without_touching_reclaim_count() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager.create_task(task("t2")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W2, 1_000)
        .unwrap();

    let released = manager.finish_member_close(W1, 5_000).unwrap();
    assert_eq!(released, vec![TaskRef::new(TEAM, "t1")]);

    let member = manager.member(W1).unwrap();
    assert_eq!(member.state, MemberState::Offline);
    assert!(member.token_hash.is_empty(), "凭证必须立即作废");

    let task = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
    assert_eq!(task.state, TeamTaskState::Pending);
    assert_eq!(task.owner, None);
    assert_eq!(task.claimed_at, None);
    assert_eq!(task.reclaim_count, 0, "手动关队不是失败");

    // 别人的任务不受影响（释放是 per-member 的）。
    assert_eq!(
        manager.task(&TaskRef::new(TEAM, "t2")).unwrap().state,
        TeamTaskState::Claimed
    );
    assert_eq!(
        manager.member(W2).unwrap().state,
        MemberState::Spawned,
        "关一个成员不得波及其它人"
    );
}

/// **一条断言钉住三个事实**：归档之后 `state == Dead`、`terminal_id` 为空、`token_hash` 为空。
///
/// # 为什么三条必须在同一个用例里
///
/// 它们共同定义「这个成员不存在了」，而且**任缺一条都会让面板撒谎**：
///
/// | 缺哪条 | 症状 |
/// | --- | --- |
/// | `state` | 花名册上还显示该成员可派活 |
/// | `sealed_at` | 面板分不清「跑到一半退了」与「用户关掉了它」（两者的恢复动作相反）|
/// | `token_hash` | 旧 token 还能调工具（直到门重建）|
///
/// 变异验证：从 `archive_member` 里删掉 `member.sealed_at = ...` 时**只有**这里会红
/// —— 其它关闭用例只看状态与凭证，封存时刻漏写是静默的。
#[test]
fn a_closed_member_is_sealed_and_has_no_credential() {
    let manager = seeded();
    // 反证：归档之前三项都不是终态（否则「已清空」不成判据）。
    let before = manager.member(W1).unwrap();
    assert_eq!(before.sealed_at, None, "夹具必须是一个未封存的成员");
    assert!(!before.token_hash.is_empty(), "夹具必须带一个已签发的凭证");
    assert_ne!(before.state, MemberState::Offline);

    manager.finish_member_close(W1, 5_000).unwrap();

    let member = manager.member(W1).unwrap();
    assert_eq!(member.state, MemberState::Offline);
    assert_eq!(
        member.sealed_at,
        Some(5_000),
        "归档必须写下封存时刻 —— 否则面板无法区分「可恢复」与「用户关掉了」"
    );
    assert!(member.token_hash.is_empty(), "凭证必须立即作废");
}

/// 整队关闭时队长的三列也要一起落地（队长行由 `finish_team_close` 归档）。
#[test]
fn sealing_a_team_also_seals_the_lead_and_revokes_its_credential() {
    let manager = seeded();
    manager
        .begin_team_close(TEAM, crate::common::utils::time::now_millis())
        .unwrap();
    for id in [W1, W2] {
        manager.finish_member_close(id, 5_000).unwrap();
    }
    manager.finish_team_close(TEAM, 6_000).unwrap();

    let lead = manager.member(LEAD).unwrap();
    assert_eq!(lead.state, MemberState::Offline);
    assert_eq!(lead.sealed_at, Some(6_000), "队长的封存时刻同样要落");
    assert!(lead.token_hash.is_empty(), "队长的凭证同样要作废");
}

/// 记一次关闭请求**是一次写路径**：恰好一次脉冲。
///
/// 反例（本用例挡的正是它）：用 `inner.lock()` 写审计 —— 库变了、面板却收不到任何信号，
/// 抽屉里的事件流停在旧列表上（「我点了关闭，什么都没发生」）。而这类遗漏在所有行为
/// 断言里都是静默的：审计行确实写进去了。
#[test]
fn recording_a_close_request_emits_exactly_one_pulse() {
    use crate::agent::team::fixtures::RecordingNotifier;

    let manager = seeded();
    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    let before = manager.epoch();

    manager
        .record_close_request(TEAM, Some(W1), true, 5_000)
        .unwrap();

    assert_eq!(recorder.pulses().len(), 1, "写路径恰好一次脉冲");
    assert!(manager.epoch() > before, "代数必须被推过");
    assert_eq!(recorder.pulses()[0], manager.epoch());
}

/// 改名：落库 + 镜像 + **恰好一次**脉冲 + 一条 `rename_team` 审计。
///
/// 三条一起断言，因为少了任何一条都是一种真实的静默缺陷：
/// - 只改镜像 ⇒ 重启后名字回去；
/// - 只写库不改镜像 ⇒ 面板（与 `team_list`）继续显示旧名，直到重启；
/// - 忘发脉冲 ⇒ 列表不重取，用户看到的是「点了改名，名字没变」。
#[test]
fn rename_team_updates_the_row_and_emits_exactly_one_pulse() {
    use crate::agent::team::fixtures::RecordingNotifier;

    let manager = seeded();
    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    let before = manager.epoch();
    let old_name = manager.team(TEAM).unwrap().name;

    manager.rename_team(TEAM, "  求和小队  ").unwrap();

    // 两端空白被裁掉（否则列表里会多出一对看不见的空格）
    assert_eq!(manager.team(TEAM).unwrap().name, "求和小队");
    assert_eq!(recorder.pulses().len(), 1, "写路径恰好一次脉冲");
    assert!(manager.epoch() > before, "代数必须被推过");

    let events = manager.events(TEAM).unwrap();
    let renamed = events
        .iter()
        .find(|event| event.kind == EVENT_RENAME_TEAM)
        .expect("改名要留一条审计（谁把旧名改成了什么）");
    assert_eq!(renamed.actor, crate::agent::team::resume::LOCAL_ACTOR);
    assert!(
        renamed
            .detail
            .as_deref()
            .is_some_and(|detail| detail.contains(&old_name) && detail.contains("求和小队")),
        "审计要点名旧名与新名：{:?}",
        renamed.detail,
    );
}

/// 名字不合规（空 / 控制字符 / 超预算）与未知团队都拒，两条都不写库。
#[test]
fn rename_team_rejects_invalid_names_and_unknown_teams() {
    let manager = seeded();
    let before = manager.team(TEAM).unwrap().name;

    // 判据只有一份（`name::validate_team_name`）：空、控制字符、超预算都是 `InvalidInput`。
    let too_long = "队".repeat(crate::agent::team::name::MAX_TEAM_NAME_CHARS + 1);
    for bad in [
        "",
        "   ",
        "\t\n",
        "前半\n后半",
        "零字节\u{0}",
        too_long.as_str(),
    ] {
        let err = manager.rename_team(TEAM, bad).unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{bad:?}: {err:?}");
    }
    assert_eq!(manager.team(TEAM).unwrap().name, before, "被拒的改名不写库");

    let err = manager.rename_team("tm_missing", "任意名字").unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}

/// 改成同名 ⇒ `Ok` 且**不写审计**（重复提交不该在事件流里刷出 N 条记录）。
#[test]
fn rename_team_to_the_same_name_is_a_noop() {
    let manager = seeded();
    let name = manager.team(TEAM).unwrap().name;
    let events_before = manager.events(TEAM).unwrap().len();

    manager.rename_team(TEAM, &name).unwrap();

    assert_eq!(manager.events(TEAM).unwrap().len(), events_before);
}

/// worktree 改名：只有**注册在那一棵树**的团队改指新地址，别的单元一行不动。
///
/// 匹配判据是逐字相等（两侧都是 `CheckoutPath::identity()` 字符串）：这里**不做**路径归一
/// —— 归一只有一个出口（红线 12），而两侧本来就都是身份渲染。
#[test]
fn retarget_workspace_moves_only_the_teams_in_that_worktree() {
    let from = root().join("wt-a");
    let sibling = root().join("wt-b");
    let to = root().join("wt-renamed");
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    manager
        .create_team(Team {
            workspace_worktree: Some(from.clone()),
            ..team(TEAM)
        })
        .unwrap();
    manager
        .create_team(Team {
            workspace_worktree: Some(sibling.clone()),
            ..team("tm_2")
        })
        .unwrap();

    let moved = manager.retarget_workspace(&from, &to).unwrap();

    assert_eq!(moved, 1, "只有 `from` 那一个团队命中");
    assert_eq!(
        manager.team(TEAM).unwrap().workspace_worktree,
        Some(to),
        "命中的团队改指新地址"
    );
    assert_eq!(
        manager.team("tm_2").unwrap().workspace_worktree,
        Some(sibling),
        "兄弟单元的团队一行不动"
    );
}

/// 一行改动 = 恰好一次脉冲 + 一条 `retarget_workspace` 审计。
///
/// 两条一起断言：只改镜像 ⇒ 重启后地址回去；忘发脉冲 ⇒ 前端团队列表停在一个指向
/// 旧路径的地址上（而面板看不出任何异常）。
#[test]
fn retarget_workspace_emits_exactly_one_pulse_and_an_audit_row() {
    use crate::agent::team::fixtures::RecordingNotifier;

    let from = root().join("wt-a");
    let to = root().join("wt-renamed");
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    manager
        .create_team(Team {
            workspace_worktree: Some(from.clone()),
            ..team(TEAM)
        })
        .unwrap();
    let recorder = Arc::new(RecordingNotifier::new());
    manager.set_notifier(recorder.clone());
    let before = manager.epoch();

    manager.retarget_workspace(&from, &to).unwrap();

    assert_eq!(recorder.pulses().len(), 1, "写路径恰好一次脉冲");
    assert!(manager.epoch() > before, "代数必须被推过");

    let events = manager.events(TEAM).unwrap();
    let retargeted = events
        .iter()
        .find(|event| event.kind == EVENT_RETARGET_WORKSPACE)
        .expect("改地址要留一条审计（旧的注册地址 → 新的）");
    assert_eq!(retargeted.actor, crate::agent::team::resume::LOCAL_ACTOR);
    assert!(
        retargeted.detail.as_deref().is_some_and(|detail| {
            detail.contains(&from.display().to_string())
                && detail.contains(&to.display().to_string())
        }),
        "审计要点名旧路径与新路径：{:?}",
        retargeted.detail,
    );
}

/// 幂等 + 落库：同参再调一次返回 0；重启（同一份库）读回来**就是**新地址。
///
/// 只改内存镜像的实现会在这里绿着返回 0 —— 所以「读回来」这一步不可省。
#[test]
fn retarget_workspace_is_idempotent_and_persists() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");
    let from = root().join("wt-a");
    let to = root().join("wt-renamed");

    {
        let manager = TeamManager::new(TeamStore::open(&db).unwrap());
        manager
            .create_team(Team {
                workspace_worktree: Some(from.clone()),
                ..team(TEAM)
            })
            .unwrap();
        assert_eq!(manager.retarget_workspace(&from, &to).unwrap(), 1);
        assert_eq!(
            manager.retarget_workspace(&from, &to).unwrap(),
            0,
            "第二次已经没有人停在旧地址上"
        );
        assert_eq!(
            manager.retarget_workspace(&to, &to).unwrap(),
            0,
            "同参（`from == to`）也是 0"
        );
    }

    let reloaded = TeamManager::load(
        TeamStore::open(&db).unwrap(),
        crate::common::paths::app_dir(),
    )
    .unwrap();
    assert_eq!(
        reloaded.team(TEAM).unwrap().workspace_worktree,
        Some(to),
        "持久化行必须跟着改（否则重启后又指回不存在的目录）"
    );
}

/// 没有团队停在 `from` 上 ⇒ 0，且不写审计（团队列表只是白推一次代数）。
#[test]
fn retarget_workspace_without_a_match_moves_nothing() {
    let home = root().join("wt-a");
    let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
    manager
        .create_team(Team {
            workspace_worktree: Some(home.clone()),
            ..team(TEAM)
        })
        .unwrap();
    let events_before = manager.events(TEAM).unwrap().len();

    let moved = manager
        .retarget_workspace(&root().join("wt-other"), &root().join("wt-renamed"))
        .unwrap();

    assert_eq!(moved, 0);
    assert_eq!(
        manager.team(TEAM).unwrap().workspace_worktree,
        Some(home),
        "没命中的团队一行不动"
    );
    assert_eq!(
        manager.events(TEAM).unwrap().len(),
        events_before,
        "没有改动就没有审计"
    );
}

/// 三个计数与板上的行一致，且**不改**代数（读路径）。
#[test]
fn task_counts_reports_total_open_and_done() {
    let manager = seeded();
    for id in ["t1", "t2", "t3", "t4"] {
        manager.create_task(task(id)).unwrap();
    }
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t1"),
            W1,
            TeamTaskState::Done,
            None,
            None,
            2_000,
        )
        .unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
        .unwrap();
    manager
        .update_task(
            &TaskRef::new(TEAM, "t2"),
            W1,
            TeamTaskState::Failed,
            None,
            None,
            2_000,
        )
        .unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t3"), W2, 1_000)
        .unwrap();

    let before = manager.epoch();
    let counts = manager.task_counts(TEAM);
    assert_eq!(
        counts,
        TaskCounts {
            total: 4,
            open: 2,
            done: 1
        }
    );
    assert_eq!(manager.epoch(), before, "读路径不得改代数");
    // 另一个队互不影响（键是 `TaskRef`，不是裸 id）。
    assert_eq!(manager.task_counts("tm_other"), TaskCounts::default());
}

/// 队长不能走「单成员关闭」：关队长 = 关队。
#[test]
fn the_lead_cannot_be_closed_as_a_member() {
    let manager = seeded();
    let err = manager.finish_member_close(LEAD, 5_000).unwrap_err();
    let AppError::InvalidInput(message) = err else {
        panic!("关队长必须是 InvalidInput，实际 {err:?}");
    };
    assert!(message.contains(LEAD), "{message}");
    assert!(message.contains("without `member_id`"), "{message}");
    assert_eq!(manager.member(LEAD).unwrap().state, MemberState::Spawned);
}

/// 幂等：对已归档的成员再关一次是**空操作**（不报错、不重复审计）。
///
/// 这条是整队关闭可重试的前提：重试会把同样的目标集再走一遍。
#[test]
fn finishing_a_member_close_twice_is_a_no_op() {
    let manager = seeded();
    assert!(manager.finish_member_close(W1, 5_000).unwrap().is_empty());
    let before = manager.events(TEAM).unwrap().len();

    assert!(
        manager.finish_member_close(W1, 6_000).unwrap().is_empty(),
        "重复关闭不得再释放任务"
    );
    assert_eq!(
        manager.events(TEAM).unwrap().len(),
        before,
        "重复关闭不得重复记审计"
    );
}

/// 整队关闭：`open → closing → sealed`，`sealed_at` 写入，全员 `Offline`。
#[test]
fn a_team_close_walks_open_closing_sealed() {
    let manager = seeded();
    let targets = manager.begin_team_close(TEAM, 1_000).unwrap();
    assert_eq!(targets, vec![W1.to_owned(), W2.to_owned()]);
    assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Closing);

    for member_id in [W1, W2] {
        manager.finish_member_close(member_id, 1_000).unwrap();
    }
    manager.finish_team_close(TEAM, 2_000).unwrap();

    let team = manager.team(TEAM).unwrap();
    assert_eq!(team.state, TeamState::Sealed);
    assert_eq!(team.sealed_at, Some(2_000));
    for member_id in [LEAD, W1, W2] {
        let member = manager.member(member_id).unwrap();
        assert_eq!(member.state, MemberState::Offline, "{member_id} 必须归档");
        assert!(member.token_hash.is_empty(), "{member_id} 凭证必须作废");
    }
}

/// 幂等：已 `Sealed` 的队再关一次 = `Ok`，且 `sealed_at` **不被重写**。
#[test]
fn closing_a_sealed_team_keeps_the_first_sealed_at() {
    let manager = seeded();
    manager.begin_team_close(TEAM, 1_000).unwrap();
    for member_id in [W1, W2] {
        manager.finish_member_close(member_id, 1_000).unwrap();
    }
    manager.finish_team_close(TEAM, 2_000).unwrap();

    assert!(
        manager.begin_team_close(TEAM, 9_000).unwrap().is_empty(),
        "已关闭的队没有进程可关"
    );
    manager.finish_team_close(TEAM, 9_000).unwrap();
    assert_eq!(
        manager.team(TEAM).unwrap().sealed_at,
        Some(2_000),
        "第一次关闭的时间是事实，不得被重试改写"
    );
}

// ───────────────────────────────────────────────────────────────
// 启动归位（`reconcile_boot`）
// ───────────────────────────────────────────────────────────────

/// 归位把「上一个进程的运行态」变回事实：成员 `offline` + 凭证作废，意图不动。
///
/// 反证：三个前提在归位前都成立（非终态 / 有凭证 / 未封存），否则「改过了」不成判据。
#[test]
fn boot_reconcile_resets_runtime_and_revokes_credentials() {
    let manager = seeded();
    let before = manager.member(W1).expect("w1");
    assert!(!before.token_hash.is_empty(), "前提：夹具成员带已签发凭证");
    assert_ne!(before.state, MemberState::Offline, "前提：夹具是运行态");
    assert_eq!(before.sealed_at, None, "前提：未封存");

    let report = manager.reconcile_boot().expect("reconcile");

    let w1 = manager.member(W1).expect("w1");
    assert_eq!(w1.state, MemberState::Offline, "进程不可能跨重启存活");
    assert!(w1.token_hash.is_empty(), "幽灵授权必须撤销");
    assert_eq!(
        w1.sealed_at, None,
        "归位**不得**写封存时刻：那是用户意图，重启不是关掉它的理由"
    );
    // 报告只记事实，且按 id 排序（不随 HashMap 迭代顺序摆动）。
    let ids: Vec<&str> = report
        .teams
        .iter()
        .map(|row| row.team_id.as_str())
        .collect();
    assert_eq!(ids, vec![TEAM]);
    assert_eq!(report.teams[0].members_offline, 3, "队长 + 两名成员");
    assert_eq!(report.teams[0].credentials_revoked, 3);
    assert!(!report.teams[0].reopened, "open 的队不需要重开");

    // 审计：一个队一条，且类别是归位（不是 close_* —— 重启不是用户动作）。
    let events = manager.store().list_events(TEAM).expect("events");
    let reconcile_events: Vec<_> = events
        .iter()
        .filter(|event| event.kind == EVENT_BOOT_RECONCILE)
        .collect();
    assert_eq!(reconcile_events.len(), 1, "一个队一条归位审计");
    assert_eq!(reconcile_events[0].actor, RECONCILE_ACTOR);
}

/// `closing` 的收尾者随进程一起没了 ⇒ 这个队永远关不完，必须回到 `open`。
///
/// 反例（本用例挡的正是它）：重启后团队停在 `closing`，此后每次 `team_close` 都走
/// 「没有活成员可关」的分支却落不了终态 —— 用户看到「关了但没关掉」，且**无法恢复**。
#[test]
fn boot_reconcile_reopens_a_closing_team() {
    let manager = seeded();
    manager.begin_team_close(TEAM, 1_000).expect("begin close");
    assert_eq!(manager.team(TEAM).expect("team").state, TeamState::Closing);

    let report = manager.reconcile_boot().expect("reconcile");

    let team = manager.team(TEAM).expect("team");
    assert_eq!(team.state, TeamState::Open, "收尾者不在 ⇒ 回到可操作状态");
    assert_eq!(team.sealed_at, None, "没有关完就没有封存时刻");
    assert!(report.teams[0].reopened);
}

/// 已经封存的队**不得**被归位复活：封存是用户意图，跨重启同样有效。
///
/// 归位只改运行态（成员 `offline` + 撤凭证），一个字节都不碰意图。
#[test]
fn boot_reconcile_never_unseals_a_sealed_team() {
    let manager = seeded();
    manager.begin_team_close(TEAM, 1_000).expect("begin");
    for id in [W1, W2] {
        manager
            .finish_member_close(id, 1_000)
            .expect("close member");
    }
    manager.finish_team_close(TEAM, 2_000).expect("seal");
    // 人为造一个「封存了但运行态还在跑」的行（真实形态：封存与进程收尾之间有窗口，
    // 而那个窗口被重启截断）。
    {
        let mut inner = manager.inner.lock();
        let member = inner.members.get_mut(W1).expect("w1");
        member.state = MemberState::Running;
        member.token_hash = "sha256:ghost".into();
        let snapshot = member.clone();
        manager.store().upsert_member(&snapshot).expect("persist");
    }

    manager.reconcile_boot().expect("reconcile");

    let team = manager.team(TEAM).expect("team");
    assert_eq!(team.state, TeamState::Sealed, "封存跨重启有效");
    assert_eq!(team.sealed_at, Some(2_000), "封存时刻不得被改写");
    let w1 = manager.member(W1).expect("w1");
    assert_eq!(w1.state, MemberState::Offline, "运行态照样归位");
    assert!(w1.token_hash.is_empty(), "幽灵授权照样撤销");
    assert_eq!(w1.sealed_at, Some(1_000), "成员封存时刻同样不得被改写");
}

/// 归位是幂等的：第二次调用是空操作，也不再产生审计行。
#[test]
fn boot_reconcile_is_idempotent() {
    let manager = seeded();
    let first = manager.reconcile_boot().expect("first");
    assert!(!first.is_empty());

    let second = manager.reconcile_boot().expect("second");
    assert!(second.is_empty(), "第二次不得报告任何变化");
    let events = manager.store().list_events(TEAM).expect("events");
    assert_eq!(
        events
            .iter()
            .filter(|event| event.kind == EVENT_BOOT_RECONCILE)
            .count(),
        1,
        "干净的重启不该在审计里制造噪音"
    );
}

// ───────────────────────────────────────────────────────────────
// 恢复（`mark_member_resumed` / `members_of`）
// ───────────────────────────────────────────────────────────────

/// 恢复把一行**终态**成员写回 `spawned`：新进程不是「离线」，否则关队时会被当成
/// 已经死了（团队提前 seal，而进程还在跑）。
#[test]
fn resuming_moves_an_offline_member_back_to_spawned() {
    let manager = seeded();
    manager.reconcile_boot().expect("reconcile");
    assert_eq!(manager.member(W1).unwrap().state, MemberState::Offline);

    manager.mark_member_resumed(W1, 5_000).expect("resume");

    assert_eq!(manager.member(W1).unwrap().state, MemberState::Spawned);
    let events = manager
        .store()
        .list_events(TEAM)
        .expect("events")
        .into_iter()
        .filter(|event| event.kind == crate::agent::team::resume::EVENT_RESUME_MEMBER)
        .collect::<Vec<_>>();
    assert_eq!(events.len(), 1, "{events:?}");
    assert_eq!(events[0].subject.as_deref(), Some(W1));
    assert_eq!(events[0].actor, crate::agent::team::resume::LOCAL_ACTOR);
    let detail = events[0].detail.as_deref().expect("detail");
    assert!(
        detail.contains("native=native-w1"),
        "审计必须带上原生 id（「接着哪个对话」是恢复唯一的事实）：{detail}"
    );
}

/// 已经是运行态的成员：`mark_member_resumed` 是 **no-op**（不写库、不审计）。
///
/// 这是幂等的另一半：`team_resume` 会跳过 live 成员，但竞态窗口里状态可能已经被
/// 别的路径写成运行态 —— 那时再敲一次不该制造一条假审计。
#[test]
fn marking_a_running_member_resumed_is_a_no_op() {
    let manager = seeded();
    let before = manager.member(W1).unwrap();
    assert_eq!(before.state, MemberState::Spawned, "前提：夹具是运行态");

    manager.mark_member_resumed(W1, 5_000).expect("resume");

    assert_eq!(manager.member(W1).unwrap().state, MemberState::Spawned);
    assert!(
        !manager
            .store()
            .list_events(TEAM)
            .expect("events")
            .iter()
            .any(|event| event.kind == crate::agent::team::resume::EVENT_RESUME_MEMBER),
        "重复恢复不得写审计"
    );
}

/// `stalled` 是**活性裁决**，不是运行态：恢复起的是新进程，旧裁决必须被清掉。
///
/// 反证：把 `is_reporting_member_state` 写成「非终态即运行态」（即把 `Stalled` 也当
/// 运行态）→ 本用例红，而花名册会在一个刚恢复的成员上显示「停滞」。
#[test]
fn resuming_a_stalled_member_clears_the_stall() {
    let manager = seeded();
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    manager.reclaim_expired(1_000 + 1_800_000).unwrap();
    assert_eq!(
        manager.member(W1).unwrap().state,
        MemberState::Stalled,
        "前提：租约到期把 owner 落成 stalled"
    );

    manager.mark_member_resumed(W1, 2_000).expect("resume");

    assert_eq!(
        manager.member(W1).unwrap().state,
        MemberState::Spawned,
        "新进程不是「停滞」的那一个"
    );
}

/// 封存是用户意图：恢复**不得**清掉 `sealed_at`，也不得把行翻回运行态。
#[test]
fn resume_never_clears_the_seal() {
    let manager = seeded();
    manager.finish_member_close(W1, 1_000).unwrap();
    let sealed = manager.member(W1).unwrap();
    assert!(sealed.sealed_at.is_some(), "前提：归档写了封存时刻");

    manager.mark_member_resumed(W1, 2_000).expect("resume");

    let after = manager.member(W1).unwrap();
    assert_eq!(
        after.sealed_at, sealed.sealed_at,
        "封存时刻不得被恢复改写（那是用户关掉它的那一次）"
    );
    assert_eq!(
        after.state,
        MemberState::Offline,
        "封存成员不得被翻回运行态（否则关队会把它当成活成员）"
    );
}

/// `members_of` 是**排序后**的团队花名册：`HashMap` 的迭代顺序不稳定，而恢复报告
/// 与审计的顺序必须是确定的。
#[test]
fn members_of_returns_one_team_sorted_by_id() {
    let manager = seeded();
    let mut other = manager.member(LEAD).unwrap();
    other.id = "lead@tm_other".into();
    other.team_id = "tm_other".into();
    manager.create_team(team("tm_other")).unwrap();
    manager.add_member(other).unwrap();

    let ids: Vec<String> = manager
        .members_of(TEAM)
        .into_iter()
        .map(|member| member.id)
        .collect();
    assert_eq!(ids, vec![LEAD, W1, W2], "只含本队、按 id 排序");
    assert_eq!(manager.members_of("tm_missing").len(), 0);
}

/// 成员还没关完就落终态 → `Conflict` 并点名还活着的成员。
#[test]
fn sealing_a_team_with_open_members_is_refused() {
    let manager = seeded();
    manager.begin_team_close(TEAM, 1_000).unwrap();
    manager.finish_member_close(W1, 1_000).unwrap();

    let err = manager.finish_team_close(TEAM, 2_000).unwrap_err();
    let AppError::Conflict(message) = err else {
        panic!("还有成员没关必须 Conflict，实际 {err:?}");
    };
    assert!(message.contains(W2), "必须点名还活着的成员：{message}");
    assert!(!message.contains(W1), "已关掉的成员不该被点名：{message}");
    assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Closing);
    assert_eq!(manager.team(TEAM).unwrap().sealed_at, None);
}

/// 跳过 `begin_team_close` 直接落终态 → `Conflict`（先关进程、再落终态的顺序）。
#[test]
fn sealing_an_active_team_is_refused() {
    let manager = seeded();
    let err = manager.finish_team_close(TEAM, 2_000).unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Open);
}

/// 已 `Offline` 的 worker **也**在待关列表里：那是「terminal 里可能还挂着一个会话」的
/// 唯一可重试路径（`close` 幂等，重复确认无害）。
#[test]
fn offline_members_are_still_handed_to_the_executor_for_a_retry() {
    let manager = seeded();
    manager
        .observe_signal(W2, MemberSignal::Exited, 1_000)
        .unwrap();

    let targets = manager.begin_team_close(TEAM, 2_000).unwrap();
    assert_eq!(
        targets,
        vec![W1.to_owned(), W2.to_owned()],
        "已 Dead 的成员也要再确认一次（否则那条会话永远没人收）"
    );
}

/// 关闭是**写路径**：它会唤醒等待者并给面板发一次脉冲（且恰好一次）。
#[test]
fn closing_seals_emit_exactly_one_pulse_per_write() {
    let manager = seeded();
    let notifier = std::sync::Arc::new(crate::agent::team::fixtures::RecordingNotifier::new());
    manager.set_notifier(notifier.clone());

    manager.begin_team_close(TEAM, 1_000).unwrap();
    assert_eq!(notifier.pulses().len(), 1, "一次写恰好一次脉冲");
}

/// 删队是**破坏性**写路径：只允许删 `closed`。
///
/// 三条判据（缺一条都会变成「进程还在跑但界面上看不见了」）：
/// 1. `active` / `closing` 一律 `Conflict`，且错误里点名当前状态与下一步；
/// 2. `closed` 删得掉，且**镜像与库同步**（`team()` / `member()` / `task()` 全部消失）；
/// 3. 已不存在 ⇒ `NotFound`（不是静默 `Ok`：面板在竞态下不该报假成功）。
#[test]
fn only_a_closed_team_can_be_deleted() {
    let manager = seeded();
    // 板上放一张活任务并让它被认领：认领会往 `verification` 里写一条水位线，
    // 于是「删队有没有把它清掉」才有物可查（不建任务的话那条断言是空转的）。
    manager.create_task(task("t1")).unwrap();
    manager
        .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
        .unwrap();
    assert!(
        manager.inner.lock().verification.contains_key(W1),
        "夹具前提：认领后应当有一条取证水位线"
    );

    // ① 还活着（`active`）：拒绝，并指出下一步。
    let err = manager.delete_team(TEAM).expect_err("active 不可删");
    let AppError::Conflict(message) = err else {
        panic!("active 删队必须 Conflict，实际 {err:?}");
    };
    // 状态用本文件既有的 Debug 口径（`Active` / `Closing`），不另造 enum→文本投影。
    assert!(message.contains("Open"), "必须点名当前状态：{message}");
    assert!(
        message.contains("close it before deleting"),
        "必须指出下一步：{message}"
    );
    assert!(manager.team(TEAM).is_some(), "拒绝时不得删任何东西");

    // ② 关到一半（`closing`）：同样拒绝 —— 那正是「还有成员关不掉」的状态。
    manager.begin_team_close(TEAM, 1_000).unwrap();
    let err = manager.delete_team(TEAM).expect_err("closing 不可删");
    let AppError::Conflict(message) = err else {
        panic!("closing 删队必须 Conflict，实际 {err:?}");
    };
    assert!(message.contains("Closing"), "必须点名当前状态：{message}");

    // ③ 关完之后才能删。
    for member_id in [W1, W2] {
        manager.finish_member_close(member_id, 1_000).unwrap();
    }
    manager.finish_team_close(TEAM, 2_000).unwrap();
    manager.delete_team(TEAM).expect("closed 可删");

    // 镜像与库必须同一步：只删库会让 `team_list`（读镜像）继续列出一个不存在的队。
    assert!(manager.team(TEAM).is_none());
    assert!(manager.member(LEAD).is_none(), "成员镜像必须一并清掉");
    assert!(
        manager.task(&TaskRef::new(TEAM, "t1")).is_none(),
        "任务镜像必须一并清掉"
    );
    assert!(
        manager.store().list_teams().expect("teams").is_empty(),
        "库里的行必须一并删掉（成员 / 任务 / 审计走级联）"
    );
    // 第四个内存容器：`verification` 以成员 id 为键，没有 team_id 可过滤。
    // 不清的话它**当前**读不到（四个读入口都先查 `members`），但它是只增不减的，
    // 而 `Inner` 的契约是与库在同一把锁内一起改。
    assert!(
        manager.inner.lock().verification.is_empty(),
        "取证水位线必须随成员一起清掉（否则残留键永不回收）"
    );

    // ④ 已经不存在了 ⇒ `NotFound`（不假装成功）。
    let err = manager.delete_team(TEAM).expect_err("再删一次");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}

/// 删队是写路径：恰好一次脉冲（面板据此重取清单，行才会真的消失）。
#[test]
fn deleting_a_team_emits_exactly_one_pulse() {
    let manager = seeded();
    manager.begin_team_close(TEAM, 1_000).unwrap();
    for member_id in [W1, W2] {
        manager.finish_member_close(member_id, 1_000).unwrap();
    }
    manager.finish_team_close(TEAM, 2_000).unwrap();

    let notifier = std::sync::Arc::new(crate::agent::team::fixtures::RecordingNotifier::new());
    manager.set_notifier(notifier.clone());

    manager.delete_team(TEAM).unwrap();
    assert_eq!(notifier.pulses().len(), 1, "一次删队恰好一次脉冲");

    // 反证：拒绝路径**不改数据**。这里刻意**不断言脉冲数** —— `lock_writing` 的守卫在
    // `?` 早退路径上也会置位 + notify，那是刻意的（漏唤醒不可恢复，多余唤醒只是让等待者
    // 重查一次）；把「拒绝也发脉冲」钉进测试等于把一个可优化掉的实现细节变成契约。
    // 要钉的是「拒绝不改数据」，那是本用例后半段在做的事。
    manager.create_team(team("tm_2")).unwrap();
    assert!(manager.delete_team("tm_2").is_err());
    assert!(manager.team("tm_2").is_some(), "拒绝时不得删任何东西");
    assert_eq!(
        manager.store().list_teams().expect("teams").len(),
        1,
        "库里仍然只有那一个未删除的队"
    );
}

// ── note_agent_session_id（成员原生会话 id）────────────────────────
//
// 它是「已退出成员仍能打开历史 transcript」的唯一依据（`archive_member` 清
// terminalId，但会话文件还在磁盘上）。四条分支各钉一条：
// 首见写库 / 空串跳过 / 同值跳过 / 未知成员 NotFound。

/// 首见写入：镜像与库同时落地（返回 `true`）。
#[test]
fn note_agent_session_id_records_the_first_value_in_mirror_and_store() {
    let manager = seeded();
    assert!(manager.note_agent_session_id(W1, "native-new").unwrap());

    let member = manager.member(W1).expect("member");
    assert_eq!(member.agent_session_id.as_deref(), Some("native-new"));
    // 库也要有（不是只改镜像 —— 重启后要能读回来）
    let stored = manager
        .store()
        .list_members(TEAM)
        .expect("members")
        .into_iter()
        .find(|m| m.id == W1)
        .expect("w1 in store");
    assert_eq!(stored.agent_session_id.as_deref(), Some("native-new"));
}

/// 空串 / 纯空白：跳过（返回 `false`，不写、不报错）。
///
/// 夹具成员自带 `native-w1`（`fixtures.rs`），所以这里断言的是「值**保持不变**」——
/// 空白上报既不能写入也不得清空已有的值。
#[test]
fn note_agent_session_id_ignores_blank_values() {
    let manager = seeded();
    assert!(!manager.note_agent_session_id(W1, "").unwrap());
    assert!(!manager.note_agent_session_id(W1, "   \n\t ").unwrap());
    assert_eq!(
        manager
            .member(W1)
            .expect("member")
            .agent_session_id
            .as_deref(),
        Some("native-w1")
    );
}

/// 同值重复上报：不重写（返回 `false`），值不变。
///
/// 夹具成员的 native id 就是 `native-w1`，所以「同值」= 再报一次 `native-w1`。
#[test]
fn note_agent_session_id_is_idempotent_for_the_same_value() {
    let manager = seeded();
    assert!(!manager.note_agent_session_id(W1, "native-w1").unwrap());
    assert_eq!(
        manager
            .member(W1)
            .expect("member")
            .agent_session_id
            .as_deref(),
        Some("native-w1")
    );
}

/// 未知成员 ⇒ `NotFound`（不静默忽略：调用链上游是观察者，它要知道信号对不上）。
#[test]
fn note_agent_session_id_on_an_unknown_member_is_not_found() {
    let manager = seeded();
    let err = manager
        .note_agent_session_id("ghost@tm_1", "native-1")
        .unwrap_err();
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}
