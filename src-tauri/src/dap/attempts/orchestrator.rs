//! Drive one debug attempt through build → artifact → DAP session.
//!
//! The orchestrator owns no DAP resources; it only advances attempt snapshots via
//! `AttemptRegistry::transition` and delegates to existing DAP use-case modules.

use std::sync::Arc;

use super::api::{DebugAttemptEvent, DebugAttemptEventKind};
use super::providers::{
    ArtifactResolution, DebugBuildProvider, GoBuildProvider, RustBuildProvider,
};
use super::registry::AttemptRegistry;
use super::types::{AttemptError, AttemptTransition, DebugAttempt, DebugLanguage, DebugRequest};
use crate::dap::build::build_test_binary_in_workspace;
use crate::dap::context::DapContext;
use crate::dap::events::DapEventSink;
use crate::dap::launch;
use crate::dap::project_context::resolve_exec_workspace;
use crate::dap::types::LaunchConfig;
use crate::AppError;

/// Immutable provider registry (language differences live in provider structs).
struct DebugBuildProviders {
    go: GoBuildProvider,
    rust: RustBuildProvider,
}

impl DebugBuildProviders {
    fn provider_for(&self, language: DebugLanguage) -> &dyn DebugBuildProvider {
        match language {
            DebugLanguage::Go => &self.go,
            DebugLanguage::Rust => &self.rust,
            // Java never enters the native pipeline via this operation.
            DebugLanguage::Java => &self.go,
        }
    }
}

/// Drives native debug attempts (build → artifact → DAP session).
pub struct DebugOrchestrator {
    providers: DebugBuildProviders,
}

impl DebugOrchestrator {
    pub const fn new() -> Self {
        Self {
            providers: DebugBuildProviders {
                go: GoBuildProvider,
                rust: RustBuildProvider,
            },
        }
    }

    /// Drive a registered attempt from Requested to a terminal state.
    pub async fn drive(
        &self,
        ctx: &DapContext<'_>,
        sink: Arc<dyn DapEventSink>,
        attempts: &AttemptRegistry,
        attempt_id: &str,
        request: &DebugRequest,
    ) -> Result<DebugAttempt, AppError> {
        let advance = |event| {
            if attempts
                .get(attempt_id)
                .is_some_and(|attempt| attempt.state.is_terminal())
            {
                return attempts
                    .get(attempt_id)
                    .ok_or_else(|| AppError::Dap("attempt disappeared".into()));
            }
            let next = attempts.transition(attempt_id, event).map_err(app_error)?;
            sink.attempt_event(DebugAttemptEvent {
                kind: DebugAttemptEventKind::Updated,
                attempt: next.clone(),
            });
            Ok::<_, AppError>(next)
        };
        advance(AttemptTransition::Preparing)?;

        let exec = match resolve_exec_workspace(
            ctx.state,
            &request.project_id,
            request.worktree_path.as_deref(),
        )
        .await
        {
            Ok(exec) => exec,
            Err(error) => {
                return Self::fail(attempts, attempt_id, "workspace_failed", error.to_string())
            }
        };

        let language = match &request.target {
            super::types::DebugTarget::Native { language, .. } => *language,
            super::types::DebugTarget::Java { .. } => {
                return Self::fail(
                    attempts,
                    attempt_id,
                    "unsupported_target",
                    "debug_start operation does not handle Java targets yet".into(),
                )
            }
        };
        let provider = self.providers.provider_for(language);
        let spec = match provider.plan_build(&exec, request).await {
            Ok(spec) => spec,
            Err(error) => {
                return Self::fail(attempts, attempt_id, "build_plan_failed", error.to_string())
            }
        };

        advance(AttemptTransition::BuildStarted)?;
        let output = match build_test_binary_in_workspace(&exec, &spec.command, &spec.cwd).await {
            Ok(output) if output.exit_code == 0 => output,
            Ok(output) => {
                return Self::fail_with_output(
                    attempts,
                    attempt_id,
                    "build_failed",
                    "debug build failed".into(),
                    output.stdout,
                    output.stderr,
                )
            }
            Err(error) => {
                return Self::fail(
                    attempts,
                    attempt_id,
                    "build_spawn_failed",
                    error.to_string(),
                )
            }
        };

        let artifact = match provider
            .resolve_artifact(&exec, request, &output, &spec)
            .await
        {
            Ok(ArtifactResolution::Ready(artifact)) => artifact,
            Ok(ArtifactResolution::Missing) => {
                return Self::fail(
                    attempts,
                    attempt_id,
                    "binary_not_found",
                    "no debug artifact found".into(),
                )
            }
            Ok(ArtifactResolution::Ambiguous { candidates }) => {
                return Self::fail(
                    attempts,
                    attempt_id,
                    "binary_ambiguous",
                    format!("multiple debug artifacts: {}", candidates.join(", ")),
                )
            }
            Err(error) => {
                return Self::fail(
                    attempts,
                    attempt_id,
                    "artifact_resolve_failed",
                    error.to_string(),
                )
            }
        };
        advance(AttemptTransition::ArtifactResolved(artifact.clone()))?;
        advance(AttemptTransition::SessionStarting { session_id: None })?;

        let config = launch_config_from(request, &artifact, &exec.root);
        let info = match launch::start_session_config(
            ctx,
            Arc::clone(&sink),
            &request.project_id,
            request.worktree_path.as_deref(),
            config,
        )
        .await
        {
            Ok(info) => info,
            Err(error) => {
                return Self::fail(attempts, attempt_id, "launch_failed", error.to_string())
            }
        };

        let final_attempt = attempts
            .transition(
                attempt_id,
                AttemptTransition::SessionReady {
                    session_id: info.session_id,
                },
            )
            .map_err(app_error)?;
        sink.attempt_event(DebugAttemptEvent {
            kind: DebugAttemptEventKind::Updated,
            attempt: final_attempt.clone(),
        });
        Ok(final_attempt)
    }

