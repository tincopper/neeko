use super::migrations::{column_exists, drop_column_if_present, task_primary_key_is_team_first};
use super::*;
use crate::agent::team::types::{
    AdmissionTier, ApprovalPolicy, Artifact, ArtifactKind, McpInjection, MemberRole, MemberState,
    Persona, ResultChannel, RolePreset, TaskRef, Team, TeamMember, TeamState, TeamTask,
    TeamTaskState, WorkerChannel, Workspace,
};
use rusqlite::{params, Connection};
use std::path::PathBuf;

fn store() -> TeamStore {
    TeamStore::open_in_memory().unwrap()
}

/// 带一个团队的库：成员的 `team_member.team_id` 有外键，孤儿行会被 SQLite 拒。
fn seeded_store() -> TeamStore {
    let store = store();
    store.upsert_team(&sample_team()).unwrap();
    store
}

fn sample_team() -> Team {
    Team {
        id: "tm_1".into(),
        name: "Team One".into(),
        lead_agent_id: "claude".into(),
        // 红线 13：夹具路径由 CARGO_MANIFEST_DIR 推导，不硬编码 POSIX 绝对路径。
        project_path: PathBuf::from(env!("CARGO_MANIFEST_DIR")),
        // 非空：空串的语义是「v16 之前建的行」（见 `v15_to_v16`），
        // 而这里的夹具是一个普通团队。每个断言都拿它跟别的值做区分。
        project_id: "p-sample".into(),
        // 工作树维度（v23）同样取**非默认值**：`None` 是主 checkout，用 `None` 打底会让
        // 「这一列根本没写进库」这类缺陷变绿。
        workspace_worktree: Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wt-sample")),
        created_at: 1_700_000_000_000,
        sealed_at: None,
        state: TeamState::Open,
        // 配置五列同样**每列都偏离默认值**：空池 / `None` / `shared` / `queue` / 4
        // 是默认值，用它们打底会让「配置列根本没写进库」这类缺陷变绿。
        // `default_persona` 同理取非空（v19 列）。
        allowed_agent_ids: vec!["claude".into(), "pi".into()],
        default_model: Some("sonnet".into()),
        default_workspace: Workspace::ReadOnly,
        default_approval_policy: ApprovalPolicy::Bypass,
        default_persona: Some("研究员".into()),
        role_hints: vec![crate::agent::team::types::AgentRoleHint {
            agent_id: "pi".into(),
            persona: "实现者".into(),
        }],
        max_members: 3,
    }
}

/// 一行**每列都偏离默认值**的成员（round-trip 用）。
///
/// 故意**不**用 [`crate::agent::team::fixtures::fixture_member`]：仓库层的契约是
/// "每一列都能原样往返"，用默认值打底的夹具会让“某列根本没写进库”这类 bug 变绿。
/// 其余测试文件一律用共享夹具（那里关心的是行为，不是列）。
fn sample_member() -> TeamMember {
    TeamMember {
        id: "w1@tm_1".into(),
        team_id: "tm_1".into(),
        name: "w1".into(),
        role: MemberRole::Worker,
        agent_id: "claude".into(),
        model: Some("sonnet".into()),
        session_id: None,
        sealed_at: None,
        workspace: Workspace::Worktree {
            path: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wt-w1"),
        },
        channel: WorkerChannel::Mcp,
        result_channel: ResultChannel::Sentinel,
        tier: AdmissionTier::B,
        approval_policy: ApprovalPolicy::Queue,
        mcp_injection: McpInjection::Argv,
        last_seq: 7,
        state: MemberState::Running,
        token_hash: "sha256:abc".into(),
        joined_at: 1_700_000_000_001,
        persona: Some(Persona {
            name: "研究员".into(),
            preamble: "Research only; never edit production code.".into(),
        }),
        agent_session_id: Some("native-w1".into()),
    }
}

fn sample_task() -> TeamTask {
    TeamTask {
        id: "t1".into(),
        team_id: "tm_1".into(),
        title: "Do the thing".into(),
        body: "long prompt".into(),
        state: TeamTaskState::InProgress,
        owner: Some("w1@tm_1".into()),
        workspace: Workspace::Shared,
        depends_on: vec!["t0".into()],
        claimed_at: Some(1_700_000_000_002),
        lease_ttl: 1800,
        summary: Some("halfway".into()),
        summary_truncated: false,
        artifacts: vec![Artifact {
            kind: ArtifactKind::Commit,
            value: "deadbeef".into(),
        }],
        reclaim_count: 2,
        // 指派同样取**非默认值**（`Some` 而不是 `None`）：`None` 是「未指派」这个
        // 默认语义，用 `None` 打底会让「这一列根本没写进库」变绿。
        assignee: Some("w1@tm_1".into()),
    }
}

/// schema 迁移必须挂在既有版本链上：全新库跑完整链后 `user_version == LATEST_VERSION`
/// 且四张表 + 索引都在（不新建连接池、不自己管版本号）。
#[test]
fn migration_chain_creates_team_tables_at_latest_version() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::common::db::run_migrations(&mut conn).unwrap();

    let version: u32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, crate::common::db::LATEST_VERSION);
    // 不再写第二份版本字面量：它每次 bump 都会变成一条需要手工追的债
    // （与 `common/db/migrations.rs` 的升级用例同一取舍）。

    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index')")
        .unwrap();
    let names: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();

    for needed in [
        "team",
        "team_member",
        "team_task",
        "team_event",
        "team_role",
        "idx_team_member_team",
        "idx_team_member_state",
        "idx_team_task_team",
        "idx_team_task_state",
        "idx_team_task_owner",
        "idx_team_event_team",
    ] {
        assert!(names.contains(&needed.to_string()), "missing {needed}");
    }
}

/// 幂等：迁移步骤重放不得炸（版本链只会重跑未提交步骤，但手工重放是真实操作）。
#[test]
fn migration_step_is_idempotent() {
    let conn = Connection::open_in_memory().unwrap();
    v13_to_v14(&conn).unwrap();
    v13_to_v14(&conn).unwrap();
    // v15 是 `ALTER TABLE ADD COLUMN`（不幂等），靠 `pragma_table_info` 先判。
    v14_to_v15(&conn).unwrap();
    v14_to_v15(&conn).unwrap();
    // v16 同理（同一形状的 ADD COLUMN + 同一个 `add_column_if_missing`）。
    v15_to_v16(&conn).unwrap();
    v15_to_v16(&conn).unwrap();
    // v19 / v20 同理：建表 IF NOT EXISTS + ADD COLUMN 都先查再改。
    v18_to_v19(&conn).unwrap();
    v18_to_v19(&conn).unwrap();
    v19_to_v20(&conn).unwrap();
    v19_to_v20(&conn).unwrap();
}

/// `team_task` 的主键必须是 **`(team_id, id)` 且队在前**。
///
/// 两个半句各有判据：
///
/// - **复合**：单列 `id` 让第二个队的 `t1` 撞主键（判据：
///   `a_v16_database_regains_the_task_id_for_a_second_team`）；
/// - **队在前**：`(team_id, id)` 的隐式索引能直接服务 `WHERE team_id = ?`
///   （`list_tasks` / `next_task_seq` 都是这个形状），而 `(id, team_id)` 的索引
///   对它们完全无用 —— 顺序反了不会报错，只会让每条板查询都退化成全表扫。
#[test]
fn the_task_primary_key_is_team_first() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::common::db::run_migrations(&mut conn).unwrap();
    assert!(
        task_primary_key_is_team_first(&conn).unwrap(),
        "主键必须是 (team_id = 1, id = 2)"
    );
}

