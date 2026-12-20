use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::dap::types::LaunchConfig;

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
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum DebugTarget {
    Native {
        language: DebugLanguage,
        target_kind: TargetKind,
        source_file: String,
        selector: String,
        #[serde(default)]
        variant: Option<String>,
        #[serde(default)]
        enrichment: Value,
    },
    Java {
        probe_class: String,
        cwd: String,
        test_name: String,
        main_class: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        launcher_jar: Option<String>,
        #[serde(default)]
        project_name: Option<String>,
    },
    Config {
        config: LaunchConfig,
        #[serde(default)]
        current_file: Option<String>,
    },
}

/// Internal driver input for native build operations. Kept narrower than the
/// serialized wire request so native providers cannot accidentally inspect Java/config data.
#[derive(Debug, Clone, PartialEq)]
pub struct NativeDebugRequest {
    pub request_id: String,
    pub project_id: String,
    pub worktree_path: Option<String>,
    pub language: DebugLanguage,
    pub target_kind: TargetKind,
    pub source_file: String,
    pub selector: String,
    pub variant: Option<String>,
    pub enrichment: Value,
    pub origin_source: String,
    pub submission_key: String,
    pub label: String,
}

/// Internal driver input for JDTLS Java operations.
#[derive(Debug, Clone, PartialEq)]
pub struct JavaDebugRequest {
    pub request_id: String,
    pub project_id: String,
    pub worktree_path: Option<String>,
    pub target: JavaTargetRequest,
    pub origin_source: String,
    pub submission_key: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct JavaTargetRequest {
    pub probe_class: String,
    pub cwd: String,
    pub test_name: String,
    pub main_class: String,
    pub args: Vec<String>,
    pub launcher_jar: Option<String>,
    pub project_name: Option<String>,
}

/// Internal driver input for launch-config operations.
#[derive(Debug, Clone, PartialEq)]
pub struct ConfigDebugRequest {
    pub request_id: String,
    pub project_id: String,
    pub worktree_path: Option<String>,
    pub config: LaunchConfig,
    pub current_file: Option<String>,
    pub origin_source: String,
    pub submission_key: String,
    pub label: String,
}

impl DebugRequest {
    pub fn native(&self) -> Result<NativeDebugRequest, String> {
        let DebugTarget::Native {
            language,
            target_kind,
            source_file,
            selector,
            variant,
            enrichment,
        } = &self.target
        else {
            return Err("native operation requires a native target".into());
        };
        Ok(NativeDebugRequest {
            request_id: self.request_id.clone(),
            project_id: self.project_id.clone(),
            worktree_path: self.worktree_path.clone(),
            language: *language,
            target_kind: *target_kind,
            source_file: source_file.clone(),
            selector: selector.clone(),
            variant: variant.clone(),
            enrichment: enrichment.clone(),
            origin_source: self.origin_source.clone(),
            submission_key: self.submission_key.clone(),
            label: self.label.clone(),
        })
    }

    pub fn java(&self) -> Result<JavaDebugRequest, String> {
        let DebugTarget::Java {
            probe_class,
            cwd,
            test_name,
            main_class,
            args,
            launcher_jar,
            project_name,
        } = &self.target
        else {
            return Err("Java operation requires a Java target".into());
        };
        Ok(JavaDebugRequest {
            request_id: self.request_id.clone(),
            project_id: self.project_id.clone(),
            worktree_path: self.worktree_path.clone(),
            target: JavaTargetRequest {
                probe_class: probe_class.clone(),
                cwd: cwd.clone(),
                test_name: test_name.clone(),
                main_class: main_class.clone(),
                args: args.clone(),
                launcher_jar: launcher_jar.clone(),
                project_name: project_name.clone(),
            },
            origin_source: self.origin_source.clone(),
            submission_key: self.submission_key.clone(),
            label: self.label.clone(),
        })
    }

