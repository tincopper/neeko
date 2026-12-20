use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use thiserror::Error;

use super::state_machine::{transition, AttemptTransitionError};
use super::types::{AttemptCause, AttemptTransition, DebugAttempt, DebugRequest};

#[derive(Debug, Error, PartialEq)]
pub enum AttemptRegistryError {
    #[error("attempt `{0}` already exists")]
    DuplicateAttempt(String),
    #[error("request `{0}` has no attempt")]
    MissingRequest(String),
    #[error("request `{0}` already exists with different content")]
    ConflictingRequest(String),
    #[error("attempt `{0}` not found")]
    MissingAttempt(String),
    #[error(transparent)]
    Transition(#[from] AttemptTransitionError),
}

#[derive(Debug, Default)]
struct RegistryState {
    attempts_by_id: HashMap<String, DebugAttempt>,
    requests_by_id: HashMap<String, DebugRequest>,
    attempt_ids_by_project: HashMap<String, Vec<String>>,
    next_seq_by_request: HashMap<String, u32>,
    next_revision: u64,
}

/// In-memory ownership of Debug pipeline attempts.
///
/// The registry stores all attempts for observability. It does not own DAP
/// resources; `session_id` is only a link to `SessionRegistry`.
pub struct AttemptRegistry {
    state: Mutex<RegistryState>,
}

impl Default for AttemptRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl AttemptRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self {
            state: Mutex::new(RegistryState::default()),
        }
    }

    /// Register the first attempt for a request or a retry with a new sequence.
    pub fn insert(
        &self,
        request: &DebugRequest,
        attempt_id: impl Into<String>,
        cause: AttemptCause,
    ) -> Result<DebugAttempt, AttemptRegistryError> {
        let mut state = self.lock();
        let attempt_id = attempt_id.into();
        if state.attempts_by_id.contains_key(&attempt_id) {
            return Err(AttemptRegistryError::DuplicateAttempt(attempt_id));
        }
        if let Some(previous) = state.requests_by_id.get(&request.request_id) {
            if previous != request {
                return Err(AttemptRegistryError::ConflictingRequest(
                    request.request_id.clone(),
                ));
            }
        }
        let seq = {
            let next_seq = state
                .next_seq_by_request
                .entry(request.request_id.clone())
                .or_insert(0);
            *next_seq += 1;
            *next_seq
        };
        state.next_revision += 1;
        let attempt =
            DebugAttempt::new(attempt_id.clone(), request, seq, state.next_revision, cause);
        state
            .requests_by_id
            .entry(request.request_id.clone())
            .or_insert_with(|| request.clone());
        state
            .attempts_by_id
            .insert(attempt_id.clone(), attempt.clone());
        state
            .attempt_ids_by_project
            .entry(request.project_id.clone())
            .or_default()
            .push(attempt_id);
        Ok(attempt)
    }

    /// Apply a state transition and replace the stored snapshot atomically.
    pub fn transition(
        &self,
        attempt_id: &str,
        event: AttemptTransition,
    ) -> Result<DebugAttempt, AttemptRegistryError> {
        let mut state = self.lock();
        let current = state
            .attempts_by_id
            .get(attempt_id)
            .ok_or_else(|| AttemptRegistryError::MissingAttempt(attempt_id.to_string()))?;
        let mut next = transition(current, event)?;
        state.next_revision += 1;
        next.revision = state.next_revision;
        state
            .attempts_by_id
            .insert(attempt_id.to_string(), next.clone());
        Ok(next)
    }

    /// Create a new retry from the immutable request snapshot stored by the registry.
    ///
    /// Any non-terminal attempt for the same request is transitioned to Cancelled
    /// atomically and returned so callers can broadcast the superseded snapshots.
    pub fn retry(
        &self,
        request_id: &str,
        attempt_id: impl Into<String>,
    ) -> Result<(DebugAttempt, Vec<DebugAttempt>), AttemptRegistryError> {
        let mut state = self.lock();
        let request = state
            .requests_by_id
            .get(request_id)
            .cloned()
            .ok_or_else(|| AttemptRegistryError::MissingRequest(request_id.to_string()))?;
        let ids = state
            .attempt_ids_by_project
            .get(&request.project_id)
            .cloned()
            .unwrap_or_default();
        let mut superseded = Vec::new();
        for id in ids {
            let Some(current) = state.attempts_by_id.get(&id).cloned() else {
                continue;
            };
            if current.request_id == request.request_id && !current.state.is_terminal() {
                let mut next = transition(&current, AttemptTransition::Cancelled)?;
                state.next_revision += 1;
                next.revision = state.next_revision;
                state.attempts_by_id.insert(id, next.clone());
                superseded.push(next);
            }
        }

        let attempt_id = attempt_id.into();
        if state.attempts_by_id.contains_key(&attempt_id) {
            return Err(AttemptRegistryError::DuplicateAttempt(attempt_id));
        }
        state.next_revision += 1;
        let seq = {
            let next_seq = state
                .next_seq_by_request
                .entry(request.request_id.clone())
                .or_insert(0);
            *next_seq += 1;
            *next_seq
        };
        state.next_revision += 1;
        let attempt = DebugAttempt::new(
            attempt_id.clone(),
            &request,
            seq,
            state.next_revision,
            AttemptCause::Retry,
        );
        state
            .attempts_by_id
            .insert(attempt_id.clone(), attempt.clone());
        state
            .attempt_ids_by_project
            .entry(request.project_id)
            .or_default()
            .push(attempt_id);
        Ok((attempt, superseded))
    }

    #[must_use]
    pub fn request(&self, request_id: &str) -> Option<DebugRequest> {
        self.lock().requests_by_id.get(request_id).cloned()
    }

    #[must_use]
    pub fn get(&self, attempt_id: &str) -> Option<DebugAttempt> {
        self.lock().attempts_by_id.get(attempt_id).cloned()
    }

    #[must_use]
    pub fn list_project(&self, project_id: &str) -> Vec<DebugAttempt> {
        let state = self.lock();
        state
            .attempt_ids_by_project
            .get(project_id)
            .into_iter()
            .flat_map(|ids| ids.iter())
            .filter_map(|id| state.attempts_by_id.get(id).cloned())
            .collect()
    }

    fn lock(&self) -> MutexGuard<'_, RegistryState> {
        self.state.lock().unwrap_or_else(|poisoned| {
            log::warn!("[DAP] attempt registry lock poisoned, continuing");
            poisoned.into_inner()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dap::attempts::types::AttemptState;
    use crate::dap::attempts::types::{DebugLanguage, DebugTarget, TargetKind};
    use serde_json::Value;

    fn request(project_id: &str, request_id: &str) -> DebugRequest {
        DebugRequest {
            request_id: request_id.into(),
            project_id: project_id.into(),
            worktree_path: None,
            target: DebugTarget::Native {
                language: DebugLanguage::Go,
                target_kind: TargetKind::Test,
                source_file: "pkg/example_test.go".into(),
                selector: "TestExample".into(),
                variant: None,
                enrichment: Value::Null,
            },
            origin_source: "pkg/example_test.go".into(),
            submission_key: format!("{project_id}|example"),
            label: "Debug test".into(),
        }
    }

    #[test]
    fn sequences_attempts_per_request_and_keeps_project_history() {
        let registry = AttemptRegistry::new();
        let request = request("p1", "r1");
        let first = registry
            .insert(&request, "a1", AttemptCause::Initial)
            .expect("first");
        let (second, superseded) = registry.retry("r1", "a2").expect("retry");

        assert_eq!(first.seq, 1);
        assert_eq!(second.seq, 2);
        assert!(second.revision > first.revision);
        assert!(superseded[0].revision > first.revision);
        assert_eq!(superseded.len(), 1);
        assert_eq!(superseded[0].attempt_id, "a1");
        assert_eq!(superseded[0].state, AttemptState::Cancelled);
        let history = registry.list_project("p1");
        assert_eq!(history.len(), 2);
        assert_eq!(history.iter().filter(|a| a.request_id == "r1").count(), 2);
        assert_eq!(
            history
                .iter()
                .find(|attempt| attempt.attempt_id == "a1")
                .expect("old attempt")
                .state,
            AttemptState::Cancelled
        );
    }

    #[test]
    fn conflicting_request_id_is_rejected_fail_closed() {
        let registry = AttemptRegistry::new();
        let first = request("p1", "same");
        registry
            .insert(&first, "a1", AttemptCause::Initial)
            .expect("first");
        let mut conflicting = first.clone();
        conflicting.label = "different".into();
        let error = registry
            .insert(&conflicting, "a2", AttemptCause::Initial)
            .expect_err("conflicting request id must be rejected");
        assert_eq!(
            error,
            AttemptRegistryError::ConflictingRequest("same".into())
        );
        assert_eq!(registry.list_project("p1").len(), 1);
    }

    #[test]
    fn project_history_is_isolated() {
        let registry = AttemptRegistry::new();
        registry
            .insert(&request("p1", "r1"), "a1", AttemptCause::Initial)
            .expect("p1");
        registry
            .insert(&request("p2", "r2"), "a2", AttemptCause::Initial)
            .expect("p2");

        assert_eq!(registry.list_project("p1").len(), 1);
        assert_eq!(registry.list_project("p2").len(), 1);
        assert!(registry.list_project("p3").is_empty());
    }

    #[test]
    fn retry_rejects_unknown_request_without_creating_history() {
        let registry = AttemptRegistry::new();
        let error = registry
            .retry("missing", "a1")
            .expect_err("missing request");

        assert_eq!(
            error,
            AttemptRegistryError::MissingRequest("missing".into())
        );
        assert!(registry.list_project("p1").is_empty());
    }

    #[test]
    fn transition_is_atomic_and_missing_attempt_is_reported() {
        let registry = AttemptRegistry::new();
        let error = registry
            .transition("missing", AttemptTransition::Preparing)
            .expect_err("missing attempt");
        assert_eq!(
            error,
            AttemptRegistryError::MissingAttempt("missing".into())
        );

        let request = request("p1", "r1");
        registry
            .insert(&request, "a1", AttemptCause::Initial)
            .expect("insert");
        let next = registry
            .transition("a1", AttemptTransition::Preparing)
            .expect("transition");
        assert_eq!(next.state, AttemptState::Preparing);
        assert_eq!(
            registry
                .list_project("p1")
                .into_iter()
                .find(|attempt| attempt.attempt_id == "a1")
                .expect("stored")
                .state,
            AttemptState::Preparing
        );
    }
}
