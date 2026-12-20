//! Native debug build providers (Rust / Go).
//!
//! Build planning and artifact resolution are pure functions where possible;
//! command execution stays in `dap::build` (unified exec / shell / 2MB cap).

mod go;
mod provider;
mod registry;
mod rust;

pub(crate) use go::GoBuildProvider;
pub(crate) use provider::ArtifactResolution;
pub(crate) use registry::BuildProviderRegistry;
pub(crate) use rust::RustBuildProvider;
