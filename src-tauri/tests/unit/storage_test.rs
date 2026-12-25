use neeko_lib::common::terminal::types::{TerminalSession, TerminalStatus};
use neeko_lib::project::types::{Project, ProjectEnvironment, ViewMode};
use neeko_lib::session::types::{ProjectSession, SessionStore};
use neeko_lib::session::StorageManager;
use std::path::PathBuf;
use tempfile::TempDir;

fn test_storage() -> (TempDir, StorageManager) {
    let tmp = TempDir::new().unwrap();
    let manager = StorageManager::with_dir(tmp.path().to_path_buf()).unwrap();
    (tmp, manager)
}

#[test]
fn save_and_load_session_roundtrip() {
    let (_tmp, manager) = test_storage();
    let session = SessionStore::new();

    manager.save_session(&session).unwrap();
    let loaded = manager.load_session().unwrap();

    assert!(loaded.projects.is_empty());
    assert!(loaded.active_project_id.is_none());
}

#[test]
fn save_and_load_session_with_projects() {
    let (_tmp, manager) = test_storage();
    let session = SessionStore {
        projects: vec![ProjectSession {
            id: "p1".into(),
            name: "test".into(),
            path: PathBuf::from("/tmp/test"),
            environment: ProjectEnvironment::Local,
            selected_agents: vec!["claude-code".into()],
            selected_ide: None,
            terminal_history: vec!["hello".into()],
            last_status: TerminalStatus::Idle,
            collapsed: true,
            avatar_color: None,
            primary_language: None,
            remember_credentials: false,
        }],
        active_project_id: Some("p1".into()),
        last_updated: String::new(),
        wsl_entries: vec![],
        remote_entries: vec![],
        sidebar_width: Some(250),
        worktree_state: Default::default(),
    };

    manager.save_session(&session).unwrap();
    let loaded = manager.load_session().unwrap();

    assert_eq!(loaded.projects.len(), 1);
    assert_eq!(loaded.projects[0].name, "test");
    assert_eq!(loaded.sidebar_width, Some(250));
}

#[test]
fn load_session_nonexistent_returns_empty() {
    let (_tmp, manager) = test_storage();
    let loaded = manager.load_session().unwrap();
    assert!(loaded.projects.is_empty());
}

#[test]
fn save_and_load_config_roundtrip() {
    let (_tmp, manager) = test_storage();
    let config = serde_json::json!({ "fontSize": 16, "diffMode": "split" });

    manager.save_config(&config).unwrap();
    let loaded = manager.load_config().unwrap();

    assert_eq!(loaded["fontSize"], 16);
    assert_eq!(loaded["diffMode"], "split");
}

#[test]
fn load_config_nonexistent_returns_empty_object() {
    let (_tmp, manager) = test_storage();
    let loaded = manager.load_config().unwrap();
    assert_eq!(loaded, serde_json::json!({}));
}

#[test]
fn get_config_dir_returns_path() {
    let (_tmp, manager) = test_storage();
    assert!(manager.get_config_dir().is_dir());
}

#[test]
fn create_session_from_projects() {
    let (_tmp, manager) = test_storage();
    let tmp_project = TempDir::new().unwrap();

    let projects = vec![Project {
        id: "p1".into(),
        name: "test".into(),
        path: tmp_project.path().to_path_buf(),
        git_info: None,
        terminal: TerminalSession {
            id: "t1".into(),
            pid: None,
            status: TerminalStatus::Running,
            history: vec!["output".into()],
            agent: None,
        },
        selected_agents: vec![],
        selected_ide: None,
        active_view: ViewMode::Terminal,
        collapsed: false,
        environment: ProjectEnvironment::Local,
        avatar_color: Some("#61afef".into()),
        primary_language: Some("rust".into()),
        remember_credentials: false,
    }];

    let store = manager.create_session_from_projects(&projects, Some(300));
    assert_eq!(store.projects.len(), 1);
    assert_eq!(store.projects[0].id, "p1");
    assert!(!store.projects[0].collapsed);
    assert_eq!(store.sidebar_width, Some(300));
    assert_eq!(store.projects[0].avatar_color, Some("#61afef".into()));
    assert_eq!(store.projects[0].primary_language, Some("rust".into()));
}

#[test]
fn save_session_updates_last_updated() {
    let (_tmp, manager) = test_storage();
    let session = SessionStore::new();

    manager.save_session(&session).unwrap();
    let loaded = manager.load_session().unwrap();

    assert!(!loaded.last_updated.is_empty());
}