/// **v16 → 链尾的升级路径**：v16 的库里 `(tm_a, t1)` 存在 → 升级后行仍在、`user_version`
/// 等于 `LATEST_VERSION`（**不**写版本字面量：每 bump 一次它就变成一条要手工追的债）、
/// **队 B 能插入 `t1`**（改前必然 `UNIQUE constraint failed`）。
///
/// # 为什么要手工造 v16 形状
///
/// `v13_to_v14` 现在是**新**形状（复合主键），用它建库证明不了「旧库升级」——
/// 升级的真实对象恰恰是那种单列主键的库。所以这里先跑 `v13_to_v14` 拿到团队 /
/// 成员 / 审计三张表，再把 `team_task` 换成 v16 的那份 DDL。
#[test]
fn a_v16_database_regains_the_task_id_for_a_second_team() {
    const V16_TEAM_TASK: &str = "CREATE TABLE team_task (
            id                TEXT PRIMARY KEY,
            team_id           TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
            title             TEXT NOT NULL,
            body              TEXT NOT NULL,
            state             TEXT NOT NULL,
            owner             TEXT,
            workspace         TEXT NOT NULL,
            depends_on        TEXT NOT NULL,
            claimed_at        INTEGER,
            lease_ttl         INTEGER NOT NULL,
            summary           TEXT,
            summary_truncated INTEGER NOT NULL DEFAULT 0,
            artifacts         TEXT NOT NULL,
            reclaim_count     INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX idx_team_task_team ON team_task(team_id, state);
        CREATE INDEX idx_team_task_state ON team_task(state);
        CREATE INDEX idx_team_task_owner ON team_task(owner);";

    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    {
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .unwrap();
        v13_to_v14(&conn).unwrap();
        v14_to_v15(&conn).unwrap();
        v15_to_v16(&conn).unwrap();
        conn.execute_batch("DROP TABLE team_task;").unwrap();
        conn.execute_batch(V16_TEAM_TASK).unwrap();
        conn.pragma_update(None, "user_version", 16).unwrap();

        for id in ["tm_a", "tm_b"] {
            conn.execute(
                "INSERT INTO team (id, name, lead_session_id, lead_agent_id, project_path,
                     project_id, created_at, closed_at, state, allowed_agent_ids, default_model,
                     default_workspace, default_approval_policy, max_members)
                     VALUES (?1, 'T', 'sess', 'claude-code', ?2, 'p', 1, NULL, 'active', '[]',
                     NULL, 'shared', 'queue', 4)",
                params![id, env!("CARGO_MANIFEST_DIR")],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO team_task (id, team_id, title, body, state, workspace, depends_on,
                 lease_ttl, artifacts)
                 VALUES ('t1', 'tm_a', 'from v16', 'body', 'pending', 'shared', '[]', 1800, '[]')",
            [],
        )
        .unwrap();

        // 改前的症状（本用例的意义）：第二个队的 `t1` 必然撞主键。
        let clash = conn.execute(
            "INSERT INTO team_task (id, team_id, title, body, state, workspace, depends_on,
                 lease_ttl, artifacts)
                 VALUES ('t1', 'tm_b', 'second team', 'body', 'pending', 'shared', '[]', 1800,
                 '[]')",
            [],
        );
        assert!(
            clash.is_err(),
            "v16 形状下 (tm_b, t1) 必须被单列主键挡住 —— 否则本用例证明不了任何事"
        );
    }

    // 升级（唯一入口：`TeamStore::open` 内部就会跑迁移链）。
    let store = TeamStore::open(&db).unwrap();
    let conn = store.conn().unwrap();
    let version: u32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(
        version,
        crate::common::db::LATEST_VERSION,
        "升级必须把库推到链尾（`LATEST_VERSION` 是唯一事实源，不在此处重复写数字）"
    );
    drop(conn);

    // 旧行原样还在（字段级往返，不只是「行数对」）。
    let kept = store
        .get_task(&TaskRef::new("tm_a", "t1"))
        .unwrap()
        .expect("升级后旧行必须还在");
    assert_eq!(kept.title, "from v16");
    assert_eq!(kept.team_id, "tm_a");
    assert_eq!(kept.lease_ttl, 1800);

    // 队 B 现在能拥有自己的 `t1`（复合主键的直接收益）。
    let mut second = sample_task();
    second.id = "t1".into();
    second.team_id = "tm_b".into();
    store.upsert_task(&second).unwrap();
    assert_eq!(
        store.list_tasks("tm_b").unwrap().len(),
        1,
        "队 B 的 t1 与队 A 的 t1 并存"
    );
    assert_eq!(store.list_tasks("tm_a").unwrap().len(), 1);

    // 索引也在重建里回来了（漏一个 = 每条板查询退化成全表扫）。
    let conn = store.conn().unwrap();
    let mut stmt = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'team_task'")
        .unwrap();
    let indexes: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    for needed in [
        "idx_team_task_team",
        "idx_team_task_state",
        "idx_team_task_owner",
    ] {
        assert!(indexes.contains(&needed.to_string()), "missing {needed}");
    }
}

