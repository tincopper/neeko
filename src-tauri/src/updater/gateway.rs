//! 更新源抽象：`manager` 只依赖 [`UpdateGateway`] / [`PendingUpdate`] 两个 trait；
//! 生产实现 [`TauriGateway`] 包装 `tauri-plugin-updater`（下载与 minisign 验签由插件完成）。
//!
//! 抽出 trait 的唯一目的是可测：状态推进与错误分类不依赖真实网络。

use std::future::Future;

use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

use super::types::{GatewayError, ReleaseInfo};

/// 远端更新源。
pub trait UpdateGateway: Send + Sync + 'static {
    /// 一次检查命中的待安装更新；`None` 表示已是最新。
    type Pending: PendingUpdate;

    /// 查询远端是否有新版本。
    fn check(&self) -> impl Future<Output = Result<Option<Self::Pending>, GatewayError>> + Send;
}

/// 已命中的待安装更新。
pub trait PendingUpdate: Send + Sync + 'static {
    /// 远端发布信息。
    fn release(&self) -> &ReleaseInfo;

    /// 下载并验签，`on_progress(累计字节, 总字节)` 在分块到达时回调。
    fn download<F>(
        &self,
        on_progress: F,
    ) -> impl Future<Output = Result<Vec<u8>, GatewayError>> + Send
    where
        F: FnMut(u64, Option<u64>) + Send;

    /// 安装已验签的字节。Windows 下该调用会结束当前进程（NSIS 接管）。
    fn install(&self, bytes: &[u8]) -> Result<(), GatewayError>;
}

impl From<tauri_plugin_updater::Error> for GatewayError {
    fn from(err: tauri_plugin_updater::Error) -> Self {
        use tauri_plugin_updater::Error as E;
        // 按「调用方怎么处理」分类；插件新增变体自动落到 Other（不可重试），不会 panic。
        let message = err.to_string();
        match &err {
            E::TargetNotFound(_)
            | E::TargetsNotFound(_)
            | E::UnsupportedArch
            | E::UnsupportedOs => Self::TargetUnsupported,
            E::Reqwest(_) | E::Network(_) | E::ReleaseNotFound => Self::Transient(message),
            E::Minisign(_) | E::Base64(_) | E::SignatureUtf8(_) => Self::Integrity(message),
            _ => Self::Other(message),
        }
    }
}

/// `tauri-plugin-updater` 的生产网关。
pub struct TauriGateway {
    app: AppHandle,
}

impl TauriGateway {
    /// 以应用句柄构造（插件必须在 Builder 上注册过）。
    #[must_use]
    pub const fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl UpdateGateway for TauriGateway {
    type Pending = TauriPending;

    async fn check(&self) -> Result<Option<TauriPending>, GatewayError> {
        let update = self.app.updater()?.check().await?;
        Ok(update.map(TauriPending::new))
    }
}

/// 插件 `Update` 的持有者：下载期间保留原始对象以复用其验签上下文。
pub struct TauriPending {
    inner: tauri_plugin_updater::Update,
    release: ReleaseInfo,
}

impl TauriPending {
    fn new(inner: tauri_plugin_updater::Update) -> Self {
        let release = ReleaseInfo {
            release_url: ReleaseInfo::release_url_for(&inner.version),
            version: inner.version.clone(),
            current_version: inner.current_version.clone(),
            notes: inner.body.clone(),
            pub_date_unix: inner.date.as_ref().map(|date| date.unix_timestamp()),
        };
        Self { inner, release }
    }
}

impl PendingUpdate for TauriPending {
    fn release(&self) -> &ReleaseInfo {
        &self.release
    }

    async fn download<F>(&self, mut on_progress: F) -> Result<Vec<u8>, GatewayError>
    where
        F: FnMut(u64, Option<u64>) + Send,
    {
        let mut downloaded: u64 = 0;
        let bytes = self
            .inner
            .download(
                |chunk, total| {
                    downloaded =
                        downloaded.saturating_add(u64::try_from(chunk).unwrap_or(u64::MAX));
                    on_progress(downloaded, total);
                },
                || {},
            )
            .await?;
        Ok(bytes)
    }

    fn install(&self, bytes: &[u8]) -> Result<(), GatewayError> {
        self.inner.install(bytes).map_err(GatewayError::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_updater::Error as E;

    #[test]
    fn target_errors_map_to_unsupported() {
        assert_eq!(
            GatewayError::from(E::TargetNotFound("darwin-x86_64".into())),
            GatewayError::TargetUnsupported
        );
        assert_eq!(
            GatewayError::from(E::TargetsNotFound(vec!["darwin-x86_64".into()])),
            GatewayError::TargetUnsupported
        );
        assert_eq!(
            GatewayError::from(E::UnsupportedArch),
            GatewayError::TargetUnsupported
        );
    }

    #[test]
    fn release_not_found_is_transient() {
        assert!(matches!(
            GatewayError::from(E::ReleaseNotFound),
            GatewayError::Transient(_)
        ));
    }

    #[test]
    fn signature_errors_are_integrity_failures() {
        assert!(matches!(
            GatewayError::from(E::SignatureUtf8("not base64".into())),
            GatewayError::Integrity(_)
        ));
    }

    #[test]
    fn configuration_errors_are_not_retryable() {
        let error = GatewayError::from(E::EmptyEndpoints);
        assert!(matches!(error, GatewayError::Other(_)));
        assert!(!error.retryable());
    }
}