/// 造一个最小的项目，供「局部保存」相关用例使用。
fn test_project(id: &str) -> Project {
    Project {
        id: id.into(),
        name: id.into(),
        path: PathBuf::from(format!("/tmp/{id}")),
        git_info: None,
        terminal: TerminalSession {
            id: format!("t-{id}"),
            pid: None,
            status: TerminalStatus::Idle,
            history: Vec::new(),
            agent: None,
        },
        selected_agents: vec![],
        selected_ide: None,
        active_view: ViewMode::Terminal,
        collapsed: true,
        environment: ProjectEnvironment::Local,
        avatar_color: None,
        primary_language: None,
        remember_credentials: false,
    }
}

/// 在磁盘上种一份「已经有过激活项目 / worktree 状态 / 侧栏宽度」的会话。
fn seed_populated_session(manager: &StorageManager) {
    let mut session = SessionStore::new();
    session.projects = vec![ProjectSession {
        id: "p1".into(),
        name: "p1".into(),
        path: PathBuf::from("/tmp/p1"),
        environment: ProjectEnvironment::Local,
        selected_agents: vec![],
        selected_ide: None,
        terminal_history: vec![],
        last_status: TerminalStatus::Idle,
        collapsed: true,
        avatar_color: None,
        primary_language: None,
        remember_credentials: false,
    }];
    session.active_project_id = Some("p1".into());
    session.sidebar_width = Some(320);
    session
        .worktree_state
        .insert("p1".into(), "/repo/wt/A".into());
    manager.save_session(&session).unwrap();
}

/// 局部保存**不得**重置其它会话字段。
///
/// 事故形态：`save_session` 与项目变更的 `notify_persist` 都用
/// `create_session_from_projects` **整份重建**，于是任何一次项目变更（重命名 / 排序 /
/// 折叠 / 换 agent）都会把 `active_project_id` / `worktree_state` / `sidebar_width`
/// 清掉 —— 用户看到的是「重启后又要重新点项目、激活 worktree 回到主仓、侧栏宽度回默认」。
#[test]
fn saving_a_project_patch_keeps_the_other_session_fields() {
    let (_tmp, manager) = test_storage();
    seed_populated_session(&manager);

    manager
        .save_projects_preserving(&[test_project("p1")])
        .unwrap();

    let loaded = manager.load_session().unwrap();
    assert_eq!(
        loaded.active_project_id.as_deref(),
        Some("p1"),
        "项目列表变更不得清掉激活项目"
    );
    assert_eq!(
        loaded.sidebar_width,
        Some(320),
        "项目列表变更不得清掉侧栏宽度"
    );
    assert_eq!(
        loaded.worktree_state.get("p1").map(String::as_str),
        Some("/repo/wt/A"),
        "项目列表变更不得清掉 worktree 激活态"
    );
    assert_eq!(loaded.projects.len(), 1);
}

/// 切换项目必须落盘：用户点一次项目就是「下次启动回到这里」的意图。
#[test]
fn saving_the_active_project_survives_a_restart() {
    let (_tmp, manager) = test_storage();
    seed_populated_session(&manager);

    manager
        .save_session_from_client(&[test_project("p1")], Some("p1".into()), None, None)
        .unwrap();

    // 模拟重启：同一份磁盘，新的 StorageManager
    let loaded = manager.load_session().unwrap();
    assert_eq!(loaded.active_project_id.as_deref(), Some("p1"));

    // 再切到 p2：激活 id 前进，其它字段仍然保留
    manager
        .save_session_from_client(
            &[test_project("p1"), test_project("p2")],
            Some("p2".into()),
            None,
            None,
        )
        .unwrap();
    let loaded = manager.load_session().unwrap();
    assert_eq!(loaded.active_project_id.as_deref(), Some("p2"));
    assert_eq!(loaded.sidebar_width, Some(320));
    assert_eq!(
        loaded.worktree_state.get("p1").map(String::as_str),
        Some("/repo/wt/A")
    );
    assert_eq!(loaded.projects.len(), 2);
}

/// 显式提供的字段仍然要写进去（`None` = 本次没改，不是「清空」）。
#[test]
fn save_session_from_client_replaces_provided_fields_only() {
    let (_tmp, manager) = test_storage();
    seed_populated_session(&manager);

    manager
        .save_session_from_client(
            &[test_project("p1")],
            Some("p1".into()),
            Some(280),
            Some(std::collections::HashMap::from([(
                "p1".to_string(),
                "/repo/wt/B".to_string(),
            )])),
        )
        .unwrap();

    let loaded = manager.load_session().unwrap();
    assert_eq!(loaded.sidebar_width, Some(280));
    assert_eq!(
        loaded.worktree_state.get("p1").map(String::as_str),
        Some("/repo/wt/B")
    );
}
