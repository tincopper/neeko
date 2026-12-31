use std::sync::Arc;

use super::AppStateWrapper;
use crate::agent::team::fixtures::{fixture_member, fixture_team, TEAM, W1};
use crate::agent::team::types::{MemberState, TeamState};
use crate::common::testing::isolated_state;
use crate::session::StorageManager;
use crate::AppError;

/// **接线判据（行为口径）**：装配出来的注册表真的能从一行命令认出内置 agent。
///
/// 这条边就是「agent 域的命令表 → live_sessions 的端口」本身，而它是组合根的一行。
/// 在本用例之前，去掉 `.with_agent_commands(..)`（或换成默认的 `NoopAgentCommandResolver`）
/// 会得到一份**全绿**的套件：`agent::manager::tests` 绿（判据自身在）、
/// `registry::tests::agent_identity` 绿（它们注入自己的替身）、`cursor` 绿（身份只是数据）
/// —— 而用户手敲 `claude` 之后侧栏永远是终端。所以判据只能落在组合根。
///
/// 断言写成**行为**而不是源码字符串：源码口径证不了「接的是个会说话的实现」，
/// 也会因为一次无害的重命名（`let resolver = …`）假红。
#[test]
fn the_assembled_registry_learns_identity_from_the_shared_agent_table() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);
    state.live_sessions.register(plain_terminal("t1"));

    // ① 内置命令：`claude` ⇒ `claude-code`，且这行命令**不当标题**（R4）。
    assert!(state.live_sessions.report_terminal_input("t1", "claude"));
    let entry = state.live_sessions.entry("t1").expect("row");
    assert_eq!(
        entry.agent_id.as_deref(),
        Some("claude-code"),
        "装配后的注册表认不出 `claude`：端口没接线或接的是 Noop"
    );
    assert_eq!(entry.title, "", "启动命令不是这次会话的主题");

    // ② 同一份表：运行期新增的自定义 agent 立即可识别（不是另建的影子副本）。
    state
        .agent_manager
        .lock()
        .expect("lock")
        .add_agent(crate::common::agent::types::AgentConfig {
            id: "mine".into(),
            name: "Mine".into(),
            command: "my-agent".into(),
            ..Default::default()
        });
    state.live_sessions.register(plain_terminal("t2"));
    assert!(state
        .live_sessions
        .report_terminal_input("t2", "my-agent --flag"));
    assert_eq!(
        state.live_sessions.entry("t2").unwrap().agent_id.as_deref(),
        Some("mine"),
        "端口读的不是装配出来的那份 agent 表（用户新增 / 覆盖的 agent 识别不到）"
    );
}

/// 夹具：刚登记的纯 shell 终端（`agent_id = None`，与 `wiring::pty::register_terminal` 同形）。
fn plain_terminal(id: &str) -> crate::live_sessions::SessionEntry {
    crate::live_sessions::SessionEntry::new(
        id,
        crate::live_sessions::SessionKind::Terminal,
        None,
        crate::common::git::WorkspaceSession::of("p1", Some("/proj-wt".into())),
        "/proj-wt",
    )
}

#[test]
fn project_context_rejects_nul_in_project_id() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);
    // 复合 WorkspaceKey（主仓单元）误当裸 id 的形态：`<uuid>\0`
    let err = state
        .project_context("3122d984-3c86-4ba4-b67c-105ed5b69853\0")
        .expect_err("NUL-containing project id must be rejected");
    assert!(
        matches!(err, AppError::InvalidInput(ref m) if m == "Invalid project id"),
        "expected InvalidInput(\"Invalid project id\"), got {err:?}"
    );
}

/// 不变量：`isolated_state` 的池上**确实跑过** v14 的团队建表。
///
/// [`crate::agent::team::TeamStore::with_pool`] 是 `const fn`，它**不跑迁移** ——
/// 本用例是那条前置条件的机器判据：表若不在共享池上，第一次团队写就会以
/// `no such table: team` 失败。“组合根借了池却没借到迁移后的池” 是这条的失败形态。
#[test]
fn team_manager_is_wired_on_a_v14_migrated_pool() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);
    state
        .team_manager
        .create_team(fixture_team(TEAM))
        .expect("create_team 必须成功：v14 表缺失时这里是 `no such table: team`");
    state
        .team_manager
        .add_member(fixture_member(W1, TEAM))
        .expect("add_member 必须成功：成员表同属 v14");
    assert_eq!(
        state.team_manager.member(W1).map(|m| m.state),
        Some(MemberState::Spawned),
        "写入必须落到同一个管理器镜像里（否则第二份真相源）"
    );
}