    pub fn config(&self) -> Result<ConfigDebugRequest, String> {
        let DebugTarget::Config {
            config,
            current_file,
        } = &self.target
        else {
            return Err("config operation requires a config target".into());
        };
        Ok(ConfigDebugRequest {
            request_id: self.request_id.clone(),
            project_id: self.project_id.clone(),
            worktree_path: self.worktree_path.clone(),
            config: config.clone(),
            current_file: current_file.clone(),
            origin_source: self.origin_source.clone(),
            submission_key: self.submission_key.clone(),
            label: self.label.clone(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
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
    Failed(AttemptError),
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugAttempt {
    pub attempt_id: String,
    pub request_id: String,
    pub project_id: String,
    pub seq: u32,
    /// Monotonic registry revision used to reject stale event snapshots.
    pub revision: u64,
    #[serde(default)]
    pub operation_kind: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub origin_source: Option<String>,
    #[serde(default)]
    pub submission_key: Option<String>,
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
        revision: u64,
        cause: AttemptCause,
    ) -> Self {
        Self {
            attempt_id: attempt_id.into(),
            request_id: request.request_id.clone(),
            project_id: request.project_id.clone(),
            seq,
            revision,
            operation_kind: Some(
                match &request.target {
                    DebugTarget::Native { target_kind, .. } => match target_kind {
                        TargetKind::Test => "native-test",
                        TargetKind::Main => "native-main",
                    },
                    DebugTarget::Java { .. } => "jdtls",
                    DebugTarget::Config { .. } => "config",
                }
                .into(),
            ),
            label: Some(request.label.clone()),
            origin_source: Some(request.origin_source.clone()),
            submission_key: Some(request.submission_key.clone()),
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
                variant: None,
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
        assert_eq!(encoded["target"]["targetKind"], "test");
        assert_eq!(encoded["target"]["sourceFile"], "pkg/example_test.go");
        assert!(encoded.get("program").is_none());

        let decoded: DebugRequest = serde_json::from_value(encoded).expect("deserialize request");
        assert_eq!(decoded, request);

        let attempt = DebugAttempt::new("attempt-1", &request, 1, 1, AttemptCause::Initial);
        let encoded = serde_json::to_value(&attempt).expect("serialize attempt");
        assert_eq!(encoded["attemptId"], "attempt-1");
        assert_eq!(encoded["state"], "requested");
        assert_eq!(encoded["seq"], 1);
        assert_eq!(encoded["revision"], 1);
    }

    #[test]
    fn terminal_states_are_absorbing_by_definition() {
        assert!(AttemptState::Terminated.is_terminal());
        assert!(AttemptState::Failed.is_terminal());
        assert!(AttemptState::Cancelled.is_terminal());
        assert!(!AttemptState::Running.is_terminal());
    }

    #[test]
    fn config_target_roundtrips_with_camel_case_fields() {
        let target = DebugTarget::Config {
            config: LaunchConfig {
                name: "Go".into(),
                type_: "go".into(),
                request: "launch".into(),
                program: Some("${workspaceFolder}/cmd/app".into()),
                ..LaunchConfig::default()
            },
            current_file: Some("cmd/app/main.go".into()),
        };
        let encoded = serde_json::to_value(&target).expect("serialize config target");
        assert_eq!(encoded["kind"], "config");
        assert_eq!(encoded["config"]["type"], "go");
        assert_eq!(encoded["currentFile"], "cmd/app/main.go");
        let decoded: DebugTarget = serde_json::from_value(encoded).expect("deserialize");
        assert_eq!(decoded, target);
    }

    #[test]
    fn java_target_roundtrips_with_camel_case_fields() {
        let target = DebugTarget::Java {
            probe_class: "com.example.A".into(),
            cwd: "/proj".into(),
            test_name: "Debug test: com.example.A".into(),
            main_class: "com.example.A".into(),
            args: vec!["--select-class=com.example.A".into()],
            launcher_jar: Some("/home/u/launcher.jar".into()),
            project_name: Some("module".into()),
        };
        let encoded = serde_json::to_value(&target).expect("serialize target");
        assert_eq!(encoded["kind"], "java");
        assert_eq!(encoded["probeClass"], "com.example.A");
        assert_eq!(encoded["testName"], "Debug test: com.example.A");
        assert_eq!(encoded["launcherJar"], "/home/u/launcher.jar");

        let decoded: DebugTarget = serde_json::from_value(encoded).expect("deserialize target");
        assert_eq!(decoded, target);
    }
}
