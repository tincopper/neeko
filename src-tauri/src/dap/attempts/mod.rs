//! Debug attempt domain primitives.
//!
//! This module models the launch pipeline independently from [`super::session`]: an
//! attempt records one request's build/start lifecycle, while the DAP session registry
//! remains the sole owner of live adapter resources.

mod api;
pub(crate) mod orchestrator;
pub(crate) mod providers;
mod registry;
mod state_machine;
mod types;

pub(crate) use api::{AcceptedAttempt, DebugAttemptEvent, DebugAttemptEventKind};
pub(crate) use registry::AttemptRegistry;
pub(crate) use types::{AttemptCause, AttemptTransition, DebugAttempt, DebugRequest};
