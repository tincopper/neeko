//! 无 OS keychain 后端的目标上的同签名 stub。
//!
//! 只有 macOS / Linux / Windows 之外的目标会编到这里。它存在的唯一目的是让
//! 「这台机器没有凭据后端」变成一条**可见的错误**，而不是 keyring crate 的静默
//! mock 回退（进程内 HashMap：写入成功、重启即消失、无任何提示）。
//!
//! 判据：`get` / `set` / `delete` 一律 `Err(Unavailable)`。用户看到的是
//! 「credential store unavailable」，而不是「密钥保存成功」之后的下一次丢失。

use crate::platform::secret_store::{SecretError, SecretStore};

/// 该目标没有可用的 OS 凭据后端。
pub struct KeyringSecretStore;

/// 所有操作共用的失败文案：说明**为什么**不行，而不只是「失败了」。
const NO_BACKEND: &str =
    "no OS credential backend on this target (supported: macOS, Linux, Windows)";

impl SecretStore for KeyringSecretStore {
    fn get(&self, _account: &str) -> Result<Option<String>, SecretError> {
        Err(SecretError::Unavailable(NO_BACKEND.to_string()))
    }

    fn set(&self, _account: &str, _secret: &str) -> Result<(), SecretError> {
        Err(SecretError::Unavailable(NO_BACKEND.to_string()))
    }

    fn delete(&self, _account: &str) -> Result<(), SecretError> {
        Err(SecretError::Unavailable(NO_BACKEND.to_string()))
    }
}
