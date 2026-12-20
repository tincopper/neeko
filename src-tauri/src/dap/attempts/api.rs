#![allow(missing_docs)]

use serde::{Deserialize, Serialize};

use crate::dap::adapter::DebugStartOutcome;

use super::types::DebugAttempt;

/// Event emitted when the operation facade changes an attempt snapshot.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DebugAttemptEventKind {
    Started,
    Retried,
    Cancelled,
    Updated,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugAttemptEvent {
    pub kind: DebugAttemptEventKind,
    pub attempt: DebugAttempt,
}

/// Immediate acknowledgement returned before the background operation starts.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptedAttempt {
    pub attempt_id: String,
    pub request_id: String,
    pub project_id: String,
    pub seq: u32,
}

/// Java JDTLS start response: the existing three-state outcome plus the
/// attempt snapshot that makes the operation observable.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaDebugStartResponse {
    pub outcome: DebugStartOutcome,
    pub attempt: DebugAttempt,
}