/// 不变量：`isolated_state` 的池上**确实跑过** v18 的工作项建表，且 `work_item_manager`
/// 用的是**同一个池**（不是同一文件 / 同一 uuid 的第二个池）。
///
/// [`crate::work_items::WorkItemStore::with_pool`] 同样是 `const fn`，不跑迁移 ——
/// 本用例是那条前置条件的机器判据：表不在共享池上时，第一次工作项写就会以
/// `no such table: work_item` 失败。“组合根借了池却没借到迁移后的池” 是这条的失败形态。
///
/// # 为什么写完之后要去 `library_store` 的池读
///
/// 「create 之后 list 得到 1 条」只证明 manager 自洽 —— 一个**自建池**的实现同样会绿
/// （建表迁移在自建池上重跑一遍即可）。真正的契约是「借池」，所以证据必须来自**另一个
/// 访问器**：`isolated_state` 的库是 `LibraryStore::open_in_memory()`，而
/// `SqliteConnectionManager::memory()` 每次调用生成一个独立 uuid（见 `common/db/pool.rs`），
/// 即「两个 in-memory 池 = 两个不同的数据库」。于是这条跨池读取只在共用池时成立
/// （同 `team_manager_shares_the_library_pool` 的判据）。
#[test]
fn work_item_manager_is_wired_on_a_v18_migrated_pool() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);
    let item = state
        .work_item_manager
        .create(crate::work_items::CreateWorkItem {
            project_id: "p1".to_owned(),
            title: "下单".to_owned(),
            body: None,
            stage: None,
            priority: None,
            labels: None,
            assignee: None,
        })
        .expect("create 必须成功：v18 表缺失时这里是 `no such table: work_item`");
    assert_eq!(
        state.work_item_manager.list("p1").expect("list").len(),
        1,
        "写入必须落在同一个池上（否则列表恒空）"
    );

    // 走 **library 自己的池** 读同一张表（不用 work_item_manager 的访问器）。
    let conn = state.library_store.pool().get().expect("library pool conn");
    let title: String = conn
        .query_row(
            "SELECT title FROM work_item WHERE id = ?1",
            [&item.id],
            |row| row.get(0),
        )
        .expect("work_item_manager 写入的行必须能被 library_store 的池读到（同一个池）");
    assert_eq!(title, "下单");
}

/// 夹具：在**同一个库文件**上组一份 `AppStateWrapper`（= 模拟一次进程启动）。
fn state_on_db(db: &std::path::Path, tmp: &tempfile::TempDir) -> AppStateWrapper {
    let storage =
        StorageManager::with_dir(tmp.path().join(".neeko")).expect("fixture: storage manager");
    let store = Arc::new(crate::library::LibraryStore::open(db).expect("fixture: library store"));
    AppStateWrapper::new_with_storage_and_library(storage, store)
}

/// **重启即恢复**：库是真相源、内存镜像是缓存，所以启动必须 hydrate（`load`，不是 `new`）。
///
/// 这条用例是 `TeamManager::new` 的失败形态，三处会同时红：
/// ① `team()` 恒 `None`（花名册空）；② `member()` 恒 `None`；
/// ③ `issue_token()` 报 `member not found` —— 一个库里确实存在的成员。
///
/// 断言止于「读得到」不够：第 ③ 条同时证明**写路径**也活了（`add_member` 的团队存在性
/// 判据读的正是内存镜像，空镜像会让它 `NotFound(team …)`）。
#[test]
fn a_restart_hydrates_the_team_domain_from_the_database() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let db = tmp.path().join("neeko.db");

    // 第一次启动：建团队 + 成员，随后整体丢弃（= 进程退出）。
    {
        let first = state_on_db(&db, &tmp);
        first
            .team_manager
            .create_team(fixture_team(TEAM))
            .expect("create_team");
        first
            .team_manager
            .add_member(fixture_member(W1, TEAM))
            .expect("add_member");
    }

    // 第二次启动：同一个库文件，全新的 `AppStateWrapper`。
    let second = state_on_db(&db, &tmp);
    assert_eq!(
        second.team_manager.team(TEAM).map(|t| t.state),
        Some(TeamState::Open),
        "重启后团队必须可见（`TeamManager::new` 会让这里是 None）"
    );
    assert_eq!(
        second.team_manager.member(W1).map(|m| m.state),
        Some(MemberState::Spawned),
        "重启后成员必须可见"
    );
    // 写路径同样是活的：空镜像下这里会以 `member not found` 失败。
    second
        .team_manager
        .issue_token(W1, 1_000)
        .expect("重启后签发必须找得到成员（= 内存镜像已 hydrate）");
}

/// 端点没起来时 `team_endpoint_url()` 是 `None` —— 执行层据此拒绝 spawn，
/// 而不是拼一个空 URL 写进成员的 MCP 配置（那种成员起来后连不上任何东西）。
#[test]
fn team_endpoint_url_is_none_until_the_endpoint_boots() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);

    assert_eq!(state.team_endpoint_url(), None);
}

/// 门面同样是「端点起来了才有」—— 而且它是**一个** `Option`：
/// 不存在「有 URL 却没人签凭证」这种半可用状态（见 `TeamSurface` 的文档）。
#[test]
fn the_team_surface_is_none_until_the_endpoint_boots() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);

    assert!(state.team_surface().is_none());
}

// ─────── 团队根 → 执行环境（执行层的环境来源） ───────

