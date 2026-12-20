//! JDTLS Java driver.

use std::sync::Arc;

use serde_json::json;

use super::driver_support::{cleanup_created_session, AttemptDriver};
use super::registry::AttemptRegistry;
use super::types::{AttemptError, AttemptTransition, DebugAttempt, JavaDebugRequest};
use crate::dap::adapter::{DebugRequest as LanguageDebugRequest, DebugStartOutcome};
use crate::dap::context::DapContext;
use crate::dap::events::DapEventSink;
use crate::dap::launch;
use crate::dap::operation_service::OperationRuntime;
use crate::dap::types::JavaJdtlsTarget;
use crate::AppError;

pub(crate) async fn drive_java(
    ctx: &DapContext<'_>,
    sink: Arc<dyn DapEventSink>,
    attempts: &AttemptRegistry,
    attempt_id: &str,
    request: &JavaDebugRequest,
    runtime: Arc<OperationRuntime>,
) -> Result<(DebugStartOutcome, DebugAttempt), AppError> {
    let driver = AttemptDriver::new(attempts, Arc::clone(&sink), attempt_id);
    let target = JavaJdtlsTarget {
        probe_class: request.target.probe_class.clone(),
        cwd: request.target.cwd.clone(),
        test_name: request.target.test_name.clone(),
        main_class: request.target.main_class.clone(),
        args: request.target.args.clone(),
        launcher_jar: request.target.launcher_jar.clone(),
        project_name: request.target.project_name.clone(),
    };
    driver.advance(AttemptTransition::Preparing)?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return Ok(cancelled_outcome(driver.current()?));
    }
    driver.advance(AttemptTransition::SessionStarting { session_id: None })?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return Ok(cancelled_outcome(driver.current()?));
    }
    let language_request = LanguageDebugRequest::JavaJdtls {
        project_id: request.project_id.clone(),
        worktree_path: request.worktree_path.clone(),
        target,
    };
    let cancel_signal = runtime.cancellation_handle();
    let outcome = tokio::select! {
        outcome = launch::start_language_debug(ctx, sink, language_request) => match outcome {
            Ok(outcome) => outcome,
            Err(error) => {
                driver.fail(AttemptError {
                    code: "java_backend_failed".into(),
                    message: error.to_string(),
                    stdout_tail: None,
                    stderr_tail: None,
                    remediation: None,
                })?;
                return Err(error);
            }
        },
        _ = cancel_signal.notified() => return Ok(cancelled_outcome(driver.current()?)),
    };
    match outcome {
        DebugStartOutcome::Session { session } => {
            if runtime.is_cancelled() || driver.is_terminal() {
                cleanup_created_session(ctx, &session.session_id).await;
                return Ok(cancelled_outcome(driver.current()?));
            }
            let attempt = driver.advance(AttemptTransition::SessionReady {
                session_id: session.session_id.clone(),
            })?;
            Ok((DebugStartOutcome::Session { session }, attempt))
        }
        DebugStartOutcome::Warming { detail } => {
            let attempt = driver.fail(AttemptError {
                code: "java_backend_warming".into(),
                message: detail.clone(),
                stdout_tail: None,
                stderr_tail: None,
                remediation: Some(json!({ "retryable": true })),
            })?;
            Ok((DebugStartOutcome::Warming { detail }, attempt))
        }
        DebugStartOutcome::Unavailable {
            message,
            statically_detectable,
        } => {
            let attempt = driver.fail(AttemptError {
                code: "java_backend_unavailable".into(),
                message: message.clone(),
                stdout_tail: None,
                stderr_tail: None,
                remediation: Some(json!({ "staticallyDetectable": statically_detectable })),
            })?;
            Ok((
                DebugStartOutcome::Unavailable {
                    message,
                    statically_detectable,
                },
                attempt,
            ))
        }
    }
}

fn cancelled_outcome(attempt: DebugAttempt) -> (DebugStartOutcome, DebugAttempt) {
    (
        DebugStartOutcome::Unavailable {
            message: "Debug attempt was cancelled".into(),
            statically_detectable: false,
        },
        attempt,
    )
}
