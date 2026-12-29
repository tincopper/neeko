//! conversation 标题观察者 → live 会话注册表。

use std::sync::Arc;

use tauri::AppHandle;

use crate::conversation::manager::ConversationTitleObserver;
use crate::conversation::ConversationManager;
use crate::live_sessions::{emit_changed, Registry};

fn title_observer(
    registry: Arc<Registry>,
    emit: impl Fn(u64) + Send + Sync + 'static,
) -> ConversationTitleObserver {
    Arc::new(move |agent_id, native_id, title, source| {
        if registry.set_title_for_native(agent_id, native_id, source, title) {
            emit(registry.version());
        }
    })
}

/// 订阅 conversation 标题观察结果并投影到 live 注册表（组合根 `on_setup` 调用一次）。
///
/// 只有 `Registry::set_title_for_native` 报告可见变化时才 bump 后 `emit_changed`。
pub(crate) fn attach_title_observer(
    conversation: &ConversationManager,
    registry: &Arc<Registry>,
    app: &AppHandle,
) {
    let app = app.clone();
    conversation.set_title_observer(Some(title_observer(Arc::clone(registry), move |version| {
        emit_changed(&app, version);
    })));
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use super::*;
    use crate::agent::chat::session_store::SqliteSessionStore;
    use crate::common::git::WorkspaceSession;
    use crate::conversation::adapter::{AgentSessionAdapter, ParsedMessage, ParsedMeta};
    use crate::live_sessions::entry::{SessionEntry, SessionKind};
    use crate::live_sessions::TitleSource;

    struct JsonlAdapter {
        root: PathBuf,
    }

    impl AgentSessionAdapter for JsonlAdapter {
        fn agent_id(&self) -> &str {
            "pi"
        }

        fn session_root(&self) -> PathBuf {
            self.root.clone()
        }

        fn file_pattern(&self) -> &str {
            "*.jsonl"
        }

        fn parse_meta(&self, file_path: &Path) -> anyhow::Result<ParsedMeta> {
            let text = std::fs::read_to_string(file_path)?;
            let value: serde_json::Value = serde_json::from_str(&text)?;
            Ok(ParsedMeta {
                native_session_id: value["id"].as_str().unwrap_or("native-1").to_string(),
                title: value["title"].as_str().map(str::to_string),
                first_user_message: value["prompt"].as_str().map(str::to_string),
                recent_messages: Vec::new(),
                model: None,
                started_at: 0,
                updated_at: 0,
                message_count: 1,
                project_path: None,
            })
        }

        fn parse_messages(&self, _file_path: &Path) -> anyhow::Result<Vec<ParsedMessage>> {
            Ok(Vec::new())
        }

        fn extract_session_id(&self, _file_path: &Path) -> Option<String> {
            Some("native-1".to_string())
        }

        fn resume_command(
            &self,
            _native_session_id: &str,
            _project_path: &str,
        ) -> Option<Vec<String>> {
            None
        }
    }

    #[test]
    fn scan_title_reaches_live_row_and_emits_only_on_real_change() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("native-1.jsonl");
        std::fs::write(&file, r#"{"id":"native-1","prompt":"修复登录竞态"}"#).unwrap();

        let registry = Arc::new(Registry::new(Arc::new(
            SqliteSessionStore::open_in_memory().expect("in-memory session store"),
        )));
        registry.register(
            SessionEntry::new(
                "s1",
                SessionKind::Terminal,
                Some("pi".into()),
                WorkspaceSession::of("p1", None),
                "/proj",
            )
            .with_native_session_id(Some("native-1".into())),
        );

        let manager = ConversationManager::new(vec![Box::new(JsonlAdapter {
            root: dir.path().to_path_buf(),
        })]);
        let emitted = Arc::new(Mutex::new(Vec::new()));
        let out = Arc::clone(&emitted);
        manager.set_title_observer(Some(title_observer(
            Arc::clone(&registry),
            move |version| {
                out.lock().unwrap().push(version);
            },
        )));

        manager.scan_all(None).unwrap();
        {
            let entry = registry.entry("s1").unwrap();
            assert_eq!(entry.title, "修复登录竞态");
            assert_eq!(entry.title_source, TitleSource::Prompt);
        }
        assert_eq!(emitted.lock().unwrap().as_slice(), &[registry.version()]);

        // 同内容重写（mtime 变化）触发解析，但标题未变 ⇒ 零写入、零 emit。
        std::fs::write(&file, r#"{"id":"native-1","prompt":"修复登录竞态"}"#).unwrap();
        manager.scan_all(None).unwrap();
        assert_eq!(emitted.lock().unwrap().len(), 1);

        // 用户改名后，弱来源扫描变化被覆盖序拦截 ⇒ 不改行、不 emit。
        assert!(registry.set_title("s1", TitleSource::User, "用户命名"));
        std::fs::write(
            &file,
            r#"{"id":"native-1","prompt":"另一个完全不同的主题"}"#,
        )
        .unwrap();
        manager.scan_all(None).unwrap();
        assert_eq!(registry.entry("s1").unwrap().title, "用户命名");
        assert_eq!(emitted.lock().unwrap().len(), 1);
    }
}