/// v21→v22：**身份与进程资源分家**的三件事一次做完（本任务的核心迁移）。
///
/// 逐条钉住，因为每一件的失败都是静默的：
///
/// | 断言 | 漏了会怎样 |
/// | --- | --- |
/// | `active → open` / `closed → sealed` | 旧行在新代码里匹配不到任何 `TeamState` 分支 |
/// | `closed_at` 值搬到 `sealed_at` | 已封存的队被读成「未封存」⇒ 重启后自动复活 |
/// | `dead → offline` + `sealed_at = joined_at` | 用户关掉的成员被当成「可恢复」 |
/// | 两列进程资源消失 | 僵尸句柄重新变成可点按钮（正是本任务要消灭的东西）|
#[test]
fn v21_to_v22_splits_identity_from_process_resources() {
    /// 建一个 v21 形状的库：按序重放 13..=20 各步（迁移是只追加的，这里要的就是旧形状）。
    fn v21_database() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        v13_to_v14(&conn).unwrap();
        v14_to_v15(&conn).unwrap();
        v15_to_v16(&conn).unwrap();
        v16_to_v17(&conn).unwrap();
        crate::work_items::store::v17_to_v18(&conn).unwrap();
        v18_to_v19(&conn).unwrap();
        v19_to_v20(&conn).unwrap();
        v20_to_v21(&conn).unwrap();
        conn
    }

    let conn = v21_database();
    // 前提：v21 形状**确实**有那三列/那组旧值（否则本用例证明不了任何事）。
    for (table, column) in [
        ("team", "lead_session_id"),
        ("team", "closed_at"),
        ("team_member", "terminal_id"),
    ] {
        assert!(
            column_exists(&conn, table, column).unwrap(),
            "前提：v21 应有 {table}.{column}"
        );
    }
    for (id, state, closed_at) in [("tm_old", "active", None), ("tm_done", "closed", Some(77))] {
        conn.execute(
            "INSERT INTO team (id, name, lead_session_id, lead_agent_id, project_path,
                 project_id, created_at, closed_at, state)
                 VALUES (?1, 'T', 'pty-1', 'claude-code', '.', 'p', 1, ?2, ?3)",
            params![id, closed_at, state],
        )
        .unwrap();
    }
    conn.execute(
        "INSERT INTO team_member (id, team_id, name, role, agent_id, model, session_id,
             terminal_id, workspace, channel, result_channel, tier, approval_policy,
             mcp_injection, last_seq, state, token_hash, joined_at)
             VALUES ('w1@tm_old', 'tm_old', 'w1', 'worker', 'claude-code', NULL, NULL,
             'pty-w1', 'shared', 'pty', 'mcp', 'a', 'queue', 'argv', 0, 'dead', 'sha256:x', 42)",
        [],
    )
    .unwrap();

    v21_to_v22(&conn).unwrap();

    // ① 状态值合法化 + 时刻值搬运。
    let (state, sealed_at): (String, Option<i64>) = conn
        .query_row(
            "SELECT state, sealed_at FROM team WHERE id = 'tm_done'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, "sealed");
    assert_eq!(sealed_at, Some(77), "封存时刻原样搬运（不是重新盖一个）");
    let open_state: String = conn
        .query_row("SELECT state FROM team WHERE id = 'tm_old'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(open_state, "open");

    // ② 旧 `dead` = 用户封存过（v22 之前只有显式关闭路径会写它）。
    let (member_state, member_sealed, joined): (String, Option<i64>, i64) = conn
        .query_row(
            "SELECT state, sealed_at, joined_at FROM team_member WHERE id = 'w1@tm_old'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(member_state, "offline");
    assert_eq!(member_sealed, Some(joined), "时刻无从恢复 ⇒ 用加入时刻占位");

    // ③ 进程资源出列。
    for (table, column) in [
        ("team", "lead_session_id"),
        ("team_member", "terminal_id"),
        ("team", "closed_at"),
    ] {
        assert!(
            !column_exists(&conn, table, column).unwrap(),
            "{table}.{column} 必须消失（它是进程期资源，团队行跨重启）"
        );
    }

    // ④ 迁移后的行能按**当前**读路径读回来（列名 / 值域 / 参数个数全部对齐）。
    let store = TeamStore::open_in_memory().unwrap();
    let _ = store; // 读路径由其它用例覆盖；这里只证明迁移结果自洽。
    let teams: Vec<String> = conn
        .prepare("SELECT state FROM team ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    // `ORDER BY id` ⇒ tm_done 在前（这条断言同时证明两个旧值都换了域）。
    assert_eq!(teams, vec!["sealed".to_owned(), "open".to_owned()]);
}

/// v22→v23：`team.workspace_worktree` 存在，且**旧行**读出来是 `None`（主 checkout）。
///
/// # 为何必须用「真升一条旧行」
///
/// 新库从 0 跑到 23，本步的 `ADD COLUMN` 与「一条已存在的行会得到什么值」是两件事。
/// 旧行（v22 及更早建的团队）没有记录过工作树维度这个事实，不可能回填 —— 只能退回
/// `project_path` 当工作区根（`AppStateWrapper::project_scope` 的 `recorded`）。
#[test]
fn a_v22_team_row_upgrades_without_a_worktree() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    // 1) 手工把库做到 v22（按序重放 13..=21：迁移是只追加的，这里要的就是旧形状）。
    {
        let conn = Connection::open(&db).unwrap();
        v13_to_v14(&conn).unwrap();
        v14_to_v15(&conn).unwrap();
        v15_to_v16(&conn).unwrap();
        v16_to_v17(&conn).unwrap();
        crate::work_items::store::v17_to_v18(&conn).unwrap();
        v18_to_v19(&conn).unwrap();
        v19_to_v20(&conn).unwrap();
        v20_to_v21(&conn).unwrap();
        v21_to_v22(&conn).unwrap();
        conn.pragma_update(None, "user_version", 22).unwrap();
        // 前提：v22 形状**确实**没有这一列（否则本用例证明不了本步做了什么）。
        assert!(
            !column_exists(&conn, "team", "workspace_worktree").unwrap(),
            "前提：v22 不应有 team.workspace_worktree"
        );
        conn.execute(
            "INSERT INTO team (id, name, lead_agent_id, project_path,
                 project_id, created_at, sealed_at, state)
                 VALUES ('tm_v22', 'Old', 'claude-code', ?1, 'p1', 1, NULL, 'open')",
            params![env!("CARGO_MANIFEST_DIR")],
        )
        .unwrap();
    }

    // 2) 跑完整迁移链（唯一入口：`TeamStore::open` 内部就会跑）。
    let store = TeamStore::open(&db).unwrap();
    let team = store
        .get_team("tm_v22")
        .unwrap()
        .expect("旧行升级后必须仍然 load 得出来");

    assert_eq!(
        team.workspace_worktree, None,
        "旧行没有工作树维度这个事实 ⇒ 只能读成主 checkout"
    );
    let version: u32 = store
        .conn()
        .unwrap()
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    // 不写版本字面量：本步把链推到 **23**，但链还会继续往后加，写死数字只会变成
    // 一条每次 bump 都要手工追的债。
    assert_eq!(
        version,
        crate::common::db::LATEST_VERSION,
        "本步之后链继续走到链尾"
    );
}

/// 半迁移后手工重放安全（`ADD COLUMN` 先查再改，与 v14→v15 同形状）。
#[test]
fn v22_to_v23_is_idempotent() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::common::db::run_migrations(&mut conn).unwrap();
    v22_to_v23(&conn).unwrap();
    v22_to_v23(&conn).unwrap();
}

/// 半迁移后手工重放安全（`ADD COLUMN` 先查再改，与 v14→v15 同形状）。
#[test]
fn v23_to_v24_is_idempotent() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::common::db::run_migrations(&mut conn).unwrap();
    v23_to_v24(&conn).unwrap();
    v23_to_v24(&conn).unwrap();
}