    fn fail(
        attempts: &AttemptRegistry,
        attempt_id: &str,
        code: &str,
        message: String,
    ) -> Result<DebugAttempt, AppError> {
        Self::fail_with_output(
            attempts,
            attempt_id,
            code,
            message,
            String::new(),
            String::new(),
        )
    }

    fn fail_with_output(
        attempts: &AttemptRegistry,
        attempt_id: &str,
        code: &str,
        message: String,
        stdout: String,
        stderr: String,
    ) -> Result<DebugAttempt, AppError> {
        let error = AttemptError {
            code: code.into(),
            message,
            stdout_tail: if stdout.is_empty() {
                None
            } else {
                Some(stdout)
            },
            stderr_tail: if stderr.is_empty() {
                None
            } else {
                Some(stderr)
            },
            remediation: None,
        };
        let event = AttemptTransition::Failed(error);
        let final_attempt = attempts.transition(attempt_id, event).map_err(app_error)?;
        Ok(final_attempt)
    }
}

fn launch_config_from(
    request: &DebugRequest,
    artifact: &super::types::DebugArtifact,
    workspace_root: &str,
) -> LaunchConfig {
    let adapter = if artifact.adapter == "go" {
        "go"
    } else {
        "lldb"
    };
    let args = match (&request.target, adapter) {
        (super::types::DebugTarget::Native { selector, .. }, "go") => {
            vec![format!("^{selector}$")]
        }
        _ => Vec::new(),
    };
    LaunchConfig {
        name: request.label.clone(),
        type_: adapter.into(),
        request: "launch".into(),
        program: Some(artifact.program.clone()),
        cwd: Some(workspace_root.into()),
        args,
        mode: (adapter == "go").then(|| "exec".into()),
        ..Default::default()
    }
}

fn app_error(error: super::registry::AttemptRegistryError) -> AppError {
    AppError::Dap(error.to_string())
}
