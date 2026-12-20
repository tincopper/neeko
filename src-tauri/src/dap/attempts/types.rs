use serde::{Deserialize, Serialize};
use serde_json::Value;

/// User intent for one debug pipeline (wire + domain contract).
///
/// It deliberately contains no resolved program path; artifacts are produced
/// by an attempt's build phase, never supplied by the caller.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugRequest {
    pub request_id: String,
    pub project_id: String,
    #[serde(default)]
    pub worktree_path: Option<String>,
    pub target: DebugTarget,
    pub origin_source: String,
    pub submission_key: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DebugTarget {
    Native {
        language: DebugLanguage,
        target_kind: TargetKind,
        source_file: String,
        selector: String,
        #[serde(default)]
        enrichment: Value,
    },
    Java {
        target_kind: TargetKind,
        source_file: String,
        probe_class: String,
        main_class: String,
        #[serde(default)]
        selectors: Vec<String>,
        #[serde(default)]
        launcher_jar: Option<String>,
        #[serde(default)]
        project_name: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DebugLanguage {
    Rust,
    Go,
    Java,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TargetKind {
    Test,
    Main,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugArtifact {
    pub program: String,
    pub fingerprint: String,
    pub produced_at_ms: u64,
    /// Canonical adapter key (`go`, `lldb`, `java`).
    pub adapter: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptError {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub stdout_tail: Option<String>,
    #[serde(default)]
    pub stderr_tail: Option<String>,
    #[serde(default)]
    pub remediation: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AttemptCause {
    Initial,
    Retry,
    Reattach,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AttemptState {
    Requested,
    Preparing,
    Building,
    ArtifactReady,
    Starting,
    Running,
    Stopped,
    Terminated,
    Failed,
    Cancelled,
}

impl AttemptState {
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Terminated | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AttemptTransition {
    Scheduled,
    Preparing,
    BuildStarted,
    ArtifactResolved(DebugArtifact),
    SessionStarting { session_id: Option<String> },
    SessionReady { session_id: String },
    RuntimeStopped,
    RuntimeTerminated,
    BuildFailed(AttemptError),
    StartFailed(AttemptError),
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugAttempt {
    pub attempt_id: String,
    pub request_id: String,
    pub project_id: String,
    pub seq: u32,
    pub cause: AttemptCause,
    pub state: AttemptState,
    #[serde(default)]
    pub artifact: Option<DebugArtifact>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub error: Option<AttemptError>,
}

impl DebugAttempt {
    #[must_use]
    pub fn new(
        attempt_id: impl Into<String>,
        request: &DebugRequest,
        seq: u32,
        cause: AttemptCause,
    ) -> Self {
        Self {
            attempt_id: attempt_id.into(),
            request_id: request.request_id.clone(),
            project_id: request.project_id.clone(),
            seq,
            cause,
            state: AttemptState::Requested,
            artifact: None,
            session_id: None,
            error: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> DebugRequest {
        DebugRequest {
            request_id: "req-1".into(),
            project_id: "project-1".into(),
            worktree_path: None,
            target: DebugTarget::Native {
                language: DebugLanguage::Go,
                target_kind: TargetKind::Test,
                source_file: "pkg/example_test.go".into(),
                selector: "TestExample/case01".into(),
                enrichment: Value::Null,
            },
            origin_source: "pkg/example_test.go".into(),
            submission_key: "project-1|go|example".into(),
            label: "Debug test".into(),
        }
    }

    #[test]
    fn request_and_attempt_roundtrip_as_camel_case_json() {
        let request = request();
        let encoded = serde_json::to_value(&request).expect("serialize request");
        assert_eq!(encoded["requestId"], "req-1");
        assert_eq!(encoded["target"]["kind"], "native");
        assert!(encoded.get("program").is_none());

        let decoded: DebugRequest = serde_json::from_value(encoded).expect("deserialize request");
        assert_eq!(decoded, request);

        let attempt = DebugAttempt::new("attempt-1", &request, 1, AttemptCause::Initial);
        let encoded = serde_json::to_value(&attempt).expect("serialize attempt");
        assert_eq!(encoded["attemptId"], "attempt-1");
        assert_eq!(encoded["state"], "requested");
        assert_eq!(encoded["seq"], 1);
    }

    #[test]
    fn terminal_states_are_absorbing_by_definition() {
        assert!(AttemptState::Terminated.is_terminal());
        assert!(AttemptState::Failed.is_terminal());
        assert!(AttemptState::Cancelled.is_terminal());
        assert!(!AttemptState::Running.is_terminal());
    }
}
