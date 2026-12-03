//! 更新域数据契约（前端 `src/features/updater/types.ts` 与之逐字段对齐）。
//!
//! 序列化统一 camelCase；`UpdateStatus` 以 `kind` 作为判别字段，前端按联合类型消费。
//! 本文件只放类型与纯映射，不产生 IO。

use serde::Serialize;

/// Release 页基址：手动安装模式与「查看发布说明」共用的唯一来源。
pub const RELEASES_BASE_URL: &str = "https://github.com/tincopper/neeko/releases";

/// 当前安装形态能否原地升级（由 `platform::updater::install_mode` 探测）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallMode {
    /// macOS `.app` / Windows NSIS / Linux AppImage：可下载并原地替换。
    InPlace,
    /// 由包管理器托管（如 `.deb`）：只提示，引导用户去 Release 页。
    Manual,
}

/// 一次检查得到的发布信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    /// 远端版本号（如 `1.0.13`）。
    pub version: String,
    /// 发起检查时本地版本号。
    pub current_version: String,
    /// Release notes（GitHub 自动生成）。
    pub notes: Option<String>,
    /// 发布时间（Unix 秒）。
    pub pub_date_unix: Option<i64>,
    /// 该 tag 的 Release 页地址。
    pub release_url: String,
}

impl ReleaseInfo {
    /// 由版本号推导 Release 页地址（tag 约定为 `v{version}`）。
    #[must_use]
    pub fn release_url_for(version: &str) -> String {
        format!("{RELEASES_BASE_URL}/tag/v{version}")
    }
}

/// 后端唯一权威的更新状态快照；前端整体替换，不做派生（红线 17）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateStatus {
    /// 尚未检查。
    Idle,
    /// 正在检查。
    Checking,
    /// 已是最新。
    UpToDate,
    /// 远端清单没有当前平台的产物（例如未发布 Intel mac 包）。
    Unsupported,
    /// 发现新版本，等待用户下载。
    Available {
        /// 远端发布信息。
        release: ReleaseInfo,
        /// 当前安装形态决定的升级方式。
        install_mode: InstallMode,
    },
    /// 正在下载并验签。
    Downloading {
        /// 远端发布信息。
        release: ReleaseInfo,
        /// 已下载字节数。
        downloaded: u64,
        /// 总字节数（服务器未给出时为 `None`）。
        total: Option<u64>,
    },
    /// 下载并验签完成，等待用户触发安装。
    Ready {
        /// 远端发布信息。
        release: ReleaseInfo,
    },
    /// 正在安装（Windows 下进程即将被安装器接管）。
    Installing,
    /// 失败；`retryable` 只对网络类失败为真，验签失败不可重试。
    Failed {
        /// 面向用户的消息。
        message: String,
        /// 是否可重试。
        retryable: bool,
    },
}

/// 网关层错误：按「调用方怎么处理」分类，而不是按来源分类。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum GatewayError {
    /// 清单里没有当前 target：不算错误，映射到 [`UpdateStatus::Unsupported`]。
    #[error("no release artifact for this platform")]
    TargetUnsupported,
    /// 网络 / 清单暂不可用（发布进行中 404 等）：可重试。
    #[error("update source unavailable: {0}")]
    Transient(String),
    /// 签名校验失败：绝不安装、不可重试。
    #[error("update signature verification failed: {0}")]
    Integrity(String),
    /// 其余未分类错误：不可重试。
    #[error("updater error: {0}")]
    Other(String),
}

impl GatewayError {
    /// 只有网络类失败允许重试（验签失败重试没有意义，且可能掩盖篡改）。
    #[must_use]
    pub const fn retryable(&self) -> bool {
        matches!(self, Self::Transient(_))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release() -> ReleaseInfo {
        ReleaseInfo {
            version: "1.0.13".into(),
            current_version: "1.0.12".into(),
            notes: Some("- fix".into()),
            pub_date_unix: Some(1_800_000_000),
            release_url: ReleaseInfo::release_url_for("1.0.13"),
        }
    }

    #[test]
    fn status_serializes_with_kind_and_camel_case_fields() {
        let value = serde_json::to_value(UpdateStatus::Available {
            release: release(),
            install_mode: InstallMode::InPlace,
        })
        .expect("status must serialize");
        assert_eq!(value["kind"], "available");
        assert_eq!(value["installMode"], "inPlace");
        assert_eq!(value["release"]["currentVersion"], "1.0.12");
        assert_eq!(value["release"]["pubDateUnix"], 1_800_000_000i64);
    }

    #[test]
    fn failed_serializes_retryable() {
        let value = serde_json::to_value(UpdateStatus::Failed {
            message: "offline".into(),
            retryable: true,
        })
        .expect("status must serialize");
        assert_eq!(value["kind"], "failed");
        assert_eq!(value["retryable"], true);
    }

    #[test]
    fn release_url_uses_v_prefixed_tag() {
        assert_eq!(
            ReleaseInfo::release_url_for("1.2.3"),
            "https://github.com/tincopper/neeko/releases/tag/v1.2.3"
        );
    }

    #[test]
    fn only_transient_errors_are_retryable() {
        assert!(GatewayError::Transient("timeout".into()).retryable());
        assert!(!GatewayError::TargetUnsupported.retryable());
        assert!(!GatewayError::Integrity("bad sig".into()).retryable());
        assert!(!GatewayError::Other("boom".into()).retryable());
    }
}
