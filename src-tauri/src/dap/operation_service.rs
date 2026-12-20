//! Shared runtime ownership for one admitted debug operation.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tokio::sync::Notify;

/// Runtime cancellation and completion state for an admitted operation.
pub struct OperationRuntime {
    cancelled: Arc<Notify>,
    is_cancelled: AtomicBool,
}

impl OperationRuntime {
    #[must_use]
    pub fn new() -> Self {
        Self {
            cancelled: Arc::new(Notify::new()),
            is_cancelled: AtomicBool::new(false),
        }
    }

    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.is_cancelled.load(Ordering::Acquire)
    }

    pub fn cancel(&self) {
        self.is_cancelled.store(true, Ordering::Release);
        self.cancelled.notify_waiters();
        self.cancelled.notify_one();
    }

    #[must_use]
    pub fn cancellation_handle(&self) -> Arc<Notify> {
        Arc::clone(&self.cancelled)
    }
}

impl Default for OperationRuntime {
    fn default() -> Self {
        Self::new()
    }
}

/// Registry of active operation runtime handles. Attempt snapshots remain in
/// `AttemptRegistry`; this type owns only task-side cancellation signals.
#[derive(Default)]
pub struct OperationRuntimeRegistry {
    runtimes: parking_lot::Mutex<HashMap<String, Arc<OperationRuntime>>>,
}

impl OperationRuntimeRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, attempt_id: impl Into<String>) -> Arc<OperationRuntime> {
        let runtime = Arc::new(OperationRuntime::new());
        self.runtimes
            .lock()
            .insert(attempt_id.into(), Arc::clone(&runtime));
        runtime
    }

    pub fn cancel(&self, attempt_id: &str) -> bool {
        let runtime = self.runtimes.lock().get(attempt_id).cloned();
        if let Some(runtime) = runtime {
            runtime.cancel();
            true
        } else {
            false
        }
    }

    pub fn remove(&self, attempt_id: &str) {
        self.runtimes.lock().remove(attempt_id);
    }

    #[cfg(test)]
    #[must_use]
    pub fn contains(&self, attempt_id: &str) -> bool {
        self.runtimes.lock().contains_key(attempt_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_signal_is_shared_and_idempotent() {
        let runtime = OperationRuntime::new();
        let signal = runtime.cancellation_handle();
        runtime.cancel();
        let notified =
            tokio::time::timeout(std::time::Duration::from_secs(1), signal.notified()).await;
        assert!(notified.is_ok());
        runtime.cancel();
    }

    #[test]
    fn registry_tracks_and_removes_runtime_handles() {
        let registry = OperationRuntimeRegistry::new();
        let runtime = registry.register("a1");
        assert!(registry.contains("a1"));
        assert!(registry.cancel("a1"));
        assert!(Arc::strong_count(&runtime) >= 1);
        registry.remove("a1");
        assert!(!registry.contains("a1"));
        assert!(!registry.cancel("a1"));
    }
}
