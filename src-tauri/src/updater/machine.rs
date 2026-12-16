//! 更新状态机：纯函数 `transition(status, action) -> Result<status, InvalidTransition>`。
//!
//! 非法转移本身就是单飞防护：检查中再检查、Manual 形态下载、未下载完成就安装都会被拒绝，
//! 命令层据此返回 `Conflict`。状态机的唯一消费方是 [`crate::updater::manager`]。

use super::types::{InstallMode, ReleaseInfo, UpdateStatus};

/// 施加到状态上的事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    /// 开始检查（idle / upToDate / unsupported / available / failed 均允许，即手动重查）。
    BeginCheck,
    /// 检查命中新版本。
    Found {
        /// 远端发布信息。
        release: ReleaseInfo,
        /// 当前安装形态。
        install_mode: InstallMode,
    },
    /// 静默检查（后台自动检查）未得到新信息：恢复检查前的已知可用快照。
    RestoreAvailable {
        /// 检查前已知可用的发布信息。
        release: ReleaseInfo,
        /// 检查前已知的安装形态。
        install_mode: InstallMode,
    },
    /// 检查完成且没有新版本。
    NotFound,
    /// 远端没有当前平台产物。
    Unsupported,
    /// 开始下载（仅 `Available + InPlace` 合法）。
    BeginDownload,
    /// 下载进度。
    Progress {
        /// 已下载字节数。
        downloaded: u64,
        /// 总字节数。
        total: Option<u64>,
    },
    /// 下载并验签完成。
    Downloaded,
    /// 开始安装（仅 `Ready` 合法）。
    BeginInstall,
    /// 失败。
    Fail {
        /// 面向用户的消息。
        message: String,
        /// 是否可重试。
        retryable: bool,
    },
}

/// 非法转移。携带 `from` / `action` 便于日志与前端提示定位。
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("invalid updater transition: {from} --{action}-->")]
pub struct InvalidTransition {
    /// 当前状态名。
    pub from: &'static str,
    /// 事件名。
    pub action: &'static str,
}

const fn kind(status: &UpdateStatus) -> &'static str {
    match status {
        UpdateStatus::Idle => "idle",
        UpdateStatus::Checking => "checking",
        UpdateStatus::UpToDate => "upToDate",
        UpdateStatus::Unsupported => "unsupported",
        UpdateStatus::Available { .. } => "available",
        UpdateStatus::Downloading { .. } => "downloading",
        UpdateStatus::Ready { .. } => "ready",
        UpdateStatus::Installing => "installing",
        UpdateStatus::Failed { .. } => "failed",
    }
}

const fn action_name(action: &Action) -> &'static str {
    match action {
        Action::BeginCheck => "beginCheck",
        Action::Found { .. } => "found",
        Action::RestoreAvailable { .. } => "restoreAvailable",
        Action::NotFound => "notFound",
        Action::Unsupported => "unsupported",
        Action::BeginDownload => "beginDownload",
        Action::Progress { .. } => "progress",
        Action::Downloaded => "downloaded",
        Action::BeginInstall => "beginInstall",
        Action::Fail { .. } => "fail",
    }
}

