//! Operation admission, provider composition and task runtime ownership.

use std::sync::Arc;

use super::attempts::java_driver;
use super::attempts::orchestrator::DebugOrchestrator;
use super::attempts::providers::{BuildProviderRegistry, GoBuildProvider, RustBuildProvider};
use super::attempts::{
    AttemptCause, AttemptRegistry, AttemptTransition, DebugAttempt, DebugAttemptEvent,
    DebugAttemptEventKind, DebugLanguage, DebugRequest,
};
use super::context::DapContext;
use super::events::DapEventSink;
use super::operation_service::OperationRuntimeRegistry;
use crate::AppError;

/// The sole owner of debug operation state and background runtime handles.
pub(crate) struct DebugOperationService {
    attempts: Arc<AttemptRegistry>,
    runtimes: Arc<OperationRuntimeRegistry>,
    orchestrator: DebugOrchestrator,
}

impl DebugOperationService {
    #[must_use]
    pub(crate) fn new() -> Self {
        let mut providers = BuildProviderRegistry::default();
        providers.register(DebugLanguage::Go, Arc::new(GoBuildProvider));
        providers.register(DebugLanguage::Rust, Arc::new(RustBuildProvider));
        let providers = Arc::new(providers);
        Self {
            attempts: Arc::new(AttemptRegistry::new()),
            runtimes: Arc::new(OperationRuntimeRegistry::new()),
            orchestrator: DebugOrchestrator::new(providers),
        }
    }

    pub(crate) fn start_attempt(&self, request: &DebugRequest) -> Result<DebugAttempt, AppError> {
        self.attempts
            .insert(
                request,
                uuid::Uuid::new_v4().to_string(),
                AttemptCause::Initial,
            )
            .map_err(|error| AppError::Dap(error.to_string()))
    }

    pub(crate) fn retry_attempt(
        &self,
        request_id: &str,
        sink: Arc<dyn DapEventSink>,
    ) -> Result<(DebugAttempt, DebugRequest, Vec<DebugAttempt>), AppError> {
        let (attempt, superseded) = self
            .attempts
            .retry(request_id, uuid::Uuid::new_v4().to_string())
            .map_err(|error| AppError::Dap(error.to_string()))?;
        for previous in &superseded {
            self.runtimes.cancel(&previous.attempt_id);
            sink.attempt_event(DebugAttemptEvent {
                kind: DebugAttemptEventKind::Cancelled,
                attempt: previous.clone(),
            });
        }
        let request = self
            .attempts
            .request(request_id)
            .ok_or_else(|| AppError::NotFound(format!("Debug request not found: {request_id}")))?;
        Ok((attempt, request, superseded))
    }

    pub(crate) async fn drive_attempt(
        &self,
        ctx: &DapContext<'_>,
        sink: Arc<dyn DapEventSink>,
        attempt_id: &str,
        request: DebugRequest,
    ) -> Result<DebugAttempt, AppError> {
        let runtime = self.runtimes.register(attempt_id.to_string());
        let result = self
            .orchestrator
            .drive(ctx, sink, &self.attempts, attempt_id, &request, runtime)
            .await;
        self.runtimes.remove(attempt_id);
        result
    }

    pub(crate) async fn drive_java_attempt(
        &self,
        ctx: &DapContext<'_>,
        sink: Arc<dyn DapEventSink>,
        attempt_id: &str,
        request: &DebugRequest,
    ) -> Result<(crate::dap::adapter::DebugStartOutcome, DebugAttempt), AppError> {
        let java_request = request.java().map_err(AppError::Dap)?;
        let runtime = self.runtimes.register(attempt_id.to_string());
        let result = java_driver::drive_java(
            ctx,
            sink,
            &self.attempts,
            attempt_id,
            &java_request,
            runtime,
        )
        .await;
        self.runtimes.remove(attempt_id);
        result
    }

    pub(crate) fn cancel_operation(
        &self,
        attempt_id: &str,
        sink: Arc<dyn DapEventSink>,
    ) -> Result<DebugAttempt, AppError> {
        self.runtimes.cancel(attempt_id);
        let attempt = self
            .attempts
            .transition(attempt_id, AttemptTransition::Cancelled)
            .map_err(|error| AppError::Dap(error.to_string()))?;
        sink.attempt_event(DebugAttemptEvent {
            kind: DebugAttemptEventKind::Cancelled,
            attempt: attempt.clone(),
        });
        Ok(attempt)
    }

    #[must_use]
    pub(crate) fn list_attempts(&self, project_id: &str) -> Vec<DebugAttempt> {
        self.attempts.list_project(project_id)
    }
}
