//! Tauri-free core of the debug operation commands.
//!
//! `commands.rs` only adapts `AppHandle`/`State` and spawns the detached drive
//! task; attempt admission and event emission live here so the command-level
//! lifecycle can be tested without a Tauri runtime.

use std::sync::Arc;

use super::attempts::{
    AcceptedAttempt, DebugAttempt, DebugAttemptEvent, DebugAttemptEventKind, DebugRequest,
};
use super::events::DapEventSink;
use super::manager::DapManager;
use crate::AppError;

/// Result of admitting one operation: the immediate ack plus the immutable
/// request that the background drive task must execute.
pub(crate) struct AdmittedOperation {
    pub(crate) accepted: AcceptedAttempt,
    pub(crate) request: DebugRequest,
}

fn accepted_of(attempt: &DebugAttempt) -> AcceptedAttempt {
    AcceptedAttempt {
        attempt_id: attempt.attempt_id.clone(),
        request_id: attempt.request_id.clone(),
        project_id: attempt.project_id.clone(),
        seq: attempt.seq,
    }
}

fn emit(sink: &Arc<dyn DapEventSink>, kind: DebugAttemptEventKind, attempt: DebugAttempt) {
    sink.attempt_event(DebugAttemptEvent { kind, attempt });
}

/// Register a new attempt and broadcast `Started`.
pub(crate) fn admit_start(
    manager: &DapManager,
    request: DebugRequest,
    sink: Arc<dyn DapEventSink>,
) -> Result<AdmittedOperation, AppError> {
    let attempt = manager.start_attempt(&request)?;
    emit(&sink, DebugAttemptEventKind::Started, attempt.clone());
    Ok(AdmittedOperation {
        accepted: accepted_of(&attempt),
        request,
    })
}

/// Register a retry from the stored request snapshot and broadcast the
/// superseded snapshots followed by `Retried`.
pub(crate) fn admit_retry(
    manager: &DapManager,
    request_id: &str,
    sink: Arc<dyn DapEventSink>,
) -> Result<AdmittedOperation, AppError> {
    let (attempt, request, _superseded) = manager.retry_attempt(request_id, Arc::clone(&sink))?;
    emit(&sink, DebugAttemptEventKind::Retried, attempt.clone());
    Ok(AdmittedOperation {
        accepted: accepted_of(&attempt),
        request,
    })
}

