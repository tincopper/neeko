use thiserror::Error;

use super::types::{AttemptState, AttemptTransition, DebugAttempt};

#[derive(Debug, Error, PartialEq)]
pub enum AttemptTransitionError {
    #[error("attempt {attempt_id} is already terminal in state {state:?}")]
    Terminal {
        attempt_id: String,
        state: AttemptState,
    },
    #[error("invalid attempt transition from {state:?} using {transition:?}")]
    Invalid {
        state: AttemptState,
        transition: Box<AttemptTransition>,
    },
}

/// 应用一次不含 IO 的 attempt 生命周期转换。
///
/// P1 中所有状态更新必须经过此函数；终态具有粘滞性。
pub fn transition(
    current: &DebugAttempt,
    event: AttemptTransition,
) -> Result<DebugAttempt, AttemptTransitionError> {
    if current.state.is_terminal() {
        return Err(AttemptTransitionError::Terminal {
            attempt_id: current.attempt_id.clone(),
            state: current.state,
        });
    }

    let mut next = current.clone();
    match (current.state, &event) {
        (AttemptState::Requested, AttemptTransition::Scheduled) => {}
        (AttemptState::Requested, AttemptTransition::Preparing) => {
            next.state = AttemptState::Preparing;
        }
        (AttemptState::Preparing, AttemptTransition::BuildStarted) => {
            next.state = AttemptState::Building;
        }
        (AttemptState::Preparing, AttemptTransition::SessionStarting { session_id }) => {
            next.state = AttemptState::Starting;
            next.session_id = session_id.clone();
        }
        (AttemptState::Building, AttemptTransition::ArtifactResolved(artifact)) => {
            next.state = AttemptState::ArtifactReady;
            next.artifact = Some(artifact.clone());
        }
        (AttemptState::Building, AttemptTransition::BuildFailed(error)) => {
            next.state = AttemptState::Failed;
            next.error = Some(error.clone());
        }
        (AttemptState::ArtifactReady, AttemptTransition::SessionStarting { session_id }) => {
            next.state = AttemptState::Starting;
            next.session_id = session_id.clone();
        }
        (AttemptState::Starting, AttemptTransition::SessionReady { session_id }) => {
            next.state = AttemptState::Running;
            next.session_id = Some(session_id.clone());
        }
        (AttemptState::Starting, AttemptTransition::RuntimeStopped) => {
            next.state = AttemptState::Stopped;
        }
        (AttemptState::Starting, AttemptTransition::RuntimeTerminated) => {
            next.state = AttemptState::Terminated;
        }
        (AttemptState::Starting, AttemptTransition::StartFailed(error)) => {
            next.state = AttemptState::Failed;
            next.error = Some(error.clone());
        }
        (AttemptState::Running, AttemptTransition::RuntimeStopped) => {
            next.state = AttemptState::Stopped;
        }
        (AttemptState::Running, AttemptTransition::RuntimeTerminated) => {
            next.state = AttemptState::Terminated;
        }
        (AttemptState::Stopped, AttemptTransition::SessionReady { session_id }) => {
            // A stopped event can arrive before the launch response. Bind the
            // session identity without resurrecting the attempt to Running.
            next.session_id = Some(session_id.clone());
        }
        (AttemptState::Stopped, AttemptTransition::RuntimeTerminated) => {
            next.state = AttemptState::Terminated;
        }
        (_, AttemptTransition::Cancelled) => {
            next.state = AttemptState::Cancelled;
        }
        _ => {
            return Err(AttemptTransitionError::Invalid {
                state: current.state,
                transition: Box::new(event),
            });
        }
    }

    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dap::attempts::types::{
        AttemptCause, AttemptError, DebugArtifact, DebugLanguage, DebugRequest, DebugTarget,
        TargetKind,
    };
    use crate::dap::types::AdapterKind;
    use serde_json::Value;

    fn request() -> DebugRequest {
        DebugRequest {
            request_id: "req-1".into(),
            project_id: "project-1".into(),
            worktree_path: None,
            target: DebugTarget::Native {
                language: DebugLanguage::Rust,
                target_kind: TargetKind::Test,
                source_file: "src/lib.rs".into(),
                selector: "case".into(),
                enrichment: Value::Null,
            },
            origin_source: "src/lib.rs".into(),
            submission_key: "submission-1".into(),
            label: "Debug test".into(),
        }
    }

    fn attempt() -> DebugAttempt {
        DebugAttempt::new("attempt-1", &request(), 1, AttemptCause::Initial)
    }

    #[test]
    fn native_pipeline_reaches_running_with_an_artifact_and_session() {
        let current = attempt();
        let current = transition(&current, AttemptTransition::Preparing).expect("preparing");
        let current = transition(&current, AttemptTransition::BuildStarted).expect("building");
        let current = transition(
            &current,
            AttemptTransition::ArtifactResolved(DebugArtifact {
                program: "/tmp/bin".into(),
                fingerprint: "fingerprint-1".into(),
                produced_at_ms: 1,
                adapter: AdapterKind::Go.as_str().to_string(),
            }),
        )
        .expect("artifact");
        let current = transition(
            &current,
            AttemptTransition::SessionStarting { session_id: None },
        )
        .expect("starting");
        let current = transition(
            &current,
            AttemptTransition::SessionReady {
                session_id: "dap-1".into(),
            },
        )
        .expect("running");

        assert_eq!(current.state, AttemptState::Running);
        assert_eq!(current.session_id.as_deref(), Some("dap-1"));
        assert_eq!(
            current.artifact.as_ref().map(|a| a.program.as_str()),
            Some("/tmp/bin")
        );
    }

    #[test]
    fn stopped_during_starting_is_preserved() {
        let current = attempt();
        let current = transition(&current, AttemptTransition::Preparing).expect("preparing");
        let current = transition(
            &current,
            AttemptTransition::SessionStarting { session_id: None },
        )
        .expect("starting");
        let current = transition(&current, AttemptTransition::RuntimeStopped).expect("stopped");

        assert_eq!(current.state, AttemptState::Stopped);
        assert!(transition(
            &current,
            AttemptTransition::SessionReady {
                session_id: "dap-1".into(),
            }
        )
        .is_ok());
    }

    #[test]
    fn terminal_attempt_rejects_late_live_events() {
        let current = attempt();
        let current = transition(&current, AttemptTransition::Cancelled).expect("cancelled");
        let error =
            transition(&current, AttemptTransition::Preparing).expect_err("sticky terminal");

        assert!(matches!(error, AttemptTransitionError::Terminal { .. }));
    }

    #[test]
    fn invalid_transition_does_not_patch_state() {
        let current = attempt();
        let error = transition(
            &current,
            AttemptTransition::SessionReady {
                session_id: "dap-1".into(),
            },
        )
        .expect_err("cannot start a session before preparation");

        assert!(matches!(error, AttemptTransitionError::Invalid { .. }));
        assert_eq!(current.state, AttemptState::Requested);
    }

    #[test]
    fn build_failure_is_terminal_and_retains_error() {
        let current = attempt();
        let current = transition(&current, AttemptTransition::Preparing).expect("preparing");
        let current = transition(&current, AttemptTransition::BuildStarted).expect("building");
        let current = transition(
            &current,
            AttemptTransition::BuildFailed(AttemptError {
                code: "buildFailed".into(),
                message: "cargo failed".into(),
                stdout_tail: None,
                stderr_tail: Some("error".into()),
                remediation: None,
            }),
        )
        .expect("failed");

        assert_eq!(current.state, AttemptState::Failed);
        assert_eq!(
            current.error.as_ref().map(|e| e.code.as_str()),
            Some("buildFailed")
        );
    }
}
