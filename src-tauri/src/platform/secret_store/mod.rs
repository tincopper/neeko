//! 机密存储（OS keychain）平台适配器。
//!
//! # 为什么是一个 platform theme
//!
//! 三个平台的凭据后端互不相同：macOS = Keychain、Windows = Credential Manager、
//! Linux = Secret Service（GNOME Keyring / KWallet）。差异**全部**体现在
//! `Cargo.toml` 的 target 依赖特性上（`apple-native` / `windows-native` /
//! `sync-secret-service`），代码形态是同一份 —— 但「哪个后端被编进来」必须由
//! 编译期决定，不能由运行期猜。集中在本目录后，业务侧只认 [`SecretStore`]。
//!
//! # 端口为什么也在这里
//!
//! 本仓其余 theme 的方向一律是「域 → platform」（域依赖平台原语）。把 [`SecretStore`]
//! 端口留在 `integrations` 而只把适配器搬过来，会让 platform 反向依赖域，与本仓
//! 所有其它 theme 相反。端口与适配器同住一个 theme 保持方向一致：域只 `use` 本模块。
//!
//! # 为什么必须有 `unsupported` 腿（而不是依赖 keyring 的 mock 回退）
//!
//! `keyring` crate 的文档写得很清楚：*"If no specified credential store features apply
//! to a given platform, this crate will use the (platform-independent) **mock** credential
//! store"*。那是一个**进程内 HashMap**：在没有后端特性的目标上，「保存密钥」会
//! **成功**并消失于重启，且没有任何错误 —— 对用户是「我明明连上了，下次打开又没了」。
//!
//! 所以本 theme 显式分腿：三平台用真后端，其余目标用 [`unsupported`] 的**同签名 stub**
//! （一律 `Err(Unavailable)`）。失败可见，绝不静默降级到内存或明文。
//!
//! # 失败语义
//!
//! keychain 不可用（Linux 无 Secret Service、用户拒绝授权、目标平台无后端）时返回
//! [`SecretError`]。**绝不**回退到明文文件或进程内缓存。

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod keyring_native;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
pub use keyring_native::KeyringSecretStore;

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
mod unsupported;
#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub use unsupported::KeyringSecretStore;

mod memory;
pub use memory::InMemorySecretStore;

/// Stable service identifier. Changing it orphans every stored secret.
pub const SERVICE: &str = "com.neeko.desktop.integrations";

/// Secret store failure.
#[derive(Debug, thiserror::Error)]
pub enum SecretError {
    /// The platform keychain rejected the operation (locked, denied, unavailable).
    #[error("credential store unavailable: {0}")]
    Unavailable(String),
    /// Reading/writing the secret failed.
    #[error("credential operation failed: {0}")]
    Failed(String),
}

/// Port: read/write/delete a secret by account name.
///
/// # 为什么是同步 trait
///
/// OS keychain 的 API 本身就是阻塞的（macOS 可能弹授权框，Linux 走 D-Bus 往返）。
/// 把它写成 `async fn` 只会把阻塞藏进 future 里（红线 3 的「假异步」），调用方反而
/// 更容易在 Tokio worker 上直接 `await` 它。同步 trait + 调用侧显式
/// `tokio::task::spawn_blocking`（见 `integrations::linear`）让「这里会阻塞」在
/// 类型层就可见。
pub trait SecretStore: Send + Sync {
    /// Read a secret; `None` = never stored.
    fn get(&self, account: &str) -> Result<Option<String>, SecretError>;
    /// Store (or replace) a secret.
    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError>;
    /// Delete a secret. Deleting an absent secret is success (idempotent).
    fn delete(&self, account: &str) -> Result<(), SecretError>;
}