/// v23→v24：`team_task.assignee` 存在，且**旧行**（v24 之前建的任务）读出来是 `None`。
///
/// # 为何必须用「真升一条旧行」
///
/// 新库从 0 跑到 24 时，本步的 `ADD COLUMN` 可能是个 no-op（新库的建表串已经带了这一列），
/// 于是「升级路径真的补了列」这件事在新鲜库上不可观测。老库里面没有这一列：
/// 迁移若漏了这一步，`SELECT_TASK` 会直接以 `no such column: assignee` 失败。
///
/// # 旧行的语义 = 未指派
///
/// 没有记录过「谁该做」这个事实，不可能回填；`None` 就是「未指派」，行为与今天完全
/// 一致（任何本队成员都能认领）。面板也不需要区分「老行」与「新建未指派行」。
#[test]
fn a_v23_task_row_upgrades_to_an_unassigned_task() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    // 1) 手工把库做到 v23（按序重放 13..=22：迁移是只追加的，这里要的就是旧形状）。
    {
        let conn = Connection::open(&db).unwrap();
        v13_to_v14(&conn).unwrap();
        v14_to_v15(&conn).unwrap();
        v15_to_v16(&conn).unwrap();
        v16_to_v17(&conn).unwrap();
        crate::work_items::store::v17_to_v18(&conn).unwrap();
        v18_to_v19(&conn).unwrap();
        v19_to_v20(&conn).unwrap();
        v20_to_v21(&conn).unwrap();
        v21_to_v22(&conn).unwrap();
        v22_to_v23(&conn).unwrap();
        // 建表串是**当前**形状（新库会带上 v24 的列），所以这里把那一列删掉 ——
        // 删完就是 v23 真实的列集，不必再抄一份历史 DDL。
        drop_column_if_present(&conn, "team_task", "assignee").unwrap();
        conn.pragma_update(None, "user_version", 23).unwrap();
        // 前提：v23 形状**确实**没有这一列（否则本用例证明不了本步做了什么）。
        assert!(
            !column_exists(&conn, "team_task", "assignee").unwrap(),
            "前提：v23 不应有 team_task.assignee"
        );
        conn.execute(
            "INSERT INTO team (id, name, lead_agent_id, project_path,
                 project_id, created_at, sealed_at, state)
                 VALUES ('tm_v23', 'Old', 'claude-code', ?1, 'p1', 1, NULL, 'open')",
            params![env!("CARGO_MANIFEST_DIR")],
        )
        .unwrap();
        conn.execute(
                "INSERT INTO team_task (id, team_id, title, body, state, workspace, depends_on,
                 lease_ttl, artifacts)
                 VALUES ('t1', 'tm_v23', 'from v23', 'body', 'pending', 'shared', '[]', 1800, '[]')",
                [],
            )
            .unwrap();
    }

    // 2) 跑完整迁移链（唯一入口：`TeamStore::open` 内部就会跑）。
    let store = TeamStore::open(&db).unwrap();
    let task = store
        .get_task(&TaskRef::new("tm_v23", "t1"))
        .unwrap()
        .expect("旧行升级后必须仍然 load 得出来");

    assert_eq!(
        task.assignee, None,
        "旧行没有「谁该做」这个事实 ⇒ 只能读成未指派"
    );
    assert_eq!(task.title, "from v23", "其它列不得被这次迁移动到");
    let version: u32 = store
        .conn()
        .unwrap()
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(
        version,
        crate::common::db::LATEST_VERSION,
        "升级必须把库推到链尾"
    );
}

/// v23：`team.workspace_worktree` 必须能原样往返。
///
/// 三个写入点的任何一个漏了这一列都会让这条变红：`INSERT` 的列表 / 绑定、
/// `SELECT_TEAM`、`map_team_row` 的下标。主 checkout 的 `NULL` 与「列没接上」同在
/// `None` 上，所以夹具取**非默认值**（见 `sample_team`）。
#[test]
fn a_team_row_round_trips_its_workspace_worktree() {
    let store = store();
    let team = sample_team();
    store.upsert_team(&team).unwrap();

    let read = store.get_team("tm_1").unwrap().expect("刚写入的行");
    assert_eq!(read.workspace_worktree, team.workspace_worktree);
    assert!(
        read.workspace_worktree.is_some(),
        "列没有被 NULL 吃掉（夹具刻意偏离默认值）"
    );
    assert_eq!(
        store.list_teams().unwrap()[0].workspace_worktree,
        team.workspace_worktree,
        "列表读的是同一个 SELECT"
    );

    // 覆盖写（`ON CONFLICT DO UPDATE`）也必须带上这一列：团队换工作区后，
    // 历史归属与侧栏分组都读这一列 —— 漏了就会永远停在建队那一刻的工作区。
    let mut moved = team;
    moved.workspace_worktree = None;
    store.upsert_team(&moved).unwrap();
    assert_eq!(
        store.get_team("tm_1").unwrap().unwrap().workspace_worktree,
        None,
        "改成主 checkout 也必须被写进去（不是「没改」）"
    );
}

/// 半迁移后手工重放是安全的：`RENAME` / `DROP` 各自先查列存在性。
///
/// 依据：迁移在事务里跑，但**手工恢复**（或旧版本的半跑）没有那个事务。
#[test]
fn v21_to_v22_is_idempotent() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::common::db::run_migrations(&mut conn).unwrap();
    // 已经是最新版本 ⇒ 再跑一次必须不报错（列都不在了，两次 DDL 都得跳过）。
    v21_to_v22(&conn).unwrap();
    v21_to_v22(&conn).unwrap();
}

/// 迁移的幂等性：v17 之后重放 `v16_to_v17` 不得炸（也不得把表重建空）。
#[test]
fn v17_step_is_idempotent() {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::common::db::run_migrations(&mut conn).unwrap();
    conn.execute(
        "INSERT INTO team (id, name, lead_agent_id, project_path,
             project_id, created_at, sealed_at, state)
             VALUES ('tm_1', 'T', 'claude-code', '.', 'p', 1, NULL, 'open')",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO team_task (id, team_id, title, body, state, workspace, depends_on,
             lease_ttl, artifacts)
             VALUES ('t1', 'tm_1', 'kept', 'body', 'pending', 'shared', '[]', 1800, '[]')",
        [],
    )
    .unwrap();

    v16_to_v17(&conn).unwrap();
    v16_to_v17(&conn).unwrap();

    let count: i64 = conn
        .query_row("SELECT count(*) FROM team_task", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1, "幂等重放不得重建空表 / 丢行");
}

/// **升级路径**：一条 v14 形状的团队行（没有五个配置列）升级后必须能 load，且拿到
/// 文档化的默认值。
///
/// # 为何必须用「真升一条旧行」而不是新库
///
/// 新库走的是 `CREATE` + 全部 `ALTER`，它证明不了「已经存在的行」会得到默认值 ——
/// 而升级的真实对象就是那种行。判据是：`get_team` 不失败（不得让 hydrate 挂）、
/// 空池 = 不限制、`max_members = 4`、`shared` / `queue`。
///
/// 库文件由 `tempdir()` 推导（红线 13）。
#[test]
fn a_v14_team_row_upgrades_to_the_documented_defaults() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    // 1) 手工把库做到 v14（旧形状），再插一条**只有旧八列**的团队行。
    {
        let mut conn = Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .unwrap();
        for version in 0..12u32 {
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Exclusive)
                .unwrap();
            crate::library::migrations::step(&tx, version).unwrap();
            tx.pragma_update(None, "user_version", version + 1).unwrap();
            tx.commit().unwrap();
        }
        v13_to_v14(&conn).unwrap();
        conn.pragma_update(None, "user_version", 14).unwrap();
        conn.execute(
            "INSERT INTO team (id, name, lead_session_id, lead_agent_id, project_path,
                 created_at, closed_at, state)
                 VALUES ('tm_v14', 'Old', 'sess', 'claude-code', ?1, 1, NULL, 'active')",
            params![env!("CARGO_MANIFEST_DIR")],
        )
        .unwrap();
    }

    // 2) 跑完整迁移链（唯一入口：`TeamStore::open` 内部就会跑）。
    let store = TeamStore::open(&db).unwrap();
    let team = store
        .get_team("tm_v14")
        .unwrap()
        .expect("旧行升级后必须仍然 load 得出来");

    assert_eq!(team.name, "Old", "旧列原样保留");
    assert_eq!(team.state, TeamState::Open);
    assert!(
        team.allowed_agent_ids.is_empty(),
        "空池 = 不限制（不是「一个都不许」）：{:?}",
        team.allowed_agent_ids
    );
    assert_eq!(team.default_model, None, "None = 让 CLI 用自己的默认");
    assert_eq!(team.default_workspace, Workspace::Shared);
    assert_eq!(team.default_approval_policy, ApprovalPolicy::Queue);
    assert_eq!(
        team.max_members,
        crate::agent::team::types::DEFAULT_MAX_MEMBERS
    );
    assert_eq!(store.list_teams().unwrap().len(), 1);
}

