//! 更新源抽象：`manager` 只依赖 [`UpdateGateway`] / [`PendingUpdate`] 两个 trait；
//! 生产实现 [`TauriGateway`] 包装 `tauri-plugin-updater`（下载与 minisign 验签由插件完成）。
//!
//! 抽出 trait 的唯一目的是可测：状态推进与错误分类不依赖真实网络。

use std::future::Future;
use std::time::Duration;

use serde::Deserialize;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

use super::types::{GatewayError, ReleaseInfo, RemoteRelease, RELEASES_BASE_URL};

/// GitHub Releases API 每页条数（仅取第一页）。
const RELEASES_PER_PAGE: usize = 100;
/// 拉取发布列表的 HTTP 超时。
const RELEASES_TIMEOUT: Duration = Duration::from_secs(10);

/// 远端更新源。
pub trait UpdateGateway: Send + Sync + 'static {
    /// 一次检查命中的待安装更新；`None` 表示已是最新。
    type Pending: PendingUpdate;

    /// 查询远端是否有新版本。
    fn check(&self) -> impl Future<Output = Result<Option<Self::Pending>, GatewayError>> + Send;

    /// 拉取远端发布列表（用于聚合 changelog）；`notes` 为 Release 正文原文。
    fn releases(&self) -> impl Future<Output = Result<Vec<RemoteRelease>, GatewayError>> + Send;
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

/// GitHub Releases API 地址（由 [`RELEASES_BASE_URL`] 派生，保持 owner/repo 单源）。
#[must_use]
pub fn releases_api_url() -> String {
    let repo = RELEASES_BASE_URL
        .strip_prefix("https://github.com/")
        .and_then(|path| path.strip_suffix("/releases"))
        .unwrap_or("");
    format!("https://api.github.com/repos/{repo}/releases?per_page={RELEASES_PER_PAGE}")
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    body: Option<String>,
}

/// 解析 GitHub `/releases` 响应为远端发布列表。
///
/// `tag_name` 去 `v` 前缀；`published_at` 按 RFC3339 解析为 Unix 秒（缺失/非法降级 `None`）；
/// `body` 为 `null` 时取空串。JSON 结构非法映射为 [`GatewayError::Other`]。
pub fn parse_releases_json(raw: &str) -> Result<Vec<RemoteRelease>, GatewayError> {
    let items: Vec<GitHubRelease> = serde_json::from_str(raw)
        .map_err(|err| GatewayError::Other(format!("invalid releases json: {err}")))?;
    Ok(items
        .into_iter()
        .map(|item| {
            let tag = item.tag_name.trim();
            let version = tag.strip_prefix('v').unwrap_or(tag).to_string();
            let pub_date_unix = item
                .published_at
                .as_deref()
                .and_then(|raw_date| chrono::DateTime::parse_from_rfc3339(raw_date).ok())
                .map(|date| date.timestamp());
            RemoteRelease {
                version,
                pub_date_unix,
                notes: item.body.unwrap_or_default(),
            }
        })
        .collect())
}

/// `tauri-plugin-updater` 的生产网关。
pub struct TauriGateway {
    app: AppHandle,
    client: reqwest::Client,
}

impl TauriGateway {
    /// 以应用句柄构造（插件必须在 Builder 上注册过）。
    #[must_use]
    pub fn new(app: AppHandle) -> Self {
        let client = match reqwest::Client::builder().timeout(RELEASES_TIMEOUT).build() {
            Ok(client) => client,
            Err(err) => {
                log::warn!("failed to build releases HTTP client: {err}");
                reqwest::Client::new()
            }
        };
        Self { app, client }
    }
}

impl UpdateGateway for TauriGateway {
    type Pending = TauriPending;

    async fn check(&self) -> Result<Option<TauriPending>, GatewayError> {
        let update = self.app.updater()?.check().await?;
        Ok(update.map(TauriPending::new))
    }

    async fn releases(&self) -> Result<Vec<RemoteRelease>, GatewayError> {
        let response = self
            .client
            .get(releases_api_url())
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header(reqwest::header::USER_AGENT, "neeko-updater")
            .send()
            .await
            .map_err(|err| GatewayError::Transient(format!("releases request failed: {err}")))?;
        let status = response.status();
        if !status.is_success() {
            return Err(GatewayError::Transient(format!(
                "releases request returned {status}"
            )));
        }
        let body = response
            .text()
            .await
            .map_err(|err| GatewayError::Transient(format!("releases body failed: {err}")))?;
        parse_releases_json(&body)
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

    #[test]
    fn releases_api_url_is_derived_from_releases_base() {
        assert_eq!(
            releases_api_url(),
            "https://api.github.com/repos/tincopper/neeko/releases?per_page=100"
        );
        assert!(RELEASES_BASE_URL.contains("/tincopper/neeko/releases"));
        assert!(releases_api_url().contains("/repos/tincopper/neeko/releases"));
    }

    #[test]
    fn parse_releases_json_reads_fields_and_tolerates_null_body() {
        let raw = r###"[
            {
                "tag_name": "v1.0.13",
                "published_at": "2026-12-03T12:00:00Z",
                "body": "## 修复\n- bug"
            },
            {
                "tag_name": "1.0.12",
                "published_at": null,
                "body": null
            }
        ]"###;
        let releases = parse_releases_json(raw).expect("valid releases json");
        assert_eq!(releases.len(), 2);
        assert_eq!(releases[0].version, "1.0.13");
        let expected = chrono::DateTime::parse_from_rfc3339("2026-12-03T12:00:00Z")
            .expect("fixture date")
            .timestamp();
        assert_eq!(releases[0].pub_date_unix, Some(expected));
        assert_eq!(releases[0].notes, "## 修复\n- bug");
        assert_eq!(releases[1].version, "1.0.12");
        assert_eq!(releases[1].pub_date_unix, None);
        assert_eq!(releases[1].notes, "");
    }

    #[test]
    fn parse_releases_json_degrades_invalid_date_to_none() {
        let raw = r#"[{"tag_name": "v1.0.13", "published_at": "not-a-date", "body": "x"}]"#;
        let releases = parse_releases_json(raw).expect("valid releases json");
        assert_eq!(releases[0].pub_date_unix, None);
        assert_eq!(releases[0].version, "1.0.13");
    }

    #[test]
    fn parse_releases_json_invalid_json_is_other_error() {
        let error = parse_releases_json("not json").expect_err("must reject");
        assert!(matches!(error, GatewayError::Other(_)));
        assert!(!error.retryable());
    }
}
