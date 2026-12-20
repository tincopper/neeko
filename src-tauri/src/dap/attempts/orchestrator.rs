//! Thin dispatcher for Debug operation drivers.

use std::sync::Arc;

use super::providers::BuildProviderRegistry;
use super::registry::AttemptRegistry;
use super::types::{DebugAttempt, DebugRequest, DebugTarget};
use super::{config_driver, java_driver, native_driver};
use crate::dap::context::DapContext;
use crate::dap::events::DapEventSink;
use crate::dap::operation_service::OperationRuntime;
use crate::AppError;

/// Thin driver dispatcher; provider composition is owned by DebugOperationService.
pub struct DebugOrchestrator {
    providers: Arc<BuildProviderRegistry>,
}

impl DebugOrchestrator {
    pub const fn new(providers: Arc<BuildProviderRegistry>) -> Self {
        Self { providers }
    }

    /// Drive a registered attempt from Requested to a terminal state.
    pub async fn drive(
        &self,
        ctx: &DapContext<'_>,
        sink: Arc<dyn DapEventSink>,
        attempts: &AttemptRegistry,
        attempt_id: &str,
        request: &DebugRequest,
        runtime: Arc<OperationRuntime>,
    ) -> Result<DebugAttempt, AppError> {
        match &request.target {
            DebugTarget::Java { .. } => {
                let java_request = request.java().map_err(AppError::Dap)?;
                let (_, attempt) = java_driver::drive_java(
                    ctx,
                    sink,
                    attempts,
                    attempt_id,
                    &java_request,
                    Arc::clone(&runtime),
                )
                .await?;
                Ok(attempt)
            }
            DebugTarget::Native { .. } => {
                let native_request = request.native().map_err(AppError::Dap)?;
                native_driver::drive_native(
                    ctx,
                    sink,
                    attempts,
                    attempt_id,
                    &native_request,
                    Arc::clone(&runtime),
                    Arc::as_ref(&self.providers),
                )
                .await
            }
            DebugTarget::Config { .. } => {
                let config_request = request.config().map_err(AppError::Dap)?;
                config_driver::drive_config(
                    ctx,
                    sink,
                    attempts,
                    attempt_id,
                    &config_request,
                    Arc::clone(&runtime),
                )
                .await
            }
        }
    }
}
