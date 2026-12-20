//! Launch-config driver.

use std::sync::Arc;

use super::driver_support::{cleanup_created_session, AttemptDriver};
use super::registry::AttemptRegistry;
use super::types::{AttemptTransition, ConfigDebugRequest, DebugAttempt};
use crate::dap::context::DapContext;
use crate::dap::events::DapEventSink;
use crate::dap::launch;
use crate::dap::operation_service::OperationRuntime;
use crate::dap::project_context::resolve_exec_workspace;
use crate::AppError;

pub(crate) async fn drive_config(
    ctx: &DapContext<'_>,
    sink: Arc<dyn DapEventSink>,
    attempts: &AttemptRegistry,
    attempt_id: &str,
    request: &ConfigDebugRequest,
    runtime: Arc<OperationRuntime>,
) -> Result<DebugAttempt, AppError> {
    let driver = AttemptDriver::new(attempts, Arc::clone(&sink), attempt_id);
    driver.advance(AttemptTransition::Preparing)?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return driver.current();
    }
    let exec = match resolve_exec_workspace(
        ctx.state,
        &request.project_id,
        request.worktree_path.as_deref(),
    )
    .await
    {
        Ok(exec) => exec,
        Err(error) => {
            return driver.fail_with_output(
                "workspace_failed",
                error.to_string(),
                String::new(),
                String::new(),
            )
        }
    };
    driver.advance(AttemptTransition::SessionStarting { session_id: None })?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return driver.current();
    }
    let cancel_signal = runtime.cancellation_handle();
    let info = match tokio::select! {
        info = launch::launch_session(
            ctx,
            sink,
            &request.project_id,
            &exec,
            request.config.clone(),
            request.current_file.as_deref(),
            launch::SessionRoute::spawn(),
        ) => info,
        _ = cancel_signal.notified() => return driver.current(),
    } {
        Ok(info) => info,
        Err(error) => {
            return driver.fail_with_output(
                "launch_failed",
                error.to_string(),
                String::new(),
                String::new(),
            )
        }
    };
    if runtime.is_cancelled() || driver.is_terminal() {
        cleanup_created_session(ctx, &info.session_id).await;
        return driver.current();
    }
    driver.advance(AttemptTransition::SessionReady {
        session_id: info.session_id,
    })
}