/// Cancel an attempt through the state machine and broadcast `Cancelled`.
pub(crate) fn cancel_attempt(
    manager: &DapManager,
    attempt_id: &str,
    sink: Arc<dyn DapEventSink>,
) -> Result<DebugAttempt, AppError> {
    manager.cancel_operation(attempt_id, sink)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::executor::factory::ExecTarget;
    use crate::dap::adapter::{
        DebugAdapterPlugin, GoAdapter, LanguageBackend, SessionPlan, SessionRoutePlan,
        SourcePathResolution,
    };
    use crate::dap::attempts::{
        AttemptCause, AttemptState, DebugAttemptEventKind as EventKind, DebugLanguage, DebugTarget,
        TargetKind,
    };
    use crate::dap::project_context::ExecWorkspace;
    use crate::dap::testing::{go_launch_config, plain_project_state, FakeAdapter, RecordingSink};
    use crate::dap::types::{AdapterKind, DapEventPayload, DapSessionInfo};
    use crate::AppStateWrapper;
    use serde_json::Value;
    use std::path::PathBuf;
    use tokio::sync::Notify;

    static GO_PLUGIN: GoAdapter = GoAdapter;

    enum JavaPlan {
        Warming,
        Session { endpoint: String },
    }

    struct TestJavaBackend {
        plan: JavaPlan,
        entered: Option<Arc<Notify>>,
        release: Option<Arc<Notify>>,
    }

    impl TestJavaBackend {
        fn warming() -> Self {
            Self {
                plan: JavaPlan::Warming,
                entered: None,
                release: None,
            }
        }

        fn blocked_warming() -> (Self, Arc<Notify>, Arc<Notify>) {
            let entered = Arc::new(Notify::new());
            let release = Arc::new(Notify::new());
            (
                Self {
                    plan: JavaPlan::Warming,
                    entered: Some(Arc::clone(&entered)),
                    release: Some(Arc::clone(&release)),
                },
                entered,
                release,
            )
        }

        fn session(endpoint: String) -> Self {
            Self {
                plan: JavaPlan::Session { endpoint },
                entered: None,
                release: None,
            }
        }
    }

    #[async_trait::async_trait]
    impl LanguageBackend for TestJavaBackend {
        fn plugin(&self) -> &dyn DebugAdapterPlugin {
            &GO_PLUGIN
        }

        async fn plan(
            &self,
            _state: &AppStateWrapper,
            _unit: &ExecWorkspace,
            _request: &crate::dap::adapter::DebugRequest,
        ) -> Result<SessionPlan, AppError> {
            if let Some(entered) = &self.entered {
                entered.notify_one();
            }
            if let Some(release) = &self.release {
                release.notified().await;
            }
            Ok(match &self.plan {
                JavaPlan::Warming => SessionPlan::Warming {
                    detail: "indexing".into(),
                },
                JavaPlan::Session { endpoint } => SessionPlan::Launch {
                    route: SessionRoutePlan::Connect {
                        endpoint: endpoint.clone(),
                    },
                    config: Box::new(go_launch_config("Java")),
                    notes: Vec::new(),
                },
            })
        }

        async fn adapter_source_path(
            &self,
            _state: &AppStateWrapper,
            _target: &ExecTarget,
            _classpath: &[String],
            identity: &str,
        ) -> SourcePathResolution {
            SourcePathResolution::Adapter(PathBuf::from(identity))
        }
    }

    fn java_request(project_id: &str) -> DebugRequest {
        DebugRequest {
            request_id: "req-java".into(),
            project_id: project_id.into(),
            worktree_path: None,
            target: DebugTarget::Java {
                probe_class: "com.example.A".into(),
                cwd: "/proj".into(),
                test_name: "Debug test: com.example.A".into(),
                main_class: "com.example.A".into(),
                args: Vec::new(),
                launcher_jar: None,
                project_name: None,
            },
            origin_source: "src/com/example/A.java".into(),
            submission_key: "p|java|A".into(),
            label: "Debug test: com.example.A".into(),
        }
    }

    fn native_request(project_id: &str) -> DebugRequest {
        DebugRequest {
            request_id: "req-native".into(),
            project_id: project_id.into(),
            worktree_path: None,
            target: DebugTarget::Native {
                language: DebugLanguage::Go,
                target_kind: TargetKind::Test,
                source_file: "pkg/example_test.go".into(),
                selector: "TestExample".into(),
                variant: None,
                enrichment: Value::Null,
            },
            origin_source: "pkg/example_test.go".into(),
            submission_key: "p|native".into(),
            label: "Debug test".into(),
        }
    }

    fn states(sink: &RecordingSink) -> Vec<AttemptState> {
        sink.attempt_events()
            .into_iter()
            .map(|event| event.attempt.state)
            .collect()
    }

    #[tokio::test]
    async fn admit_start_returns_before_background_drive_and_broadcasts_ordered_snapshots() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let state = Arc::new(state);
        let (backend, entered, release) = TestJavaBackend::blocked_warming();
        state
            .dap_manager
            .register_backend(AdapterKind::Java, Arc::new(backend));
        let sink = RecordingSink::new();

        let admitted = admit_start(&state.dap_manager, java_request(&project_id), sink.clone())
            .expect("admit");
        assert_eq!(admitted.accepted.seq, 1);
        assert_eq!(states(&sink), vec![AttemptState::Requested]);
        assert!(matches!(sink.attempt_events()[0].kind, EventKind::Started));

        let drive_state = Arc::clone(&state);
        let drive_sink = sink.clone();
        let attempt_id = admitted.accepted.attempt_id.clone();
        let request = admitted.request.clone();
        let handle = tokio::spawn(async move {
            drive_state
                .dap_manager
                .drive_attempt(&drive_state, drive_sink, &attempt_id, request)
                .await
        });

        entered.notified().await;
        assert!(
            !handle.is_finished(),
            "accepted must precede background completion"
        );
        assert_eq!(
            states(&sink),
            vec![
                AttemptState::Requested,
                AttemptState::Preparing,
                AttemptState::Starting
            ]
        );

        release.notify_one();
        let final_attempt = handle
            .await
            .expect("join drive task")
            .expect("drive result");
        assert_eq!(final_attempt.state, AttemptState::Failed);
        assert_eq!(
            final_attempt
                .error
                .as_ref()
                .map(|error| error.code.as_str()),
            Some("java_backend_warming")
        );
        assert_eq!(
            states(&sink),
            vec![
                AttemptState::Requested,
                AttemptState::Preparing,
                AttemptState::Starting,
                AttemptState::Failed
            ]
        );
    }

    #[tokio::test]
    async fn cancel_during_background_drive_keeps_cancelled_terminal_sticky() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let state = Arc::new(state);
        let (backend, entered, release) = TestJavaBackend::blocked_warming();
        state
            .dap_manager
            .register_backend(AdapterKind::Java, Arc::new(backend));
        let sink = RecordingSink::new();
        let admitted = admit_start(&state.dap_manager, java_request(&project_id), sink.clone())
            .expect("admit");
        let attempt_id = admitted.accepted.attempt_id.clone();

        let drive_state = Arc::clone(&state);
        let drive_sink = sink.clone();
        let request = admitted.request.clone();
        let handle = tokio::spawn(async move {
            drive_state
                .dap_manager
                .drive_attempt(&drive_state, drive_sink, &attempt_id, request)
                .await
        });
        entered.notified().await;

        let cancelled = cancel_attempt(
            &state.dap_manager,
            &admitted.accepted.attempt_id,
            sink.clone(),
        )
        .expect("cancel");
        assert_eq!(cancelled.state, AttemptState::Cancelled);
        assert_eq!(
            sink.attempt_events()
                .last()
                .map(|event| event.attempt.state),
            Some(AttemptState::Cancelled)
        );

        release.notify_one();
        let final_attempt = handle
            .await
            .expect("join drive task")
            .expect("drive result");
        assert_eq!(final_attempt.state, AttemptState::Cancelled);
        let event_states = states(&sink);
        let cancel_index = event_states
            .iter()
            .rposition(|state| *state == AttemptState::Cancelled)
            .expect("cancelled event");
        assert_eq!(cancel_index, event_states.len() - 1);
    }

    #[tokio::test]
    async fn admit_retry_broadcasts_superseded_and_uses_stored_request_snapshot() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let state = Arc::new(state);
        state
            .dap_manager
            .register_backend(AdapterKind::Java, Arc::new(TestJavaBackend::warming()));
        let sink = RecordingSink::new();
        let request = java_request(&project_id);
        let admitted =
            admit_start(&state.dap_manager, request.clone(), sink.clone()).expect("admit");

        let retried =
            admit_retry(&state.dap_manager, &request.request_id, sink.clone()).expect("retry");
        assert_eq!(retried.accepted.seq, 2);
        assert_eq!(retried.request, request);
        let events = sink.attempt_events();
        let tail: Vec<_> = events.iter().rev().take(2).rev().collect();
        assert_eq!(tail[0].attempt.state, AttemptState::Cancelled);
        assert_eq!(tail[0].attempt.attempt_id, admitted.accepted.attempt_id);
        assert!(matches!(tail[1].kind, EventKind::Retried));
        assert_eq!(tail[1].attempt.attempt_id, retried.accepted.attempt_id);

        let final_attempt = state
            .dap_manager
            .drive_attempt(
                &state,
                sink.clone(),
                &retried.accepted.attempt_id,
                retried.request.clone(),
            )
            .await
            .expect("drive retried");
        assert_eq!(final_attempt.state, AttemptState::Failed);
        assert_eq!(
            state
                .dap_manager
                .list_attempts(&project_id)
                .iter()
                .filter(|attempt| attempt.request_id == request.request_id)
                .count(),
            2
        );
    }

    struct BroadcastSink {
        windows: Vec<Arc<RecordingSink>>,
    }

    impl BroadcastSink {
        fn new(count: usize) -> (Arc<Self>, Vec<Arc<RecordingSink>>) {
            let windows: Vec<_> = (0..count).map(|_| RecordingSink::new()).collect();
            (
                Arc::new(Self {
                    windows: windows.clone(),
                }),
                windows,
            )
        }
    }

    impl DapEventSink for BroadcastSink {
        fn debug_event(&self, payload: DapEventPayload) {
            for window in &self.windows {
                window.debug_event(payload.clone());
            }
        }

        fn session_status(&self, info: DapSessionInfo) {
            for window in &self.windows {
                window.session_status(info.clone());
            }
        }

        fn attempt_event(&self, event: DebugAttemptEvent) {
            for window in &self.windows {
                window.attempt_event(event.clone());
            }
        }
    }

    #[tokio::test]
    async fn multi_window_broadcast_and_late_window_replay_from_list_snapshots() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let (state, project_id) = plain_project_state(&tmp);
        let state = Arc::new(state);
        let adapter = FakeAdapter::start().await;
        state.dap_manager.register_backend(
            AdapterKind::Java,
            Arc::new(TestJavaBackend::session(adapter.addr().to_string())),
        );
        let (sink, windows) = BroadcastSink::new(2);
        let admitted = admit_start(&state.dap_manager, java_request(&project_id), sink.clone())
            .expect("admit");
        let attempt = state
            .dap_manager
            .drive_attempt(
                &state,
                sink.clone(),
                &admitted.accepted.attempt_id,
                admitted.request.clone(),
            )
            .await
            .expect("drive");
        assert_eq!(attempt.state, AttemptState::Running);
        assert!(attempt.session_id.is_some());

        let first: Vec<_> = windows[0]
            .attempt_events()
            .into_iter()
            .map(|event| (event.attempt.attempt_id, event.attempt.state))
            .collect();
        let second: Vec<_> = windows[1]
            .attempt_events()
            .into_iter()
            .map(|event| (event.attempt.attempt_id, event.attempt.state))
            .collect();
        assert_eq!(
            first, second,
            "every window must receive the same event stream"
        );
        assert_eq!(
            first.iter().map(|(_, state)| *state).collect::<Vec<_>>(),
            vec![
                AttemptState::Requested,
                AttemptState::Preparing,
                AttemptState::Starting,
                AttemptState::Running
            ]
        );

        // A late window missed every event: it replays current state from the
        // authoritative list snapshots instead of relying on event history.
        let replayed_attempts = state.dap_manager.list_attempts(&project_id);
        assert_eq!(replayed_attempts.len(), 1);
        assert_eq!(replayed_attempts[0].state, AttemptState::Running);
        assert_eq!(replayed_attempts[0].session_id, attempt.session_id);
        let sessions = state.dap_manager.list_sessions(&project_id).await;
        assert_eq!(sessions.len(), 1);
        assert_eq!(
            sessions[0].session_id,
            attempt.session_id.clone().expect("session")
        );
    }

    #[test]
    fn multi_window_sink_clones_payload_for_each_window() {
        let (sink, windows) = BroadcastSink::new(3);
        let attempts = crate::dap::attempts::AttemptRegistry::new();
        let request = native_request("p1");
        let attempt = attempts
            .insert(&request, "a1", AttemptCause::Initial)
            .expect("insert");
        sink.attempt_event(DebugAttemptEvent {
            kind: DebugAttemptEventKind::Started,
            attempt,
        });
        for window in windows {
            assert_eq!(window.attempt_events().len(), 1);
            assert_eq!(
                window.attempt_events()[0].attempt.state,
                AttemptState::Requested
            );
        }
    }
}