/// 方法本身：已登记的项目根 → 它的环境（纯匹配规则在 `core::project` 的单测里）。
#[tokio::test]
async fn a_registered_project_root_resolves_to_its_environment() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);
    let root = tmp.path().join("proj");
    std::fs::create_dir_all(&root).expect("project dir");
    state
        .project_manager
        .lock()
        .expect("project manager")
        .add_project(root.clone(), None, None, None)
        .expect("add_project");

    assert!(matches!(
        state.project_environment_for_path(&root).await,
        Ok(crate::core::project::ProjectEnvironment::Local)
    ));
}

/// 项目范围 = 项目登记根 + **团队记录过的工作区根**（S3/AC-10 的组合根一半）。
///
/// 团队根按设计可以落在项目目录**之外**（`~/.neeko/worktrees/<name>`），那时
/// 「按路径前缀反推项目」结构上不可能成立。归属的唯一依据是登记事实：
/// 项目自己的根、`git worktree list`、以及团队行记录的工作树。
///
/// 反证面：不把团队记录的根收进范围时，工作树里的成员会话在 History 里会整批消失 ——
/// 所以第一条断言必须成立（它读的正是 `recorded`）。
#[tokio::test]
async fn the_project_scope_covers_a_team_workspace_outside_the_project() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let (state, project_id) = crate::common::testing::plain_project_state(&tmp);
    let project_dir = tmp.path().join("proj");

    // 团队跑在项目目录**之外**的工作树上（Neeko 的默认布局）。
    let worktree = tmp.path().join("neeko-worktrees").join("wt");
    std::fs::create_dir_all(&worktree).expect("worktree dir");
    state
        .team_manager
        .create_team(crate::agent::team::types::Team {
            project_id: project_id.clone(),
            workspace_worktree: Some(worktree.clone()),
            ..fixture_team("tm_scope")
        })
        .expect("create_team");

    let scope = state
        .project_scope(&project_id)
        .await
        .expect("project scope");
    assert!(
        scope.owns(Some(&project_dir.to_string_lossy())),
        "项目登记根属于它自己"
    );
    assert!(
        scope.owns(Some(&worktree.to_string_lossy())),
        "团队记录过的工作树属于同一个项目（否则成员会话在 History 里消失）"
    );
    assert!(
        scope.roots().iter().any(|root| root == &worktree
            || std::fs::canonicalize(root).ok() == std::fs::canonicalize(&worktree).ok()),
        "记录的根同时进**发现**清单（否则路径编码的 CLI 根本扫不到它）：{:?}",
        scope.roots()
    );

    // 别的项目目录不属于它（分量边界，fail-closed）。
    let other = tmp.path().join("proj-other");
    std::fs::create_dir_all(&other).expect("other dir");
    assert!(!scope.owns(Some(&other.to_string_lossy())));

    // 未知项目 ⇒ NotFound（与 `project_context` 同一台阶）。
    let err = state.project_scope("nope").await.expect_err("未知项目");
    assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
}

/// 不变量：`team_manager` 与 `library_store` 是**同一个池**（不是同一文件的两个池）。
///
/// # 为什么不是指针比较
///
/// `r2d2::Pool` 内部是 `Arc<SharedPool<_>>`，但它既**不暴露那个 `Arc`** 也没有池 id；
/// 而 `&DbPool` 在这里是两个不同字段的引用，地址天然不同，`ptr::eq` 恒为假。
///
/// # 可复现的证据形式：库身份
///
/// `isolated_state` 的库是 `LibraryStore::open_in_memory()`，而
/// `SqliteConnectionManager::memory()` **每次调用**生成一个新 uuid
/// （`file:<uuid>?mode=memory&cache=shared`，见 `common/db/pool.rs`）——
/// 即 “两个 in-memory 池 = 两个不同的数据库”。
/// 所以 “`team_manager` 写的行能被 `library_store.pool()` 读到” 只在共用池时成立。
/// 末尾的**反证**（另起一个 in-memory 库读不到这一行）证明本断言有判别力 ——
/// 没有它，一个 “团队域自建库” 的实现也可能让前半段变绿。
#[test]
fn team_manager_shares_the_library_pool() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let state = isolated_state(&tmp);
    state
        .team_manager
        .create_team(fixture_team(TEAM))
        .expect("create_team");

    // 走 **library 自己的池** 读同一张表（不用 team_manager 的访问器）。
    let conn = state.library_store.pool().get().expect("library pool conn");
    let name: String = conn
        .query_row("SELECT name FROM team WHERE id = ?1", [TEAM], |row| {
            row.get(0)
        })
        .expect("team_manager 写入的行必须能被 library_store 的池读到（同一个池）");
    assert_eq!(name, fixture_team(TEAM).name);

    // 反证：另一个 in-memory 库（= 另一个池）看不见这一行。
    let other = crate::library::LibraryStore::open_in_memory().expect("second store");
    let other_conn = other.pool().get().expect("second pool conn");
    let found = other_conn.query_row("SELECT name FROM team WHERE id = ?1", [TEAM], |row| {
        row.get::<_, String>(0)
    });
    assert!(
        found.is_err(),
        "独立的 in-memory 池必须看不见这个团队 —— 否则本用例没有判别力"
    );
}