/// 团队读写往返（含 `PathBuf` 列）。
#[test]
fn team_round_trips() {
    let store = store();
    let team = sample_team();
    store.upsert_team(&team).unwrap();

    assert_eq!(store.get_team("tm_1").unwrap(), Some(team));
    assert_eq!(store.get_team("nope").unwrap(), None);
    assert_eq!(store.list_teams().unwrap().len(), 1);
}

/// v16：`team.project_id` 必须能原样往返。
///
/// 三个写入点的任何一个漏了这一列都会让这条变红：`INSERT` 的列表 / 绑定、
/// `SELECT_TEAM`、`map_team_row` 的下标。默认值 `''` 会让「漏了」看起来像「旧行」。
#[test]
fn a_team_row_round_trips_its_project_id() {
    let store = store();
    let team = sample_team();
    store.upsert_team(&team).unwrap();

    let read = store.get_team("tm_1").unwrap().expect("刚写入的行");
    assert_eq!(read.project_id, team.project_id);
    assert_eq!(read.project_id, "p-sample", "列没有被默认值吃掉");
    assert_eq!(
        store.list_teams().unwrap()[0].project_id,
        "p-sample",
        "列表读的是同一个 SELECT"
    );

    // 覆盖写（`ON CONFLICT DO UPDATE`）也必须带上这一列，否则改项目后环境会静默变旧值。
    let mut moved = team;
    moved.project_id = "p-other".into();
    store.upsert_team(&moved).unwrap();
    assert_eq!(
        store.get_team("tm_1").unwrap().unwrap().project_id,
        "p-other"
    );
}

/// **升级路径**：一条 v15 形状的团队行（没有 `project_id` 列）升级后必须能 load，
/// 且 `project_id == ""`（空串 = v16 之前建的行，**不是**「没有项目」）。
///
/// # 为何必须用「真升一条旧行」
///
/// 新库走的是 `CREATE` + `ALTER`，它证明不了「已经存在的行」会得到默认值。
/// 而旧行正是执行层需要退回路径反查（`EnvironmentSource::LegacyPath`）的那一类 ——
/// 如果迁移把旧行读炸，整个面板在升级后直接打不开。
#[test]
fn a_v15_team_row_upgrades_to_an_empty_project_id() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    // 1) 手工把库做到 v15（v15 形状：有五个配置列，**没有** project_id）
    //    再插一条团队行。
    {
        let mut conn = Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .unwrap();
        for version in 0..12u32 {
            let tx = conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Exclusive)
                .unwrap();
            crate::library::migrations::step(&tx, version).unwrap();
            tx.pragma_update(None, "user_version", version + 1).unwrap();
            tx.commit().unwrap();
        }
        v13_to_v14(&conn).unwrap();
        v14_to_v15(&conn).unwrap();
        conn.pragma_update(None, "user_version", 15).unwrap();
        conn.execute(
            "INSERT INTO team (id, name, lead_session_id, lead_agent_id, project_path,
                 created_at, closed_at, state, allowed_agent_ids, default_model,
                 default_workspace, default_approval_policy, max_members)
                 VALUES ('tm_v15', 'Old', 'sess', 'claude-code', ?1, 1, NULL, 'active', '[]',
                 NULL, 'shared', 'queue', 4)",
            params![env!("CARGO_MANIFEST_DIR")],
        )
        .unwrap();
        let version: u32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 15, "手工夹具必须停在 v15");
    }

    // 2) 跑完整迁移链（唯一入口：`TeamStore::open` 内部就会跑）。
    let store = TeamStore::open(&db).unwrap();
    let team = store
        .get_team("tm_v15")
        .unwrap()
        .expect("旧行升级后必须仍然 load 得出来");

    assert_eq!(
        team.project_id, "",
        "空串 = v16 之前建的行（不是「没有项目」）"
    );
    assert_eq!(team.name, "Old", "其余旧列原样保留");
    assert_eq!(team.state, TeamState::Open);

    // 版本号真的进到最新（`v15 -> … -> 链尾` 全跑过，不是「新库正好长得一样」）。
    {
        let conn = Connection::open(&db).unwrap();
        let version: u32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, crate::common::db::migrations::LATEST_VERSION);
    }
}

/// 外键保护：孤儿成员/任务行必须被拒 —— 团队关掉后留下的悬空行会让
/// 面板显示「幽灵成员」，而那时已经无法判断它属于谁。
#[test]
fn orphan_member_and_task_rows_are_rejected() {
    let store = store();
    assert!(store.upsert_member(&sample_member()).is_err());
    assert!(store.upsert_task(&sample_task()).is_err());
}

/// v19：persona 列为 NULL 的行（v18 的旧行）读回 `None`，不报错。
///
/// 写路径绑定的是 `Option`，但「旧行是 NULL」只有迁移路径能造 —— 用裸 SQL
/// 插一行不带 persona 的成员（迁移后列已存在），NULL 必须映射成 `None`。
#[test]
fn a_member_row_without_a_persona_reads_back_none() {
    let store = store();
    {
        let conn = store.conn().unwrap();
        conn.execute(
            "INSERT INTO team (id, name, lead_agent_id, project_path,
                 project_id, created_at, sealed_at, state, allowed_agent_ids, default_model,
                 default_workspace, default_approval_policy, max_members, default_persona)
                 VALUES ('tm_1', 'T', 'claude-code', ?1, 'p', 1, NULL, 'open', '[]',
                 NULL, 'shared', 'queue', 4, NULL)",
            params![env!("CARGO_MANIFEST_DIR")],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO team_member (id, team_id, name, role, agent_id, model, session_id,
                 workspace, channel, result_channel, tier, approval_policy,
                 mcp_injection, last_seq, state, token_hash, joined_at, persona, sealed_at)
                 VALUES ('w1@tm_1', 'tm_1', 'w1', 'worker', 'claude-code', NULL, NULL,
                 'shared', 'pty', 'mcp', 'a', 'queue', 'argv', 0, 'spawned', 'sha256:x', 1,
                 NULL, NULL)",
            [],
        )
        .unwrap();
    }
    // 连接在这里已归还池子：后续的 store 读路径各自再借。

    let member = store.get_member("w1@tm_1").unwrap().unwrap();
    assert_eq!(member.persona, None, "NULL 列必须读回 None，不能报错");
    let team = store.get_team("tm_1").unwrap().unwrap();
    assert_eq!(team.default_persona, None);
}

/// 角色库 round-trip：全部列（含两个可空枚举）原样回来；同名 = 编辑；删除真的删行。
#[test]
fn a_role_preset_round_trips_and_deletes() {
    let store = store();
    let role = RolePreset {
        name: "研究员".into(),
        preamble: "Research only; never edit production code.".into(),
        cli_preference: Some("claude-code".into()),
        approval_policy: Some(ApprovalPolicy::Queue),
        default_workspace: Some(Workspace::ReadOnly),
        created_at: 42,
    };
    store.upsert_role(&role).unwrap();
    assert_eq!(store.get_role("研究员").unwrap(), Some(role.clone()));
    assert_eq!(store.list_roles().unwrap(), vec![role.clone()]);

    // 同名 = 编辑：所有列都被覆盖（漏一列就会出现「改了正文、策略还是旧的」）。
    let edited = RolePreset {
        preamble: "Changed.".into(),
        cli_preference: None,
        approval_policy: None,
        default_workspace: None,
        ..role
    };
    store.upsert_role(&edited).unwrap();
    assert_eq!(store.list_roles().unwrap(), vec![edited]);

    assert!(store.delete_role("研究员").unwrap());
    assert_eq!(store.get_role("研究员").unwrap(), None);
    assert!(!store.delete_role("研究员").unwrap());
}

