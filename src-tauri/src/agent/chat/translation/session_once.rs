//! 会话式单 turn 驱动（OpenCode 临时会话与自定义 chat 回退共用）。

use std::future::Future;
use std::time::Duration;

use async_trait::async_trait;
use tokio::sync::oneshot;

use crate::agent::chat::adapter::{AgentAdapter, AgentContext, AgentSession};
use crate::agent::chat::events::{DoneReason, SessionRequest, StreamEvent, TurnEndReason};
use crate::common::error::AppError;

use super::mute::mute_native_session;
use super::profile::clean_text;
use super::types::aborted_error;

/// 取消/超时后清理会话的上界（不能因为收尾卡住而吞掉主结果/错误）。
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(3);

/// 临时会话收尾时删除原生会话的端口（可注入接缝，测试不依赖真实 serve）。
#[async_trait]
pub(crate) trait NativeSessionCleanup: Send + Sync {
    async fn delete_native_session(&self, session_id: &str) -> Result<(), AppError>;
}

/// 生产实现：OpenCode 临时会话结束时 DELETE serve 侧 session。
pub(crate) struct ServeSessionCleanup;

#[async_trait]
impl NativeSessionCleanup for ServeSessionCleanup {
    async fn delete_native_session(&self, session_id: &str) -> Result<(), AppError> {
        crate::agent::chat::adapter::opencode::delete_session_by_id(session_id).await
    }
}

pub(crate) static SERVE_SESSION_CLEANUP: ServeSessionCleanup = ServeSessionCleanup;

/// 驱动一个 `AgentSession` 到终态，聚合 `TextDelta` 为完整文本。
///
/// `RequestApproval` 自动拒绝（翻译上下文不做写操作；即便权限规则未生效也不会卡审批）。
pub(crate) async fn drive_turn_to_text<S>(
    session: &mut S,
    timeout: Duration,
    cancel: impl Future<Output = ()>,
) -> Result<String, AppError>
where
    S: AgentSession + ?Sized,
{
    let deadline = tokio::time::Instant::now() + timeout;
    let mut buffer = String::new();
    tokio::pin!(cancel);

    loop {
        tokio::select! {
            event = session.next() => match event {
                Some(Ok(StreamEvent::TextDelta { delta, .. })) => {
                    buffer.push_str(&delta);
                }
                Some(Ok(StreamEvent::TurnEnd { reason: TurnEndReason::Completed, .. })) => {
                    return Ok(clean_text(&buffer));
                }
                Some(Ok(StreamEvent::TurnEnd { reason, .. })) => {
                    return Err(AppError::Agent(format!("翻译 turn 未完成: {reason:?}")));
                }
                Some(Ok(StreamEvent::SessionDone { reason: DoneReason::Completed, .. })) => {
                    return Ok(clean_text(&buffer));
                }
                Some(Ok(StreamEvent::SessionDone { reason, .. })) => {
                    return Err(AppError::Agent(format!("翻译会话未正常完成: {reason:?}")));
                }
                Some(Ok(StreamEvent::Error { message, .. })) => {
                    return Err(AppError::Agent(message));
                }
                Some(Ok(StreamEvent::RequestApproval { call_id, .. })) => {
                    let _ = session
                        .send(SessionRequest::Approve {
                            call_id,
                            allow: false,
                        })
                        .await;
                }
                Some(Ok(StreamEvent::UserInput { .. })) => {
                    return Err(AppError::Agent("翻译 agent 请求额外输入，已终止".into()));
                }
                Some(Ok(_)) => {}
                Some(Err(err)) => return Err(err),
                None => return Err(AppError::Agent("翻译会话提前结束".into())),
            },
            () = &mut cancel => {
                return Err(aborted_error(false));
            }
            () = tokio::time::sleep_until(deadline) => {
                return Err(aborted_error(true));
            }
        }
    }
}

