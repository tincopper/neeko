//! schema 迁移链：`team` / `team_member` / `team_task` / `team_role` / `team_event`。
//!
//! 版本号与事务由 [`crate::common::db::migrations`] 的既有序列负责；本文件只提供各步的
//! DDL 与「列是否已存在」的幂等判据。

use anyhow::Result;
use rusqlite::{params, Connection};

use crate::agent::team::types::DEFAULT_MAX_MEMBERS;

/// v13 -> v14：`team` / `team_member` / `team_task` / `team_event` + 索引。
///
/// 版本号进 / 事务回滚 / `user_version` 递增由 [`crate::common::db::migrations`] 的
/// 既有序列负责，这里**不写**自己的版本处理（写第二份就会分叉）。
///
/// `CREATE TABLE IF NOT EXISTS` 让本步骤在「半迁移后重跑」时安全：
/// 序列表只会重跑未提交的步骤，但幂等的 DDL 让手工重放也不会炸。
pub fn v13_to_v14(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        -- 团队：一名队长 + N 名成员 + 一块任务板。
        CREATE TABLE IF NOT EXISTS team (
            id              TEXT PRIMARY KEY,
            name            TEXT NOT NULL,
            lead_session_id TEXT NOT NULL,
            lead_agent_id   TEXT NOT NULL,
            project_path    TEXT NOT NULL,
            project_id      TEXT NOT NULL DEFAULT '',
            created_at      INTEGER NOT NULL,
            closed_at       INTEGER,
            state           TEXT NOT NULL
        );

        -- 成员：能力声明（channel / result_channel / tier / …）逐个落列，
        -- 丢掉一个就等于让面板谎报能力（红线 14）。
        CREATE TABLE IF NOT EXISTS team_member (
            id              TEXT PRIMARY KEY,
            team_id         TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
            name            TEXT NOT NULL,
            role            TEXT NOT NULL,
            agent_id        TEXT NOT NULL,
            model           TEXT,
            session_id      TEXT,
            terminal_id     TEXT,
            workspace       TEXT NOT NULL,
            channel         TEXT NOT NULL,
            result_channel  TEXT NOT NULL,
            tier            TEXT NOT NULL,
            approval_policy TEXT NOT NULL,
            mcp_injection   TEXT NOT NULL,
            last_seq        INTEGER NOT NULL,
            state           TEXT NOT NULL,
            token_hash      TEXT NOT NULL,
            joined_at       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_team_member_team ON team_member(team_id);
        CREATE INDEX IF NOT EXISTS idx_team_member_state ON team_member(team_id, state);

        -- 任务板：done 的唯一权威。summary 的 4 KiB 上限由 store 层截断（红线 4）。
        --
        -- **主键是 `(team_id, id)`**：`t1` 是**队内**标识符，每个队的板都从 `t1`
        -- 开始编号（见 `v16_to_v17`）。单列 `id` 主键会让第二个队的第一个任务
        -- 必然撞上别队的 `t1`。
        CREATE TABLE IF NOT EXISTS team_task (
            id                TEXT NOT NULL,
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
            reclaim_count     INTEGER NOT NULL DEFAULT 0,
            -- 计划事实（谁该做）；`owner` 是执行事实（谁在做）。v24 补列见 `v23_to_v24`。
            assignee          TEXT,
            PRIMARY KEY (team_id, id)
        );
        CREATE INDEX IF NOT EXISTS idx_team_task_team ON team_task(team_id, state);
        CREATE INDEX IF NOT EXISTS idx_team_task_state ON team_task(state);
        CREATE INDEX IF NOT EXISTS idx_team_task_owner ON team_task(owner);

        -- 审计：只追加。kind 是开集字符串（新增事件类别不该要求一次迁移）。
        CREATE TABLE IF NOT EXISTS team_event (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            team_id TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
            at      INTEGER NOT NULL,
            actor   TEXT NOT NULL,
            kind    TEXT NOT NULL,
            subject TEXT,
            detail  TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_team_event_team ON team_event(team_id, id);
        ",
    )?;
    Ok(())
}

/// v14 -> v15：团队配置进 `team` 行（候选池 / 默认 model / 默认工作区 / 默认审批 / 成员上限）。
///
/// # 五列全带默认值：旧行必须能读出来
///
/// 升级路径上唯一存在的数据就是**已建的团队行**。任何一列若 NOT NULL 却没有 DEFAULT，
/// `ALTER TABLE` 会在第一个旧行上失败 —— 那是「升级后打不开面板」级别的故障。所以
/// 除 `default_model`（语义就是可空）以外一律 `NOT NULL DEFAULT …`。
/// 判据：`a_v14_team_row_upgrades_to_the_documented_defaults`。
///
/// # 为什么先查 `pragma_table_info`
///
/// `ALTER TABLE ADD COLUMN` **不是**幂等的（列已存在 = 报错），而 v13→v14 的
/// `CREATE TABLE IF NOT EXISTS` 是可以手工重放的。保持同一性质：「半迁移后手工重放」
/// 不得炸（判据：`migration_step_is_idempotent`）。
///
/// 列默认值的字面量必须与 `text_of` 的裸 snake_case 口径一致：`Workspace::Shared` 存成
/// `shared`、`ApprovalPolicy::Queue` 存成 `queue`（不是带引号的 JSON）。
pub fn v14_to_v15(conn: &Connection) -> Result<()> {
    add_column_if_missing(
        conn,
        "team",
        "allowed_agent_ids",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    add_column_if_missing(conn, "team", "default_model", "TEXT")?;
    add_column_if_missing(
        conn,
        "team",
        "default_workspace",
        "TEXT NOT NULL DEFAULT 'shared'",
    )?;
    add_column_if_missing(
        conn,
        "team",
        "default_approval_policy",
        "TEXT NOT NULL DEFAULT 'queue'",
    )?;
    add_column_if_missing(
        conn,
        "team",
        "max_members",
        &format!("INTEGER NOT NULL DEFAULT {DEFAULT_MAX_MEMBERS}"),
    )?;
    Ok(())
}

/// v15 -> v16：`team.project_id` —— 拥有这个团队执行环境的项目 id。
///
/// # 为什么团队行需要它
///
/// 环境的权威是**项目**（`Project.environment`），而团队只持久化了一个 `project_path`。
/// 在 v15 之前，执行层只能拿这个路径去项目库里做**前缀反查**
/// （[`crate::core::project::environment_for_path`]）。这条路对 Neeko 自己的工作树
/// （`~/.neeko/worktrees/<name>`，按设计落在项目目录**之外**）永远匹配不上，
/// 于是「从工作树单元开团队」必失败 —— 而失败点在建队**写入之后**、起进程之前，
/// 库里因此留下孤儿团队行。记录项目 id 让「环境归属」成为一个被持久化的事实，
/// 而不是一次事后猜测。
///
/// # 空串的语义（**不是**「没有项目」）
///
/// 空串 = **v16 之前建的行**（≤ v15 的库）。那时环境只能靠路径前缀猜，所以这一列
/// 没有可回填的事实；执行层对这类行退回旧路径（见
/// [`crate::agent::team::execution::environment_source`]）。**不要**把空串读成「这个团队
/// 没有项目」：v16 之后的写入路径在纯函数层就拒绝空 id
/// （`bootstrap::plan_team`）。
///
/// 默认值存在的理由与 v14→v15 同源：升级路径上唯一存在的数据就是**已建的团队行**，
/// NOT NULL 却没有 DEFAULT 会让 `ALTER TABLE` 在第一个旧行上失败。
pub fn v15_to_v16(conn: &Connection) -> Result<()> {
    add_column_if_missing(conn, "team", "project_id", "TEXT NOT NULL DEFAULT ''")
}

/// v16 -> v17：`team_task` 的主键从 `id` 改成复合主键 `(team_id, id)`。
///
/// # 为什么要改（撤销 v16 期的「全局单调序号」裁决）
///
/// v16 期的权宜是「任务 id 在**整个库**里单调递增」（`next_task_seq` 取全库最大值），
/// 因为 `t{n}` 里只有 `{n}` 一个数位信息，而单列 `id` 主键让每个队的 `t1` 会互相撞。
/// 代价是单个队的 id 不连续（新队的第一件活可能是 `t7`）—— 而任务 id 是**队长与成员在
/// 对话里互相指代**的东西，越简单越好。
///
/// 裁决改成「任务 id 是**队内**标识符，`TaskRef = (team_id, id)` 是唯一寻址形式」之后，
/// 全局序号就**不再需要**：它当初唯一的理由（避开主键冲突）被复合主键消掉了。
/// 每个队的板从 `t1` 开始，跨队重名是常态且无害—— 因为没有任何调用点能拿到一个
/// 不带 `team_id` 的 `id`。
///
/// # 为什么这次可以整表重建（v14 期的「不做复合主键」为什么当时是对的）
///
/// 当时的否决理由是「`PRAGMA foreign_keys` 在事务内是 no-op，于是『重建 + 中途失败
/// 回滚』没有安全形态」。那个理由在**父表**上成立，在**子表**上不成立 ——
/// `team_task` 是**子表**：没有任何表引用它，所以重建期间它身上的 `ON DELETE CASCADE`
/// 永远不会被触发，也就不存在「重建中途把父行级联掉」的路径。加上整步跑在
/// `migrations::run_migrations` 的 `EXCLUSIVE` 事务里（DDL 在 SQLite 里是事务性的），
/// 失败 = 整步回滚，旧表原样还在。
///
/// 额外的收益：`INSERT INTO … SELECT` 在 `foreign_keys=ON` 时会顺带校验每一行的
/// `team_id` 都能在 `team` 表里找到 —— 等于一次免费的一致性检查。
///
/// # 幂等
///
/// 重建**不是**幂等的（`CREATE TABLE team_task` 会撞已存在的表），所以先判「已经是
/// 复合主键」：`pragma_table_info` 里 `pk` 列给出主键内的序号，`team_id = 1` 且
/// `id = 2` 即已迁移。半迁移后的手工重放因此安全（与 v14→v15 / v15→v16 同一性质，
/// 判据：`migration_step_is_idempotent`）。
///
/// **列序也是承重的**：`(team_id, id)` 的隐式索引可以直接服务 `WHERE team_id = ?`
/// （`list_tasks` 与 `next_task_seq` 都是这个形状），而 `(id, team_id)` 的索引对它们
/// 完全无用。判据 `the_task_primary_key_is_team_first` 钉住这个顺序。
pub fn v16_to_v17(conn: &Connection) -> Result<()> {
    if task_primary_key_is_team_first(conn)? {
        return Ok(());
    }
    conn.execute_batch(
        "
        CREATE TABLE team_task_v17 (
            id                TEXT NOT NULL,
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
            reclaim_count     INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (team_id, id)
        );

        INSERT INTO team_task_v17 (id, team_id, title, body, state, owner, workspace,
            depends_on, claimed_at, lease_ttl, summary, summary_truncated, artifacts,
            reclaim_count)
        SELECT id, team_id, title, body, state, owner, workspace,
            depends_on, claimed_at, lease_ttl, summary, summary_truncated, artifacts,
            reclaim_count
        FROM team_task;

        DROP TABLE team_task;
        ALTER TABLE team_task_v17 RENAME TO team_task;

        CREATE INDEX IF NOT EXISTS idx_team_task_team ON team_task(team_id, state);
        CREATE INDEX IF NOT EXISTS idx_team_task_state ON team_task(state);
        CREATE INDEX IF NOT EXISTS idx_team_task_owner ON team_task(owner);
        ",
    )?;
    Ok(())
}

/// `team_task` 的主键是否已经是 `(team_id, id)`（`team_id` 在前）。
///
/// `pragma_table_info` 的 `pk` 列是「该列在主键里的序号」（0 = 不是主键的一部分），
/// 所以这一个查询同时回答了两件事：是不是复合主键、以及列的顺序对不对。
pub(super) fn task_primary_key_is_team_first(conn: &Connection) -> Result<bool> {
    let mut stmt = conn.prepare("SELECT name, pk FROM pragma_table_info('team_task')")?;
    let columns: Vec<(String, i64)> = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let ordinal = |name: &str| {
        columns
            .iter()
            .find(|(column, _)| column == name)
            .map(|(_, pk)| *pk)
    };
    Ok(ordinal("team_id") == Some(1) && ordinal("id") == Some(2))
}

/// v21→v22：**会话身份与进程资源分家**（本任务的核心迁移）。
///
/// 三件事，同一步做完（分成三步会让 `upsert_member` 被改写三次，而每次中间的形态都是
/// 「有些列存在、有些不」的半状态）：
///
/// 1. **状态语义合法化**：`team.state` 的 `active/closed` → `open/sealed`；
///    `team_member.state` 的 `dead` → `offline`，其余运行态（`spawned/running/awaiting/
///    idle/done/failed/stalled`）一并归位 `offline` —— 升级即重启，进程不可能还活着
///    （`done` 的权威在任务板）。旧的 `dead` 同时表达了「进程没了」与
///    「用户关掉了它」，这两件事在恢复语义上相反（一个可恢复、一个不可）；
/// 2. **用户意图出列**：`team.sealed_at` 改名 `sealed_at`（值原样搬运，语义收窄成
///    「用户封存时刻」）；`team_member` 新增 `sealed_at`。旧 `dead` 行一律视为已封存
///    （`archive_member` 在 v22 之前只由显式关闭路径调用），时刻无从恢复 ⇒ 用 `joined_at`
///    占位并在此记明：读者只判**非空**，不读它的绝对值；
/// 3. **删掉两列进程资源**：`team_member.terminal_id` 与 `team.lead_session_id`
///    （后者是 PTY 句柄且**零读取方**）。活性从此只能问 `live_sessions`（红线 17），
///    于是「面板显示可点、点下去必失败」这种僵尸状态在数据模型里不再可表达。
///
/// # 幂等
///
/// `UPDATE` 天然幂等；`RENAME COLUMN` / `DROP COLUMN` 不是，所以各自先查
/// `pragma_table_info`（与 `add_column_if_missing` 同一形状），半迁移后手工重放安全。
pub fn v21_to_v22(conn: &Connection) -> Result<()> {
    // ① 用户封存的时刻列改名（值保留，所以旧的 closed_at 一次都不丢）。
    if column_exists(conn, "team", "closed_at")? && !column_exists(conn, "team", "sealed_at")? {
        conn.execute_batch("ALTER TABLE team RENAME COLUMN closed_at TO sealed_at")?;
    }
    add_column_if_missing(conn, "team", "sealed_at", "INTEGER")?;
    add_column_if_missing(conn, "team_member", "sealed_at", "INTEGER")?;

    // ② 旧 `dead` = 用户封存过（见上方文档）。时刻用 joined_at 占位。
    conn.execute(
        "UPDATE team_member SET sealed_at = joined_at \
         WHERE state = 'dead' AND sealed_at IS NULL",
        [],
    )?;

    // ③ 状态值合法化（顺序无关，两次 UPDATE 的集合不相交）。
    conn.execute_batch(
        "
        UPDATE team        SET state = 'open'   WHERE state = 'active';
        UPDATE team        SET state = 'sealed' WHERE state = 'closed';
        UPDATE team_member SET state = 'offline'
          WHERE state IN ('dead','spawned','running','awaiting','idle','done','failed','stalled');
        ",
    )?;

    // ④ 进程资源出列。
    drop_column_if_present(conn, "team_member", "terminal_id")?;
    drop_column_if_present(conn, "team", "lead_session_id")?;
    Ok(())
}

/// v22→v23：`team.workspace_worktree` —— 团队所在的**工作树维度**。
///
/// # 为什么团队行需要它
///
/// 团队根 `project_path` 只是一个路径字符串。历史面板要把「团队成员的会话」归属到**项目**
/// （而不是「那个目录前缀」）时，一条 `~/.neeko/worktrees/<name>` 的记录无法说明自己属于哪个
/// 项目 —— 环境归属靠 `project_id`（v16），**工作区归属**靠本列：`(project_id,
/// workspace_worktree)` 合成工作区身份。`NULL` = 主 checkout（项目根本身）。
///
/// 列值**不是**从路径推导出来的：建队时由调用方（前端 `activeWorkspace`）给出，后端用
/// `resolve_workspace` 校验后落库（与 `project_id` 同一条纪律：路径只是身份的属性）。
///
/// # 旧行（NULL）的语义
///
/// v23 之前建的团队只能退回 `project_path` 当工作区根（`AppStateWrapper::project_scope`
/// 的 `recorded`）；那时没有记录过工作树维度这个事实，不可能回填。
///
/// # 幂等
///
/// 与 v14→v15 / v15→v16 同形状（`ADD COLUMN` 先查再改，半迁移后手工重放安全）。
/// **不改 v13 的 `CREATE TABLE team`**：建表串是已发布的历史步骤，改了会让「v22 库」
/// 这一状态在夹具里不可重现（迁移测试就无法证明本步真的做了什么）。新库从 0 跑到 23，
/// 本步照样生效。
pub fn v22_to_v23(conn: &Connection) -> Result<()> {
    add_column_if_missing(conn, "team", "workspace_worktree", "TEXT")
}

/// v23→v24：`team_task.assignee` —— 任务板上的**计划事实**（谁该做）。
///
/// # 为什么它和 `owner` 是两列
///
/// `owner` 是**执行事实**（谁在做，由 `claim_task` 写入，`claimed`/`in_progress` 时必有），
/// `assignee` 是**计划事实**（队长派活时指定谁该做）。二者刻意不合并：
///
/// - 指派**不改状态**：`state` 仍是 `pending`、`owner` 仍为空、不起租约。自动落成
///   `claimed` 会让排队中的任务被 `reclaim_expired` 当成过期租约回收（它会把 owner
///   清成 `None`）—— 那是本次改动要避免的症状，不是要引入的；
/// - 认领仍是**并发闸**：`assignee` 存在时只缩小候选集（只有被指派者能抢），
///   “只有一个赢家”仍由 `manager::claim_task` 保证。
///
/// # 旧行（NULL）的语义 = 未指派
///
/// 没有记录过「谁该做」这个事实，不可能回填。`None` 与「新建时没给 assignee」完全等价：
/// 任何本队成员都能认领（与今天一致）。
///
/// # 幂等
///
/// 与 v14→v15 / v15→v16 / v22→v23 同形状（`ADD COLUMN` 先查再改，半迁移后手工重放安全）。
/// **不改 v17 的 `team_task_v17` 历史重建 DDL**：那是已发布事实，而新库（v0 → 24）
/// 会在 v17 重建之后由本步把列补回来。判据：
/// `v23_to_v24_is_idempotent` / `a_v23_task_row_upgrades_to_an_unassigned_task`。
pub fn v23_to_v24(conn: &Connection) -> Result<()> {
    add_column_if_missing(conn, "team_task", "assignee", "TEXT")
}

/// 列是否存在（DDL 不能绑位置参数，表名/列名都是本文件的字面量）。
pub(super) fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 删一列（不存在则跳过）。`ALTER TABLE ... DROP COLUMN` 没有 `IF EXISTS`。
pub(super) fn drop_column_if_present(conn: &Connection, table: &str, column: &str) -> Result<()> {
    if !column_exists(conn, table, column)? {
        return Ok(());
    }
    conn.execute_batch(&format!("ALTER TABLE {table} DROP COLUMN {column}"))?;
    Ok(())
}

/// v20→v21：成员的原生会话 id（`team_member.agent_session_id`）。
///
/// 成员退出后按它打开历史 transcript（「已退出」不等于「看不到它干过什么」）；
/// 由观察者从 hook 事件的 `agent_session_id` 首次见到时写入。
///
/// 与 v14→v15 / v15→v16 同一形状（`ADD COLUMN` 先查再改，半迁移后的手工重放安全）。
pub fn v20_to_v21(conn: &Connection) -> Result<()> {
    add_column_if_missing(conn, "team_member", "agent_session_id", "TEXT")
}

/// v19→v20：成员位角色预设（`team.role_hints`，JSON 数组列）。
///
/// 与 v14→v15 同形状（`ADD COLUMN` 先查再改，半迁移后手工重放安全）。列接线
/// （SELECT / INSERT / map）与迁移同一个 diff —— 漏一处就是「新库能写、旧库读不出」。
pub fn v19_to_v20(conn: &Connection) -> Result<()> {
    add_column_if_missing(conn, "team", "role_hints", "TEXT NOT NULL DEFAULT '[]'")
}

/// v18→v19：角色库（`team_role`）+ 团队缺省角色（`team.default_persona`）+
/// 成员人设快照（`team_member.persona`）。
///
/// 与 v14→v15 同形状（`CREATE TABLE IF NOT EXISTS` + `ADD COLUMN`，先查再改），
/// 半迁移后的手工重放安全（判据：`v19_step_is_idempotent` 同族）。三处列接线
/// （SELECT / INSERT / map）在本文件里与迁移同一个 diff。
pub fn v18_to_v19(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        -- 角色库：persona 预设，全局共享（不隶属任何队，无 CASCADE）。
        -- 名字是主键：spawn 传名字、成员行快照名字；改名 = 删旧建新（成员行的
        -- 快照不受影响 —— 它记的是 spawn 那一刻的事实）。
        CREATE TABLE IF NOT EXISTS team_role (
            name             TEXT PRIMARY KEY,
            preamble         TEXT NOT NULL,
            cli_preference   TEXT,
            approval_policy  TEXT,
            default_workspace TEXT,
            created_at       INTEGER NOT NULL
        );
        ",
    )?;
    add_column_if_missing(conn, "team", "default_persona", "TEXT")?;
    // 成员行上的是**快照**（`Persona` JSON）：spawn 时刻解析角色库并落行，
    // 之后库里的预设怎么改都不影响这个成员「带着什么文本被拉起来」。
    add_column_if_missing(conn, "team_member", "persona", "TEXT")?;
    Ok(())
}

/// 给一张表加一列（已存在则跳过）。
///
/// 表名与列名都是调用方写的字面量（不是外部输入），声明串只能拼（DDL 不能绑
/// 位置参数）；能拼进来的东西全部来自本文件的常量。
fn add_column_if_missing(
    conn: &Connection,
    table: &str,
    column: &str,
    declaration: &str,
) -> Result<()> {
    let existing: i64 = conn.query_row(
        &format!("SELECT count(*) FROM pragma_table_info('{table}') WHERE name = ?1"),
        params![column],
        |row| row.get(0),
    )?;
    if existing > 0 {
        return Ok(());
    }
    conn.execute_batch(&format!(
        "ALTER TABLE {table} ADD COLUMN {column} {declaration};"
    ))?;
    Ok(())
}