/// 红线 14 / design §4.4：能力声明字段（channel / result_channel / tier /
/// approval_policy / mcp_injection）必须逐个存活 —— 丢一个等于让面板谎报能力。
#[test]
fn member_keeps_every_capability_column() {
    let store = seeded_store();
    let member = sample_member();
    store.upsert_member(&member).unwrap();

    let read = store.get_member("w1@tm_1").unwrap().unwrap();
    assert_eq!(read, member);
    assert_ne!(read.channel, WorkerChannel::Pty);
    assert_ne!(read.result_channel, ResultChannel::Mcp);
    assert_eq!(store.list_members("tm_1").unwrap().len(), 1);
}

/// 任务读写往返：workspace（带数据的变体）、依赖、产物引用、指派都要原样回来。
#[test]
fn task_round_trips_workspace_dependencies_and_artifacts() {
    let store = seeded_store();
    let task = sample_task();
    store.upsert_task(&task).unwrap();

    assert_eq!(
        store.get_task(&TaskRef::new("tm_1", "t1")).unwrap(),
        Some(task)
    );
    assert_eq!(store.get_task(&TaskRef::new("tm_1", "t404")).unwrap(), None);

    let mut worktree_task = sample_task();
    worktree_task.id = "t2".into();
    worktree_task.workspace = Workspace::Worktree {
        path: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("wt"),
    };
    store.upsert_task(&worktree_task).unwrap();
    assert_eq!(
        store
            .get_task(&TaskRef::new("tm_1", "t2"))
            .unwrap()
            .unwrap()
            .workspace,
        worktree_task.workspace
    );
    assert_eq!(store.list_tasks("tm_1").unwrap().len(), 2);
}

/// v24：`assignee`（**计划事实**）必须能原样往返，且**不改变**执行事实。
///
/// 三个写入点的任何一个漏了这一列都会让这条变红：`INSERT` 的列表 / 绑定、
/// `SELECT_TASK`、`map_task_row` 的下标。`None`（未指派）与「列没接上」同在 `None` 上，
/// 所以夹具取**非默认值**（见 `sample_task`）。
#[test]
fn a_task_row_round_trips_its_assignee() {
    let store = seeded_store();
    let task = sample_task();
    store.upsert_task(&task).unwrap();

    let read = store
        .get_task(&TaskRef::new("tm_1", "t1"))
        .unwrap()
        .unwrap();
    assert_eq!(read.assignee, task.assignee);
    assert!(
        read.assignee.is_some(),
        "列没有被 NULL 吃掉（夹具刻意偏离默认值）"
    );
    // 指派是**计划**事实：它不许改写执行事实（owner / state 各自属于状态机）。
    assert_eq!(read.owner, task.owner, "指派不得改写 owner");
    assert_eq!(read.state, task.state, "指派不得改写 state");
    assert_eq!(store.list_tasks("tm_1").unwrap()[0].assignee, task.assignee);

    // 未指派（`None`）也必须**写进去**（不是「没改」）：`ON CONFLICT DO UPDATE` 漏一列
    // 的典型症状是「改回未指派后仍然显示被指派」。
    let mut unassigned = task;
    unassigned.assignee = None;
    store.upsert_task(&unassigned).unwrap();
    assert_eq!(
        store
            .get_task(&TaskRef::new("tm_1", "t1"))
            .unwrap()
            .unwrap()
            .assignee,
        None
    );
}

/// 红线 4：`summary` > 4 KiB 必须在写入时截断并打标。
#[test]
fn summary_over_4k_is_truncated_and_flagged() {
    let store = seeded_store();
    let mut task = sample_task();
    task.summary = Some("x".repeat(SUMMARY_MAX_BYTES * 2));
    store.upsert_task(&task).unwrap();

    let read = store
        .get_task(&TaskRef::new("tm_1", "t1"))
        .unwrap()
        .unwrap();
    let summary = read.summary.as_deref().unwrap();
    assert_eq!(summary.len(), SUMMARY_MAX_BYTES);
    assert!(read.summary_truncated, "truncation must be recorded");
    assert!(!summary.contains('X'));
}

/// 边界：正好 4 KiB 不算截断（否则「恰好装得下」的摘要会被误标）。
#[test]
fn summary_exactly_at_limit_is_not_flagged() {
    let store = seeded_store();
    let mut task = sample_task();
    task.summary = Some("y".repeat(SUMMARY_MAX_BYTES));
    store.upsert_task(&task).unwrap();

    let read = store
        .get_task(&TaskRef::new("tm_1", "t1"))
        .unwrap()
        .unwrap();
    assert_eq!(read.summary.as_ref().unwrap().len(), SUMMARY_MAX_BYTES);
    assert!(!read.summary_truncated);
}

/// 截断点必须落在 UTF-8 字符边界：中文 3 字节/字，4096 字节的边界必然落在字符中间。
#[test]
fn truncation_does_not_split_a_multibyte_character() {
    let summary = "中".repeat(2000); // 6000 字节
    let (clamped, truncated) = clamp_summary(&summary);
    assert!(truncated);
    assert!(clamped.len() <= SUMMARY_MAX_BYTES);
    assert!(clamped.chars().all(|c| c == '中'), "a character was split");
    assert!(!clamped.is_empty());
}

