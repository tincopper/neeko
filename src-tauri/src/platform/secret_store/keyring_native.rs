//! 三平台共用的 OS keychain 适配器。
//!
//! 本文件**没有** `#[cfg]`：平台差异全部由 `Cargo.toml` 的 target 依赖特性决定
//! （macOS `apple-native` / Windows `windows-native` / Linux `sync-secret-service`）。
//! 三个平台走同一份代码是**契约**：keyring crate 的 `Entry` 语义在三端一致，任何
//! 「某平台需要特殊处理」的诉求都该先问「是不是该换后端特性」，而不是在这里分叉。

use crate::platform::secret_store::{SecretError, SecretStore, SERVICE};

/// OS keychain adapter.
pub struct KeyringSecretStore;

impl KeyringSecretStore {
    fn entry(account: &str) -> Result<keyring::Entry, SecretError> {
        keyring::Entry::new(SERVICE, account).map_err(|e| SecretError::Unavailable(e.to_string()))
    }
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, SecretError> {
        match Self::entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            // keyring 把「没有这条」也报成 error；按 `NoEntry` 区分，其余才是真失败。
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(SecretError::Failed(e.to_string())),
        }
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError> {
        Self::entry(account)?
            .set_password(secret)
            .map_err(|e| SecretError::Failed(e.to_string()))
    }

    fn delete(&self, account: &str) -> Result<(), SecretError> {
        match Self::entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(SecretError::Failed(e.to_string())),
        }
    }
}
