//! SSH connection types (authentication methods).

use serde::{Deserialize, Serialize};

/// SSH authentication method.
///
/// [`AuthMethod::Unset`] 是**合法状态**而不是错误：它表示「此刻没有可用凭据」——
/// 用户尚未输入，或上次输入后没有勾选「记住凭据」（落盘时真实凭据被降级为它）。
/// 消费侧必须显式处理它（`ssh_auth::authenticate` 返回明确错误，绝不回退成空密码登录）。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AuthMethod {
    /// 尚未提供凭据（未输入 / 重启后未记住）。连接前必须先补齐。
    Unset,
    /// Password-based authentication.
    Password(String),
    /// Key-file-based authentication.
    KeyFile(String),
    /// Key file with an encrypted passphrase.
    KeyFileWithPassphrase {
        /// Path to the SSH private key file.
        key_path: String,
        /// Passphrase to decrypt the key.
        passphrase: String,
    },
}

impl AuthMethod {
    /// 是否有可用凭据。`Unset` 之外的变体都视为可用（空字符串仍会被认证层拒绝）。
    #[must_use]
    pub const fn is_unset(&self) -> bool {
        matches!(self, Self::Unset)
    }
}
