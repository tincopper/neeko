//! 测试用的内存实现。
//!
//! 它在**生产码**里也编进来（`pub use`，不受 `#[cfg(test)]` 门控）：`common::testing`
//! 要用它给隔离 state 注入凭据端口，而那个模块本身是 `#[cfg(test)]` 的 —— 让本文件
//! 跟着门控会让「测试夹具」与「测试替身」两个 cfg 域耦合。代价只是一个几百字节的
//! 结构体，收益是装配路径在测试里与生产**完全同一条**。

use std::collections::HashMap;
use std::sync::Mutex;

use crate::platform::secret_store::{SecretError, SecretStore};

/// Test double: an in-process map.
#[derive(Default)]
pub struct InMemorySecretStore {
    secrets: Mutex<HashMap<String, String>>,
}

impl InMemorySecretStore {
    /// Empty store.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for InMemorySecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
        let guard = self
            .secrets
            .lock()
            .map_err(|e| SecretError::Failed(e.to_string()))?;
        Ok(guard.get(account).cloned())
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError> {
        let mut guard = self
            .secrets
            .lock()
            .map_err(|e| SecretError::Failed(e.to_string()))?;
        guard.insert(account.to_string(), secret.to_string());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        let mut guard = self
            .secrets
            .lock()
            .map_err(|e| SecretError::Failed(e.to_string()))?;
        guard.remove(account);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn in_memory_round_trips_and_deletes_idempotently() {
        let store = InMemorySecretStore::new();
        assert_eq!(store.get("linear").unwrap(), None);
        store.set("linear", "s3cret").unwrap();
        assert_eq!(store.get("linear").unwrap().as_deref(), Some("s3cret"));
        store.delete("linear").unwrap();
        assert_eq!(store.get("linear").unwrap(), None);
        // 删不存在的条目也是成功：disconnect 必须幂等。
        store.delete("linear").unwrap();
    }

    #[test]
    fn accounts_are_isolated() {
        let store = InMemorySecretStore::new();
        store.set("a", "1").unwrap();
        store.set("b", "2").unwrap();
        assert_eq!(store.get("a").unwrap().as_deref(), Some("1"));
        assert_eq!(store.get("b").unwrap().as_deref(), Some("2"));
    }
}
