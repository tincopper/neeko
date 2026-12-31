//! OpenCode serve adapter implementation split by responsibility.
//!
//! | File | Responsibility |
//! | --- | --- |
//! | `core.rs` | `ServeAdapter` and its `AgentAdapter` implementation |
//! | `helpers.rs` | Session lifecycle, probing, and command discovery helpers |
//!
//! The split keeps the module root as declarations and re-exports only.

mod core;
mod helpers;

pub use core::ServeAdapter;
pub(crate) use helpers::delete_session_by_id;
#[cfg(test)]
pub(super) use helpers::{
    commands_from_response, commands_url, delete_session_url, evaluate_delete_response,
    missing_session_message, models_from_api_response, note_ephemeral_serve_session,
    run_delete_with_timeout, session_exists_from_status,
};
