//! Debug attempt domain primitives.
//!
//! This module models the launch pipeline independently from [`super::session`]: an
//! attempt records one request's build/start lifecycle, while the DAP session registry
//! remains the sole owner of live adapter resources.

mod api;
pub(crate) mod config_driver;
pub(crate) mod driver_support;
pub(crate) mod java_driver;
pub(crate) mod native_driver;
pub(crate) mod orchestrator;
pub(crate) mod providers;
mod registry;
mod state_machine;
mod types;

pub(crate) use api::{
    AcceptedAttempt, DebugAttemptEvent, DebugAttemptEventKind, JavaDebugStartResponse,
};
pub(crate) use registry::AttemptRegistry;
pub(crate) use types::{
    AttemptCause, AttemptTransition, DebugAttempt, DebugLanguage, DebugRequest,
};
#[cfg(test)]
pub(crate) use types::{AttemptState, DebugTarget, TargetKind};