/// 推进状态；非法转移返回 [`InvalidTransition`] 且不产生新状态。
pub fn transition(from: &UpdateStatus, action: Action) -> Result<UpdateStatus, InvalidTransition> {
    use UpdateStatus as S;

    // 先算好错误载荷：`action` 随后被 match 按值解构，闭包借用会与移动冲突。
    let invalid = InvalidTransition {
        from: kind(from),
        action: action_name(&action),
    };

    match (from, action) {
        (
            S::Idle | S::UpToDate | S::Unsupported | S::Available { .. } | S::Failed { .. },
            Action::BeginCheck,
        ) => Ok(S::Checking),
        (
            S::Checking,
            Action::Found {
                release,
                install_mode,
            },
        )
        | (
            S::Checking,
            Action::RestoreAvailable {
                release,
                install_mode,
            },
        ) => Ok(S::Available {
            release,
            install_mode,
        }),
        (S::Checking, Action::NotFound) => Ok(S::UpToDate),
        (S::Checking, Action::Unsupported) => Ok(S::Unsupported),
        (
            S::Available {
                release,
                install_mode: InstallMode::InPlace,
            },
            Action::BeginDownload,
        ) => Ok(S::Downloading {
            release: release.clone(),
            downloaded: 0,
            total: None,
        }),
        (S::Downloading { release, .. }, Action::Progress { downloaded, total }) => {
            Ok(S::Downloading {
                release: release.clone(),
                downloaded,
                total,
            })
        }
        (S::Downloading { release, .. }, Action::Downloaded) => Ok(S::Ready {
            release: release.clone(),
        }),
        (S::Ready { .. }, Action::BeginInstall) => Ok(S::Installing),
        (
            S::Checking | S::Downloading { .. } | S::Installing,
            Action::Fail { message, retryable },
        ) => Ok(S::Failed { message, retryable }),
        _ => Err(invalid),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release() -> ReleaseInfo {
        ReleaseInfo {
            version: "1.0.13".into(),
            current_version: "1.0.12".into(),
            notes: None,
            pub_date_unix: None,
            release_url: ReleaseInfo::release_url_for("1.0.13"),
        }
    }

    fn available(mode: InstallMode) -> UpdateStatus {
        UpdateStatus::Available {
            release: release(),
            install_mode: mode,
        }
    }

    #[test]
    fn happy_path_reaches_installing() {
        let s = transition(&UpdateStatus::Idle, Action::BeginCheck).expect("check");
        let s = transition(
            &s,
            Action::Found {
                release: release(),
                install_mode: InstallMode::InPlace,
            },
        )
        .expect("found");
        let s = transition(&s, Action::BeginDownload).expect("download");
        let s = transition(
            &s,
            Action::Progress {
                downloaded: 5,
                total: Some(10),
            },
        )
        .expect("progress");
        assert!(matches!(
            s,
            UpdateStatus::Downloading {
                downloaded: 5,
                total: Some(10),
                ..
            }
        ));
        let s = transition(&s, Action::Downloaded).expect("downloaded");
        assert_eq!(
            transition(&s, Action::BeginInstall).expect("install"),
            UpdateStatus::Installing
        );
    }

    #[test]
    fn concurrent_check_is_rejected() {
        assert!(transition(&UpdateStatus::Checking, Action::BeginCheck).is_err());
        let downloading = UpdateStatus::Downloading {
            release: release(),
            downloaded: 0,
            total: None,
        };
        assert!(transition(&downloading, Action::BeginCheck).is_err());
        assert!(transition(&UpdateStatus::Installing, Action::BeginCheck).is_err());
    }

    #[test]
    fn manual_install_mode_cannot_download() {
        assert!(transition(&available(InstallMode::Manual), Action::BeginDownload).is_err());
    }

    #[test]
    fn install_requires_ready() {
        assert!(transition(&available(InstallMode::InPlace), Action::BeginInstall).is_err());
    }

    #[test]
    fn failure_is_recoverable_by_recheck() {
        let failed = transition(
            &UpdateStatus::Checking,
            Action::Fail {
                message: "x".into(),
                retryable: true,
            },
        )
        .expect("fail");
        assert_eq!(
            transition(&failed, Action::BeginCheck).expect("recheck"),
            UpdateStatus::Checking
        );
    }

    #[test]
    fn invalid_transition_names_both_sides() {
        let err = transition(&UpdateStatus::Idle, Action::Downloaded).expect_err("must reject");
        assert_eq!(err.from, "idle");
        assert_eq!(err.action, "downloaded");
    }

    #[test]
    fn restore_available_only_from_checking() {
        let restored = transition(
            &UpdateStatus::Checking,
            Action::RestoreAvailable {
                release: release(),
                install_mode: InstallMode::InPlace,
            },
        )
        .expect("restore");
        assert_eq!(restored, available(InstallMode::InPlace));
    }

    #[test]
    fn restore_available_is_rejected_from_other_states() {
        let action = || Action::RestoreAvailable {
            release: release(),
            install_mode: InstallMode::InPlace,
        };
        for state in [
            UpdateStatus::Idle,
            UpdateStatus::UpToDate,
            UpdateStatus::Unsupported,
            available(InstallMode::InPlace),
            UpdateStatus::Downloading {
                release: release(),
                downloaded: 0,
                total: None,
            },
            UpdateStatus::Installing,
            UpdateStatus::Failed {
                message: "x".into(),
                retryable: true,
            },
        ] {
            assert!(
                transition(&state, action()).is_err(),
                "must reject from {state:?}"
            );
        }
    }

    #[test]
    fn found_from_idle_is_rejected() {
        assert!(transition(
            &UpdateStatus::Idle,
            Action::Found {
                release: release(),
                install_mode: InstallMode::InPlace,
            }
        )
        .is_err());
    }
}