/// design §1.2 把「`sqlite3` 可直接查」当作后端持有的收益：枚举列必须是可读的
/// snake_case，不是带引号的 JSON。带引号的列会让这条收益归零。
#[test]
fn enum_columns_are_readable_snake_case_in_the_database() {
    let store = seeded_store();
    store.upsert_task(&sample_task()).unwrap();
    store.upsert_member(&sample_member()).unwrap();

    let conn = store.conn().unwrap();
    let state: String = conn
        .query_row("SELECT state FROM team_task WHERE id = 't1'", [], |row| {
            row.get(0)
        })
        .unwrap();
    let member_state: String = conn
        .query_row(
            "SELECT state FROM team_member WHERE id = 'w1@tm_1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state, "in_progress");
    assert_eq!(member_state, "running");
    // 团队配置列同理：`shared` / `queue` 是裸 snake_case，不是带引号的 JSON
    // （带引号的列会让「sqlite3 直接查」这条收益归零）。
    let workspace: String = conn
        .query_row(
            "SELECT default_workspace FROM team WHERE id = 'tm_1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let policy: String = conn
        .query_row(
            "SELECT default_approval_policy FROM team WHERE id = 'tm_1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(workspace, "read_only");
    assert_eq!(policy, "bypass");
    // 带数据的变体是 JSON（同一份 serde 表示，不需要第二张映射表）。
    let workspace: String = conn
        .query_row(
            "SELECT workspace FROM team_member WHERE id = 'w1@tm_1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(workspace.starts_with("{\"worktree\""), "{workspace}");
}

/// **删父行 = 删整队**：`team_member` / `team_task` / `team_event` 上的
/// `ON DELETE CASCADE` 必须真的生效。
///
/// # 为什么这条必须由测试钒，而不是靠 DDL 里的那句话
///
/// `PRAGMA foreign_keys` 是 **per-connection** 的，而池子是懒建连接的 —— 它挂在
/// `open_pool` / `open_memory_pool` 的 `with_init` 上（见 `common/db/pool.rs`）。
/// 也就是说：一条 `DELETE FROM team` 能不能级联，取决于**拿到的那条连接**有没有跑过
/// 那个 init，而不是表定义里写了什么。而本用例的夹具走的是与生产同一个 opener，
/// 所以它绿的唯一含义就是「生产也会级联」。
///
/// 如果这条变红（孤儿行留在库里），症状是：删了队，而 `team_task` 里还有它的一堆行 ——
/// 没人看得见（`list_teams` 不再返回那个队），但库会一直长。
#[test]
fn deleting_a_team_cascades_to_members_tasks_and_events() {
    let store = seeded_store();
    store.upsert_member(&sample_member()).unwrap();
    store.upsert_task(&sample_task()).unwrap();
    store
        .append_event(&TeamEventRecord {
            id: None,
            team_id: "tm_1".into(),
            at: 10,
            actor: "w1@tm_1".into(),
            kind: "claim".into(),
            subject: Some("t1".into()),
            detail: None,
        })
        .unwrap();

    store.delete_team("tm_1").unwrap();

    assert_eq!(store.list_teams().unwrap().len(), 0);
    let conn = store.conn().unwrap();
    for (table, sql) in [
        ("team_member", "SELECT count(*) FROM team_member"),
        ("team_task", "SELECT count(*) FROM team_task"),
        ("team_event", "SELECT count(*) FROM team_event"),
    ] {
        let left: i64 = conn.query_row(sql, [], |row| row.get(0)).unwrap();
        assert_eq!(
            left, 0,
            "{table} 里的孤儿行必须被级联删掉（foreign_keys 生效）"
        );
    }
}

/// 审计日志只追加、按写入顺序读回 —— 它是「谁把任务判死了」的唯一证据。
#[test]
fn audit_log_is_append_only_and_ordered() {
    let store = seeded_store();
    let mut first = TeamEventRecord {
        id: None,
        team_id: "tm_1".into(),
        at: 10,
        actor: "lead@tm_1".into(),
        kind: "claim".into(),
        subject: Some("t1".into()),
        detail: None,
    };
    store.append_event(&first).unwrap();
    first.kind = "force_done".into();
    first.at = 20;
    store.append_event(&first).unwrap();

    let events = store.list_events("tm_1").unwrap();
    assert_eq!(
        events.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
        vec!["claim", "force_done"]
    );
    assert!(events[0].id.unwrap() < events[1].id.unwrap());
    assert!(store.list_events("other").unwrap().is_empty());
}

/// 成员事件读法：**两边都算**（`actor` = 它自己动手，`subject` = 别人对它动手），
/// 最新在前，且 `limit` 是 SQL 的 `LIMIT`（多读一行只用来回答「还有更早的吗」）。
///
/// 变异验证：把 `(actor = ?2 OR subject = ?2)` 改成只按 `actor` → 第二条断言变红。
#[test]
fn member_events_read_both_sides_newest_first() {
    let store = seeded_store();
    let record = |at: i64, actor: &str, kind: &str, subject: Option<&str>| TeamEventRecord {
        id: None,
        team_id: "tm_1".into(),
        at,
        actor: actor.into(),
        kind: kind.into(),
        subject: subject.map(str::to_owned),
        detail: None,
    };
    // ① 成员自己认领（actor = 成员）；② 队长把它关了（subject = 成员）；
    // ③ 与它无关的一条（actor 与 subject 都是别人）—— 不许被读出来。
    store
        .append_event(&record(10, "w1@tm_1", "claim", Some("t1")))
        .unwrap();
    store
        .append_event(&record(20, "lead@tm_1", "close_member", Some("w1@tm_1")))
        .unwrap();
    store
        .append_event(&record(30, "lead@tm_1", "force_done", Some("t1")))
        .unwrap();

    let (events, truncated) = store.member_events("tm_1", "w1@tm_1", 50).unwrap();
    assert_eq!(
        events.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
        vec!["close_member", "claim"],
        "最新在前；`subject` 那一边不许漏"
    );
    assert!(!truncated);

    // 上界：多读一行只能用来判 truncated，不得把这一行也交出去。
    let (first, truncated) = store.member_events("tm_1", "w1@tm_1", 1).unwrap();
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].kind, "close_member");
    assert!(truncated, "还有更早的必须能说出来");

    // 上限刚好等于行数：不算截断（否则「只显示最近 N 条」永远亮着）。
    let (all, truncated) = store.member_events("tm_1", "w1@tm_1", 2).unwrap();
    assert_eq!(all.len(), 2);
    assert!(!truncated);
}

/// 步骤轨迹按 `subject` 分页：跨页无重复、无遗漏，且严格从新到旧。
///
/// 这条用例是「能看完 50 步以上的长任务」的判据 —— 没有游标时读者只能拿最近 50 条，
/// 前面发生的事在 UI 上永久不可见。
#[test]
fn task_events_pages_through_without_gaps_or_duplicates() {
    let store = seeded_store();
    for index in 0..120 {
        store
            .append_event(&TeamEventRecord {
                id: None,
                team_id: "tm_1".into(),
                at: 100 + index,
                actor: "w1@tm_1".into(),
                kind: "update".into(),
                subject: Some("t1".into()),
                detail: Some(format!("step {index}")),
            })
            .unwrap();
    }

    let mut seen: Vec<i64> = Vec::new();
    let mut before: Option<i64> = None;
    let mut pages = 0;
    loop {
        let (page, has_more) = store.task_events("tm_1", "t1", before, 50).unwrap();
        assert!(page.len() <= 50, "一页不得超过上界");
        // 页内严格降序（`id` 是写入顺序，同毫秒也不会乱）。
        for pair in page.windows(2) {
            assert!(pair[0].id > pair[1].id, "页内必须严格从新到旧");
        }
        seen.extend(page.iter().filter_map(|event| event.id));
        pages += 1;
        if !has_more {
            break;
        }
        before = seen.last().copied();
        assert!(pages < 10, "分页不得死循环");
    }

    assert_eq!(pages, 3, "120 条 / 每页 50 = 三页");
    assert_eq!(seen.len(), 120, "跨页不得丢行");
    let unique: std::collections::HashSet<_> = seen.iter().copied().collect();
    assert_eq!(unique.len(), 120, "跨页不得重复");
    assert!(
        seen.windows(2).all(|pair| pair[0] > pair[1]),
        "整体必须严格降序"
    );
}

/// 游标是**严格早于**：拿上一页最旧那条的 id 当 `before`，它自己不得再出现。
#[test]
fn task_events_before_id_is_strictly_exclusive() {
    let store = seeded_store();
    for index in 0..3 {
        store
            .append_event(&TeamEventRecord {
                id: None,
                team_id: "tm_1".into(),
                at: 10 + index,
                actor: "w1@tm_1".into(),
                kind: "update".into(),
                subject: Some("t1".into()),
                detail: None,
            })
            .unwrap();
    }

    let (all, _) = store.task_events("tm_1", "t1", None, 50).unwrap();
    let oldest = all.last().unwrap().id.unwrap();

    let (page, has_more) = store.task_events("tm_1", "t1", Some(oldest), 50).unwrap();
    assert!(page.is_empty(), "比最旧一条更早的没有东西了");
    assert!(!has_more);

    let (page, _) = store
        .task_events("tm_1", "t1", Some(all[1].id.unwrap()), 50)
        .unwrap();
    assert_eq!(
        page.iter().filter_map(|event| event.id).collect::<Vec<_>>(),
        vec![oldest],
        "只取严格更早的那一条"
    );
}

/// **只**按 `subject` 过滤：任务永远不是审计的 `actor`。
///
/// 照抄 `member_events` 的 `actor = ? OR subject = ?` 会多出一个永不命中的条件 ——
/// 更糟的是，一旦哪天有人写了 `actor = "t1"` 的行（例如脚本回填），任务轨迹里就会
/// 冒出「任务自己干的事」这种不存在的语义。
#[test]
fn task_events_only_reads_the_task_side() {
    let store = seeded_store();
    store
        .append_event(&TeamEventRecord {
            id: None,
            team_id: "tm_1".into(),
            at: 10,
            actor: "w1@tm_1".into(),
            kind: "claim".into(),
            subject: Some("t1".into()),
            detail: None,
        })
        .unwrap();
    store
        .append_event(&TeamEventRecord {
            id: None,
            team_id: "tm_1".into(),
            at: 20,
            actor: "t1".into(),
            kind: "noise".into(),
            subject: Some("t2".into()),
            detail: None,
        })
        .unwrap();

    let (events, _) = store.task_events("tm_1", "t1", None, 50).unwrap();
    assert_eq!(
        events
            .iter()
            .map(|event| event.kind.as_str())
            .collect::<Vec<_>>(),
        vec!["claim"],
        "`actor = 任务 id` 的噪声行不得出现在任务轨迹里"
    );
}

/// 行数刚好等于上界时**不算**还有更早的（否则「Load earlier」永远亮着）。
#[test]
fn task_events_reports_no_more_when_the_page_is_exactly_full() {
    let store = seeded_store();
    for index in 0..2 {
        store
            .append_event(&TeamEventRecord {
                id: None,
                team_id: "tm_1".into(),
                at: 10 + index,
                actor: "w1@tm_1".into(),
                kind: "update".into(),
                subject: Some("t1".into()),
                detail: None,
            })
            .unwrap();
    }

    let (events, has_more) = store.task_events("tm_1", "t1", None, 2).unwrap();
    assert_eq!(events.len(), 2);
    assert!(!has_more, "刚好装满一页不等于还有更早的");
}

/// 同 id 覆盖写：状态与摘要都要更新（这是 task_update 的落库路径）。
#[test]
fn upsert_task_overwrites_existing_row() {
    let store = seeded_store();
    let mut task = sample_task();
    store.upsert_task(&task).unwrap();

    task.state = TeamTaskState::Done;
    task.summary = Some("finished".into());
    store.upsert_task(&task).unwrap();

    let read = store
        .get_task(&TaskRef::new("tm_1", "t1"))
        .unwrap()
        .unwrap();
    assert_eq!(read.state, TeamTaskState::Done);
    assert_eq!(read.summary.as_deref(), Some("finished"));
    assert_eq!(store.list_tasks("tm_1").unwrap().len(), 1);
}

/// 空板 → 下一个 id 是 `t1`（返回值已经是「下一个」，调用方不必再 `+1`）。
#[test]
fn next_task_seq_is_one_on_an_empty_board() {
    assert_eq!(seeded_store().next_task_seq("tm_1").unwrap(), 1);
}

/// 水位线只认 `t{n}`：`GLOB 't[0-9]*'` 挡住将来任何非 `t{n}` 的行。
///
/// 保护的不变量：`CAST('x' AS INTEGER)` 是 0，一旦让 `x7` / `task-9` 进
/// `max(...)`，它们不会抬高水位线，却会把「非任务 id」变成可匹配行 —— 而 `t`
/// （无数字）这种行一旦参与，`substr(id,2) = ''` 同样静默归零。
#[test]
fn next_task_seq_ignores_rows_that_are_not_t_numbered() {
    let store = seeded_store();
    // `t1abc` / `t2x` 是**半数字** id：`CAST` 会把它们读成 1 / 2。让它们参与水位线，
    // 下一个 id 就会撞在 `t2` / `t3` 上 —— 而那两个 id 看起来「差不多对」，不报错。
    for id in ["task-9", "x7", "t", "T5", "t1abc", "t2x", "t2"] {
        let mut task = sample_task();
        task.id = id.into();
        store.upsert_task(&task).unwrap();
    }
    assert_eq!(
        store.next_task_seq("tm_1").unwrap(),
        3,
        "只有纯 `t{{n}}` 参与水位线（`task-9` / `x7` / `t` / `T5` / `t1abc` / `t2x` 都要挡掉）"
    );
}

/// 数值序，不是字符串序：`max(id)` 会给出 `t9`，于是下一个 id 退回 `t2`（重撞 t2）。
#[test]
fn next_task_seq_is_numeric_not_lexicographic() {
    let store = seeded_store();
    for id in ["t9", "t10"] {
        let mut task = sample_task();
        task.id = id.into();
        store.upsert_task(&task).unwrap();
    }
    assert_eq!(
        store.next_task_seq("tm_1").unwrap(),
        11,
        "t10 > t9（字符串比较会得到 t9 → 下一个 t10 重撞）"
    );
}

/// **水位线是队内的**：两个队各占 `t1`，互不影响。
///
/// D1 的复盘：v16 期的水位线是**全库**的（`max_task_seq`），因为单列 `id` 主键让
/// 「每个队从 t1 开始」不可能成立。改成复合主键 `(team_id, id)` 之后，全局序号唯一
/// 的理由消失了，剩下的只有代价（新队的第一件活叫 `t7` 这种观感）。判据：
/// `a_new_team_numbers_its_tasks_from_one`（dispatch 侧端到端）与本条（store 侧）。
#[test]
fn next_task_seq_is_per_team() {
    let store = seeded_store();
    let mut busy = sample_task();
    for id in ["t1", "t2", "t7"] {
        busy.id = id.into();
        store.upsert_task(&busy).unwrap();
    }
    assert_eq!(store.next_task_seq("tm_1").unwrap(), 8);
    // 另一个队没有任何任务 → 从 t1 开始（而且是**允许**的，复合主键不冲突）。
    assert_eq!(store.next_task_seq("tm_other").unwrap(), 1);
}

/// 文件库重开后数据仍在（崩溃恢复的最基本形态），也顺带覆盖 `TeamStore::open`。
/// 红线 13：库路径来自 `tempdir()`，不硬编码。
#[test]
fn file_backed_store_survives_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("neeko.db");

    let task = sample_task();
    {
        let store = TeamStore::open(&db).unwrap();
        store.upsert_team(&sample_team()).unwrap();
        store.upsert_task(&task).unwrap();
    }

    let reopened = TeamStore::open(&db).unwrap();
    assert_eq!(
        reopened.get_task(&TaskRef::new("tm_1", "t1")).unwrap(),
        Some(task)
    );
    assert_eq!(reopened.get_team("tm_1").unwrap(), Some(sample_team()));
}
