//! Shared attempt transition, event, failure and cleanup helpers for drivers.

use std::sync::Arc;

use super::api::{DebugAttemptEvent, DebugAttemptEventKind};
use super::registry::{AttemptRegistry, AttemptRegistryError};
use super::types::{AttemptError, AttemptTransition, DebugAttempt};
use crate::dap::context::DapContext;
use crate::dap::events::DapEventSink;
use crate::AppError;

pub(crate) struct AttemptDriver<'a> {
    attempts: &'a AttemptRegistry,
    sink: Arc<dyn DapEventSink>,
    attempt_id: &'a str,
}

impl<'a> AttemptDriver<'a> {
    pub(crate) fn new(
        attempts: &'a AttemptRegistry,
        sink: Arc<dyn DapEventSink>,
        attempt_id: &'a str,
    ) -> Self {
        Self {
            attempts,
            sink,
            attempt_id,
        }
    }

    pub(crate) fn current(&self) -> Result<DebugAttempt, AppError> {
        self.attempts
            .get(self.attempt_id)
            .ok_or_else(|| AppError::Dap("attempt disappeared".into()))
    }

    pub(crate) fn is_terminal(&self) -> bool {
        self.attempts
            .get(self.attempt_id)
            .is_some_and(|attempt| attempt.state.is_terminal())
    }

    pub(crate) fn advance(&self, event: AttemptTransition) -> Result<DebugAttempt, AppError> {
        let current = self.current()?;
        if current.state.is_terminal() {
            return Ok(current);
        }
        let next = self
            .attempts
            .transition(self.attempt_id, event)
            .map_err(app_error)?;
        self.sink.attempt_event(DebugAttemptEvent {
            kind: DebugAttemptEventKind::Updated,
            attempt: next.clone(),
        });
        Ok(next)
    }

    pub(crate) fn fail(&self, error: AttemptError) -> Result<DebugAttempt, AppError> {
        self.advance(AttemptTransition::Failed(error))
    }

    pub(crate) fn fail_with_output(
        &self,
        code: &str,
        message: String,
        stdout: String,
        stderr: String,
    ) -> Result<DebugAttempt, AppError> {
        self.fail(AttemptError {
            code: code.into(),
            message,
            stdout_tail: (!stdout.is_empty()).then_some(stdout),
            stderr_tail: (!stderr.is_empty()).then_some(stderr),
            remediation: None,
        })
    }
}

pub(crate) async fn cleanup_created_session(ctx: &DapContext<'_>, session_id: &str) {
    if let Some(entry) = ctx.sessions.take(session_id).await {
        entry.shutdown().await;
    }
}

pub(crate) fn app_error(error: AttemptRegistryError) -> AppError {
    AppError::Dap(error.to_string())
}
