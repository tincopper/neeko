use super::super::types::{DebugArtifact, DebugRequest};
use crate::dap::project_context::ExecWorkspace;
use crate::dap::types::DebugBuildOutput;
use crate::AppError;

/// One native build plan produced by a language provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildSpec {
    /// Shell command to execute via `dap::build::build_test_binary`.
    pub command: String,
    /// Build working directory (must stay inside the execution unit root).
    pub cwd: String,
    /// Explicit artifact path when the build fixes it (Go `-o`); otherwise `None`.
    pub artifact_hint: Option<String>,
}

/// Result of resolving a build artifact from build output/hint.
#[derive(Debug, Clone, PartialEq)]
pub enum ArtifactResolution {
    Ready(DebugArtifact),
    Ambiguous { candidates: Vec<String> },
    Missing,
}

/// Language-owned build planning and artifact resolution.
#[async_trait::async_trait]
pub trait DebugBuildProvider: Send + Sync {
    /// Derive a hermetic build spec from the request and resolved execution unit.
    async fn plan_build(
        &self,
        exec: &ExecWorkspace,
        request: &DebugRequest,
    ) -> Result<BuildSpec, AppError>;

    /// Resolve the artifact from finished build output.
    async fn resolve_artifact(
        &self,
        exec: &ExecWorkspace,
        request: &DebugRequest,
        build: &DebugBuildOutput,
        spec: &BuildSpec,
    ) -> Result<ArtifactResolution, AppError>;
}