/// 创建临时会话 → 登记静音 → 跑单 turn → **无论结果如何**都 cancel 会话
/// （+ 可选经 `cleanup` 删除原生会话，用于 OpenCode serve 侧临时会话）。
pub(crate) async fn run_ephemeral_session_turn(
    adapter: &dyn AgentAdapter,
    ctx: &AgentContext,
    cancel_rx: oneshot::Receiver<()>,
    timeout: Duration,
    cleanup: Option<&dyn NativeSessionCleanup>,
) -> Result<String, AppError> {
    let mut session = adapter.create(ctx).await?;
    let native_sid = session.resume_id();
    if let Some(sid) = native_sid.as_deref() {
        mute_native_session(sid);
    }

    let result = {
        let cancel = async move {
            let _ = cancel_rx.await;
        };
        drive_turn_to_text(session.as_mut(), timeout, cancel).await
    };

    let _ = tokio::time::timeout(CLEANUP_TIMEOUT, session.cancel()).await;
    drop(session);

    if let (Some(cleanup), Some(sid)) = (cleanup, native_sid.as_deref()) {
        if let Err(err) = cleanup.delete_native_session(sid).await {
            log::warn!("[translation] failed to delete temporary native session {sid}: {err}");
        }
    }

    result
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    use async_trait::async_trait;

    use crate::agent::chat::adapter::AgentKind;
    use crate::agent::chat::capabilities::{ChatCapabilities, ConfigCapability};
    use crate::common::agent::types::AgentConfig;
    use crate::common::error::AppError;

    use super::super::mute::is_native_session_muted;
    use super::*;

    fn delta(text: &str) -> StreamEvent {
        StreamEvent::TextDelta {
            session_id: "tr_1".into(),
            delta: text.into(),
        }
    }

    fn turn_end(reason: TurnEndReason) -> StreamEvent {
        StreamEvent::TurnEnd {
            session_id: "tr_1".into(),
            turn_id: "t1".into(),
            reason,
        }
    }

    #[derive(Default)]
    struct FakeSession {
        events: VecDeque<Result<StreamEvent, AppError>>,
        sent: Arc<Mutex<Vec<String>>>,
        cancel_calls: Arc<Mutex<usize>>,
        resume: Option<String>,
        pending_forever: bool,
    }

    #[async_trait]
    impl AgentSession for FakeSession {
        async fn next(&mut self) -> Option<Result<StreamEvent, AppError>> {
            if self.pending_forever {
                std::future::pending::<()>().await;
            }
            self.events.pop_front()
        }

        async fn send(&mut self, req: SessionRequest) -> Result<(), AppError> {
            let label = match req {
                SessionRequest::Approve { call_id, allow } => {
                    format!("approve:{call_id}:{allow}")
                }
                _ => "other".into(),
            };
            self.sent.lock().unwrap().push(label);
            Ok(())
        }

        async fn cancel(&mut self) {
            *self.cancel_calls.lock().unwrap() += 1;
        }

        fn resume_id(&self) -> Option<String> {
            self.resume.clone()
        }
    }

    fn session(events: Vec<Result<StreamEvent, AppError>>) -> FakeSession {
        FakeSession {
            events: events.into(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn aggregates_text_deltas_until_completed_turn_end() {
        let mut s = session(vec![
            Ok(delta("[\"a\",")),
            Ok(delta("\"b\"]")),
            Ok(turn_end(TurnEndReason::Completed)),
        ]);
        let text = drive_turn_to_text(&mut s, Duration::from_secs(5), std::future::pending())
            .await
            .unwrap();
        assert_eq!(text, "[\"a\",\"b\"]");
    }

    #[tokio::test]
    async fn propagates_error_events_and_non_completed_reasons() {
        let mut s = session(vec![Err(AppError::Agent("boom".into()))]);
        let err = drive_turn_to_text(&mut s, Duration::from_secs(5), std::future::pending())
            .await
            .unwrap_err();
        assert!(err.to_string().contains("boom"));

        let mut stopped = session(vec![Ok(turn_end(TurnEndReason::Stopped))]);
        assert!(
            drive_turn_to_text(&mut stopped, Duration::from_secs(5), std::future::pending())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn approval_requests_are_auto_rejected_then_flow_continues() {
        let mut s = session(vec![
            Ok(StreamEvent::RequestApproval {
                session_id: "tr_1".into(),
                call_id: "call-1".into(),
                tool: "bash".into(),
                title: "t".into(),
                prompt: "p".into(),
                diff: None,
                cmd: None,
            }),
            Ok(delta("[\"ok\"]")),
            Ok(turn_end(TurnEndReason::Completed)),
        ]);
        let text = drive_turn_to_text(&mut s, Duration::from_secs(5), std::future::pending())
            .await
            .unwrap();
        assert_eq!(text, "[\"ok\"]");
        assert_eq!(s.sent.lock().unwrap().as_slice(), &["approve:call-1:false"]);
    }

    #[tokio::test]
    async fn user_input_request_terminates_the_turn() {
        let mut s = session(vec![Ok(StreamEvent::UserInput {
            session_id: "tr_1".into(),
            turn_id: "t1".into(),
            prompt: "which?".into(),
            options: vec![],
        })]);
        let err = drive_turn_to_text(&mut s, Duration::from_secs(5), std::future::pending())
            .await
            .unwrap_err();
        assert!(err.to_string().contains("额外输入"));
    }

    #[derive(Default)]
    struct FakeCleanup {
        deleted: Arc<Mutex<Vec<String>>>,
        fail: bool,
    }

    #[async_trait]
    impl NativeSessionCleanup for FakeCleanup {
        async fn delete_native_session(&self, session_id: &str) -> Result<(), AppError> {
            self.deleted.lock().unwrap().push(session_id.to_string());
            if self.fail {
                Err(AppError::Agent("delete failed".into()))
            } else {
                Ok(())
            }
        }
    }

    /// 假 adapter：返回脚本化事件或永远 pending 的 session，用于验证四条路径 cleanup。
    struct FakeAdapter {
        cancel_calls: Arc<Mutex<usize>>,
        native_id: String,
        events: Vec<Result<StreamEvent, AppError>>,
        pending_forever: bool,
    }

    #[async_trait]
    impl AgentAdapter for FakeAdapter {
        fn kind(&self) -> AgentKind {
            AgentKind::Custom
        }

        async fn create(&self, _ctx: &AgentContext) -> Result<Box<dyn AgentSession>, AppError> {
            Ok(Box::new(FakeSession {
                events: self.events.clone().into(),
                pending_forever: self.pending_forever,
                resume: Some(self.native_id.clone()),
                cancel_calls: Arc::clone(&self.cancel_calls),
                ..Default::default()
            }))
        }

        fn chat_capabilities(&self) -> ChatCapabilities {
            ChatCapabilities {
                config: ConfigCapability::None,
                approvals: false,
                commands: false,
                resume: false,
                multi_turn: false,
            }
        }

        async fn list_models(
            &self,
            _config: &AgentConfig,
        ) -> Result<Vec<crate::common::agent::types::ModelInfo>, AppError> {
            Ok(vec![])
        }
    }

    fn fake_adapter(
        native_id: &str,
        events: Vec<Result<StreamEvent, AppError>>,
        pending_forever: bool,
    ) -> (FakeAdapter, Arc<Mutex<usize>>) {
        let calls = Arc::new(Mutex::new(0));
        (
            FakeAdapter {
                cancel_calls: Arc::clone(&calls),
                native_id: native_id.into(),
                events,
                pending_forever,
            },
            calls,
        )
    }

    fn ctx() -> AgentContext {
        AgentContext {
            agent_id: "fake".into(),
            session_id: "tr_test_cancel".into(),
            cwd: std::env::temp_dir().display().to_string(),
            workspace: crate::common::git::WorkspaceSession::main("p1"),
            project_name: "p".into(),
            env: "local".into(),
            skills: vec![],
            files: vec![],
            mode: "auto".into(),
            prompt: "p".into(),
            model_id: None,
            ephemeral: true,
        }
    }

    #[tokio::test]
    async fn success_path_cancels_and_deletes_native_session() {
        let cleanup = FakeCleanup::default();
        let (adapter, calls) = fake_adapter(
            "fake-native-success-1",
            vec![
                Ok(delta("[\"ok\"]")),
                Ok(turn_end(TurnEndReason::Completed)),
            ],
            false,
        );
        let (_tx, rx) = oneshot::channel::<()>();
        let result = run_ephemeral_session_turn(
            &adapter,
            &ctx(),
            rx,
            Duration::from_secs(5),
            Some(&cleanup),
        )
        .await;
        assert_eq!(result.unwrap(), "[\"ok\"]");
        assert_eq!(*calls.lock().unwrap(), 1, "success must still cancel");
        assert_eq!(
            cleanup.deleted.lock().unwrap().as_slice(),
            &["fake-native-success-1"]
        );
        assert!(is_native_session_muted("fake-native-success-1"));
    }

    #[tokio::test]
    async fn error_path_cancels_and_deletes_native_session() {
        let cleanup = FakeCleanup {
            fail: true,
            ..Default::default()
        };
        let (adapter, calls) = fake_adapter(
            "fake-native-error-1",
            vec![Err(AppError::Agent("boom".into()))],
            false,
        );
        let (_tx, rx) = oneshot::channel::<()>();
        let err = run_ephemeral_session_turn(
            &adapter,
            &ctx(),
            rx,
            Duration::from_secs(5),
            Some(&cleanup),
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains("boom"), "{err}");
        assert_eq!(*calls.lock().unwrap(), 1, "error must still cancel");
        assert_eq!(
            cleanup.deleted.lock().unwrap().as_slice(),
            &["fake-native-error-1"],
            "delete failure must not mask the primary error"
        );
        assert!(is_native_session_muted("fake-native-error-1"));
    }

    #[tokio::test]
    async fn cancel_fires_mute_registration_and_cleanup() {
        let cleanup = FakeCleanup::default();
        let (adapter, calls) = fake_adapter("fake-native-cancel-1", vec![], true);
        let (tx, rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let result = run_ephemeral_session_turn(
                &adapter,
                &ctx(),
                rx,
                Duration::from_secs(30),
                Some(&cleanup),
            )
            .await;
            (result, cleanup)
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        let _ = tx.send(());
        let (result, cleanup) = tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .expect("cancel must settle in bounded time")
            .expect("join ok");
        assert!(matches!(result, Err(AppError::InvalidInput(_))));
        assert_eq!(
            *calls.lock().unwrap(),
            1,
            "cancel must be invoked on cleanup"
        );
        assert_eq!(
            cleanup.deleted.lock().unwrap().as_slice(),
            &["fake-native-cancel-1"]
        );
        assert!(is_native_session_muted("fake-native-cancel-1"));
    }

    #[tokio::test]
    async fn timeout_fires_cleanup_and_reports_timeout() {
        let cleanup = FakeCleanup::default();
        let (adapter, calls) = fake_adapter("fake-native-timeout-1", vec![], true);
        let (_tx, rx) = oneshot::channel::<()>();
        let result = run_ephemeral_session_turn(
            &adapter,
            &ctx(),
            rx,
            Duration::from_millis(30),
            Some(&cleanup),
        )
        .await;
        let err = result.unwrap_err();
        assert!(err.to_string().contains("超时"), "{err}");
        assert_eq!(*calls.lock().unwrap(), 1);
        assert_eq!(
            cleanup.deleted.lock().unwrap().as_slice(),
            &["fake-native-timeout-1"]
        );
        assert!(is_native_session_muted("fake-native-timeout-1"));
    }
}
