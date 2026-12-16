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

/// 一条更新内容条目的类别（序列化为 `feature` / `improvement` / `fix`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangelogCategory {
    /// 新功能。
    Feature,
    /// 改进。
    Improvement,
    /// 修复。
    Fix,
}

/// 一条更新内容条目（`text` 已去除 markdown bullet 前缀）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogEntry {
    /// 条目类别。
    pub category: ChangelogCategory,
    /// 条目文本（已去掉 markdown bullet 前缀）。
    pub text: String,
}

/// 某个版本聚合后的更新内容。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogRelease {
    /// 版本号（不带 `v` 前缀，与 [`ReleaseInfo::version`] 同形）。
    pub version: String,
    /// 发布时间（Unix 秒）。
    pub pub_date_unix: Option<i64>,
    /// 该版本的分类条目。
    pub entries: Vec<ChangelogEntry>,
}

/// changelog 数据来源（`releases` / `latestNotes`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangelogSource {
    /// 来自 GitHub 发布列表聚合。
    Releases,
    /// 远端发布列表不可用，仅来自 `latest.json` 的 notes。
    LatestNotes,
}

/// 弹窗展示用的聚合 changelog（`(current_version, latest_version]` 区间）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changelog {
    /// 当前本地版本号。
    pub current_version: String,
    /// 最新可升级版本号。
    pub latest_version: String,
    /// 区间内命中的版本总数（截断前）。
    pub total_versions: usize,
    /// 最新在前，至多 `MAX_CHANGELOG_RELEASES` 条。
    pub releases: Vec<ChangelogRelease>,
    /// 数据来源标记。
    pub source: ChangelogSource,
}

/// 远端发布列表的一条（`notes` 为 Release 正文原文）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteRelease {
    /// 版本号（不带 `v` 前缀）。
    pub version: String,
    /// 发布时间（Unix 秒）。
    pub pub_date_unix: Option<i64>,
    /// Release 正文原文。
    pub notes: String,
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

    #[test]
    fn changelog_serializes_camel_case_fields_and_category_tags() {
        let value = serde_json::to_value(Changelog {
            current_version: "1.0.12".into(),
            latest_version: "1.0.13".into(),
            total_versions: 2,
            releases: vec![ChangelogRelease {
                version: "1.0.13".into(),
                pub_date_unix: Some(1_800_000_000),
                entries: vec![
                    ChangelogEntry {
                        category: ChangelogCategory::Feature,
                        text: "new thing".into(),
                    },
                    ChangelogEntry {
                        category: ChangelogCategory::Improvement,
                        text: "better thing".into(),
                    },
                    ChangelogEntry {
                        category: ChangelogCategory::Fix,
                        text: "fixed thing".into(),
                    },
                ],
            }],
            source: ChangelogSource::LatestNotes,
        })
        .expect("changelog must serialize");
        assert_eq!(value["currentVersion"], "1.0.12");
        assert_eq!(value["latestVersion"], "1.0.13");
        assert_eq!(value["totalVersions"], 2);
        assert_eq!(value["source"], "latestNotes");
        assert_eq!(value["releases"][0]["version"], "1.0.13");
        assert_eq!(value["releases"][0]["pubDateUnix"], 1_800_000_000i64);
        assert_eq!(value["releases"][0]["entries"][0]["category"], "feature");
        assert_eq!(value["releases"][0]["entries"][0]["text"], "new thing");
        assert_eq!(
            value["releases"][0]["entries"][1]["category"],
            "improvement"
        );
        assert_eq!(value["releases"][0]["entries"][2]["category"], "fix");
    }

    #[test]
    fn changelog_source_serializes_releases_tag() {
        let value = serde_json::to_value(ChangelogSource::Releases).expect("source");
        assert_eq!(value, "releases");
    }
}
