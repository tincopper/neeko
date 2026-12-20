//! Native build → artifact → launch driver.

use std::sync::Arc;

use super::driver_support::{cleanup_created_session, AttemptDriver};
use super::providers::{ArtifactResolution, BuildProviderRegistry};
use super::registry::AttemptRegistry;
use super::types::{AttemptError, AttemptTransition, DebugAttempt, NativeDebugRequest};
use crate::dap::build::build_test_binary_in_workspace_cancellable;
use crate::dap::context::DapContext;
use crate::dap::events::DapEventSink;
use crate::dap::launch;
use crate::dap::operation_service::OperationRuntime;
use crate::dap::project_context::resolve_exec_workspace;
use crate::AppError;

pub(crate) async fn drive_native(
    ctx: &DapContext<'_>,
    sink: Arc<dyn DapEventSink>,
    attempts: &AttemptRegistry,
    attempt_id: &str,
    request: &NativeDebugRequest,
    runtime: Arc<OperationRuntime>,
    providers: &BuildProviderRegistry,
) -> Result<DebugAttempt, AppError> {
    let driver = AttemptDriver::new(attempts, Arc::clone(&sink), attempt_id);
    driver.advance(AttemptTransition::Preparing)?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return driver.current();
    }
    let Some(provider) = providers.get(request.language) else {
        return driver.fail(AttemptError {
            code: "unsupported_target".into(),
            message: "native debug operation requires a build provider".into(),
            stdout_tail: None,
            stderr_tail: None,
            remediation: None,
        });
    };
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
    let spec = match provider.plan_build(&exec, request).await {
        Ok(spec) => spec,
        Err(error) => {
            return driver.fail_with_output(
                "build_plan_failed",
                error.to_string(),
                String::new(),
                String::new(),
            )
        }
    };
    driver.advance(AttemptTransition::BuildStarted)?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return driver.current();
    }
    let output = match build_test_binary_in_workspace_cancellable(
        &exec,
        &spec.program,
        &spec.args,
        &spec.cwd,
        Some(runtime.cancellation_handle()),
    )
    .await
    {
        Ok(output) if output.exit_code == 0 => output,
        Ok(output) => {
            return driver.fail_with_output(
                "build_failed",
                "debug build failed".into(),
                output.stdout,
                output.stderr,
            )
        }
        Err(error) => {
            if runtime.is_cancelled() {
                return driver.current();
            }
            return driver.fail_with_output(
                "build_spawn_failed",
                error.to_string(),
                String::new(),
                String::new(),
            );
        }
    };
    let artifact = match provider
        .resolve_artifact(&exec, request, &output, &spec)
        .await
    {
        Ok(ArtifactResolution::Ready(artifact)) => artifact,
        Ok(ArtifactResolution::Missing) => {
            return driver.fail_with_output(
                "binary_not_found",
                "no debug artifact found".into(),
                String::new(),
                String::new(),
            )
        }
        Ok(ArtifactResolution::Ambiguous { candidates }) => {
            return driver.fail_with_output(
                "binary_ambiguous",
                format!("multiple debug artifacts: {}", candidates.join(", ")),
                String::new(),
                String::new(),
            )
        }
        Err(error) => {
            return driver.fail_with_output(
                "artifact_resolve_failed",
                error.to_string(),
                String::new(),
                String::new(),
            )
        }
    };
    driver.advance(AttemptTransition::ArtifactResolved(artifact.clone()))?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return driver.current();
    }
    driver.advance(AttemptTransition::SessionStarting { session_id: None })?;
    if driver.is_terminal() || runtime.is_cancelled() {
        return driver.current();
    }
    let config = provider.launch_config(request, &artifact, &exec.root);
    let cancel_signal = runtime.cancellation_handle();
    let info = match tokio::select! {
        info = launch::launch_session(
            ctx, sink, &request.project_id, &exec, config, None, launch::SessionRoute::spawn(),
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
