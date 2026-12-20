#![allow(missing_docs)]

use serde::{Deserialize, Serialize};

use super::types::DebugAttempt;

/// Event emitted when the operation facade changes an attempt snapshot.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DebugAttemptEventKind {
    Started,
    Retried,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugAttemptEvent {
    pub kind: DebugAttemptEventKind,
    pub attempt: DebugAttempt,
}
