//! 更新编排：状态推进 + 网关调用 + 快照广播。
//!
//! 并发契约：`std::sync::Mutex` 只在同步段内持有，**绝不跨 await**；下载期间需要的数据
//! （`Arc<Pending>`）先克隆出来。广播在释放锁之后进行，sink 回调即使同步读状态也不会重入死锁。

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::gateway::{PendingUpdate, UpdateGateway};
use super::machine::{transition, Action, InvalidTransition};
use super::progress::ProgressThrottle;
use super::types::{GatewayError, InstallMode, UpdateStatus};

/// 进度事件的最小间隔（百分比变化仍是最主要的节流条件）。
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(150);

/// 状态快照出口。生产实现发 Tauri 事件，测试实现记录序列。
pub trait StatusSink: Send + Sync + 'static {
    /// 广播一份新快照（整体替换语义）。
    fn publish(&self, status: &UpdateStatus);
}

/// 更新域错误。
#[derive(Debug, thiserror::Error)]
pub enum UpdaterError {
    /// 当前状态不接受该操作（并发检查 / 重复下载 / 未就绪安装）。
    #[error(transparent)]
    Busy(#[from] InvalidTransition),
    /// 没有待安装的更新（或尚未下载完成）。
    #[error("no update is pending")]
    NothingPending,
    /// 网关层失败（状态已推进为 `Failed`）。
    #[error(transparent)]
    Gateway(#[from] GatewayError),
}

struct Inner<P> {
    status: UpdateStatus,
    pending: Option<Arc<P>>,
    payload: Option<Vec<u8>>,
}

/// 更新管理器。泛型静态分发，生产为 `UpdaterManager<TauriGateway>`。
pub struct UpdaterManager<G: UpdateGateway> {
    gateway: G,
    sink: Arc<dyn StatusSink>,
    install_mode: InstallMode,
    inner: Mutex<Inner<G::Pending>>,
}

impl<G: UpdateGateway> UpdaterManager<G> {
    /// 组装管理器；`install_mode` 由平台适配器探测后注入。
    pub fn new(gateway: G, sink: Arc<dyn StatusSink>, install_mode: InstallMode) -> Self {
        Self {
            gateway,
            sink,
            install_mode,
            inner: Mutex::new(Inner {
                status: UpdateStatus::Idle,
                pending: None,
                payload: None,
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner<G::Pending>> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// 当前快照（前端挂载时读取一次，兜住订阅事件前的变化）。
    #[must_use]
    pub fn status(&self) -> UpdateStatus {
        self.lock().status.clone()
    }

    /// 推进状态并广播；先释放锁再 `publish`。
    fn apply(&self, action: Action) -> Result<UpdateStatus, InvalidTransition> {
        let next = {
            let mut inner = self.lock();
            let next = transition(&inner.status, action)?;
            inner.status = next.clone();
            next
        };
        self.sink.publish(&next);
        Ok(next)
    }

    /// 把错误映射为 `Failed` 快照；当前状态不接受 `Fail` 时保留原状态（不二次报错）。
    fn fail(&self, err: &GatewayError) -> UpdateStatus {
        let action = Action::Fail {
            message: err.to_string(),
            retryable: err.retryable(),
        };
        self.apply(action).unwrap_or_else(|_| self.status())
    }

    /// 检查远端版本。`TargetUnsupported` 映射为 `Unsupported`，不算错误。
    pub async fn check(&self) -> Result<UpdateStatus, UpdaterError> {
        self.apply(Action::BeginCheck)?;
        match self.gateway.check().await {
            Ok(Some(pending)) => {
                let release = pending.release().clone();
                {
                    let mut inner = self.lock();
                    inner.pending = Some(Arc::new(pending));
                    inner.payload = None;
                }
                Ok(self.apply(Action::Found {
                    release,
                    install_mode: self.install_mode,
                })?)
            }
            Ok(None) => Ok(self.apply(Action::NotFound)?),
            Err(GatewayError::TargetUnsupported) => Ok(self.apply(Action::Unsupported)?),
            Err(err) => Ok(self.fail(&err)),
        }
    }

    /// 下载并验签。失败推进为 `Failed` 并返回该快照（不返回 `Err`，与 check 同构）。
    pub async fn download(&self) -> Result<UpdateStatus, UpdaterError> {
        let pending = self
            .lock()
            .pending
            .clone()
            .ok_or(UpdaterError::NothingPending)?;
        self.apply(Action::BeginDownload)?;

        let mut throttle = ProgressThrottle::new(PROGRESS_MIN_INTERVAL);
        let result = pending
            .download(|downloaded, total| {
                if throttle.should_emit(downloaded, total, Instant::now()) {
                    // 非法转移（极端竞态）忽略：进度事件丢一帧不影响完成态。
                    let _ = self.apply(Action::Progress { downloaded, total });
                }
            })
            .await;

        match result {
            Ok(bytes) => {
                self.lock().payload = Some(bytes);
                Ok(self.apply(Action::Downloaded)?)
            }
            Err(err) => Ok(self.fail(&err)),
        }
    }

    /// 安装已下载的字节。`prepare` 在安装前执行（关闭后台资源、落盘会话状态）。
    ///
    /// 返回 `Err` 时 `prepare` 可能已经执行过 —— 调用方**必须**重启（回到旧版本），
    /// 不能留在后台已被拆除的半死状态。
    pub fn install(&self, prepare: impl FnOnce()) -> Result<(), UpdaterError> {
        let (pending, bytes) = {
            let mut inner = self.lock();
            match (inner.pending.clone(), inner.payload.take()) {
                (Some(pending), Some(bytes)) => (pending, bytes),
                (_, payload) => {
                    inner.payload = payload;
                    return Err(UpdaterError::NothingPending);
                }
            }
        };

        if let Err(err) = self.apply(Action::BeginInstall) {
            self.lock().payload = Some(bytes);
            return Err(err.into());
        }

        prepare();
        pending.install(&bytes).map_err(|err| {
            self.fail(&err);
            UpdaterError::Gateway(err)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::updater::types::ReleaseInfo;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[derive(Default)]
    struct RecordingSink(Mutex<Vec<UpdateStatus>>);

    impl StatusSink for RecordingSink {
        fn publish(&self, status: &UpdateStatus) {
            self.0
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(status.clone());
        }
    }

    struct FakePending {
        release: ReleaseInfo,
        chunks: Vec<u64>,
        install_fails: bool,
        installed: AtomicBool,
    }

    impl PendingUpdate for FakePending {
        fn release(&self) -> &ReleaseInfo {
            &self.release
        }

        async fn download<F>(&self, mut on_progress: F) -> Result<Vec<u8>, GatewayError>
        where
            F: FnMut(u64, Option<u64>) + Send,
        {
            let total: u64 = self.chunks.iter().sum();
            let mut accumulated = 0;
            for chunk in &self.chunks {
                accumulated += chunk;
                on_progress(accumulated, Some(total));
            }
            Ok(vec![
                0;
                usize::try_from(total).expect("fake total fits usize")
            ])
        }

        fn install(&self, _bytes: &[u8]) -> Result<(), GatewayError> {
            if self.install_fails {
                return Err(GatewayError::Other("boom".into()));
            }
            self.installed.store(true, Ordering::SeqCst);
            Ok(())
        }
    }

    enum Script {
        Found { install_fails: bool },
        None,
        Unsupported,
        Offline,
    }

    struct FakeGateway(Script);

    impl UpdateGateway for FakeGateway {
        type Pending = FakePending;

        async fn check(&self) -> Result<Option<FakePending>, GatewayError> {
            match self.0 {
                Script::Found { install_fails } => Ok(Some(FakePending {
                    release: ReleaseInfo {
                        version: "1.0.13".into(),
                        current_version: "1.0.12".into(),
                        notes: Some("notes".into()),
                        pub_date_unix: None,
                        release_url: ReleaseInfo::release_url_for("1.0.13"),
                    },
                    chunks: vec![10, 10, 80],
                    install_fails,
                    installed: AtomicBool::new(false),
                })),
                Script::None => Ok(None),
                Script::Unsupported => Err(GatewayError::TargetUnsupported),
                Script::Offline => Err(GatewayError::Transient("offline".into())),
            }
        }
    }

    fn make_manager(
        script: Script,
        mode: InstallMode,
    ) -> (UpdaterManager<FakeGateway>, Arc<RecordingSink>) {
        let sink = Arc::new(RecordingSink::default());
        (
            UpdaterManager::new(FakeGateway(script), sink.clone(), mode),
            sink,
        )
    }

    #[tokio::test]
    async fn check_found_then_download_reaches_ready_with_final_progress() {
        let (manager, sink) = make_manager(
            Script::Found {
                install_fails: false,
            },
            InstallMode::InPlace,
        );
        assert!(matches!(
            manager.check().await.expect("check"),
            UpdateStatus::Available { .. }
        ));
        assert!(matches!(
            manager.download().await.expect("download"),
            UpdateStatus::Ready { .. }
        ));
        let events = sink
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        assert!(events.iter().any(|status| matches!(
            status,
            UpdateStatus::Downloading {
                downloaded: 100,
                total: Some(100),
                ..
            }
        )));
    }

    #[tokio::test]
    async fn no_update_and_unsupported_are_not_errors() {
        let (manager, _) = make_manager(Script::None, InstallMode::InPlace);
        assert_eq!(
            manager.check().await.expect("check"),
            UpdateStatus::UpToDate
        );

        let (manager, _) = make_manager(Script::Unsupported, InstallMode::InPlace);
        assert_eq!(
            manager.check().await.expect("check"),
            UpdateStatus::Unsupported
        );
    }

    #[tokio::test]
    async fn offline_is_retryable_failure() {
        let (manager, _) = make_manager(Script::Offline, InstallMode::InPlace);
        assert!(matches!(
            manager.check().await.expect("check"),
            UpdateStatus::Failed {
                retryable: true,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn manual_mode_refuses_download() {
        let (manager, _) = make_manager(
            Script::Found {
                install_fails: false,
            },
            InstallMode::Manual,
        );
        manager.check().await.expect("check");
        assert!(matches!(
            manager.download().await,
            Err(UpdaterError::Busy(_))
        ));
    }

    #[tokio::test]
    async fn concurrent_check_is_busy() {
        let (manager, _) = make_manager(Script::None, InstallMode::InPlace);
        // 同步把状态推到 Checking，模拟第一个检查尚未返回。
        manager
            .apply(Action::BeginCheck)
            .expect("first check must start");
        assert!(matches!(manager.check().await, Err(UpdaterError::Busy(_))));
    }

    #[tokio::test]
    async fn install_runs_prepare_before_install() {
        let (manager, _) = make_manager(
            Script::Found {
                install_fails: false,
            },
            InstallMode::InPlace,
        );
        manager.check().await.expect("check");
        manager.download().await.expect("download");
        let prepared = AtomicBool::new(false);
        manager
            .install(|| prepared.store(true, Ordering::SeqCst))
            .expect("install");
        assert!(prepared.load(Ordering::SeqCst));
        assert_eq!(manager.status(), UpdateStatus::Installing);
    }

    #[tokio::test]
    async fn install_without_download_is_rejected_and_prepare_not_called() {
        let (manager, _) = make_manager(
            Script::Found {
                install_fails: false,
            },
            InstallMode::InPlace,
        );
        manager.check().await.expect("check");
        let prepared = AtomicBool::new(false);
        assert!(matches!(
            manager.install(|| prepared.store(true, Ordering::SeqCst)),
            Err(UpdaterError::NothingPending)
        ));
        assert!(!prepared.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn install_failure_surfaces_failed_status() {
        let (manager, _) = make_manager(
            Script::Found {
                install_fails: true,
            },
            InstallMode::InPlace,
        );
        manager.check().await.expect("check");
        manager.download().await.expect("download");
        assert!(manager.install(|| {}).is_err());
        assert!(matches!(manager.status(), UpdateStatus::Failed { .. }));
    }

    #[tokio::test]
    async fn recheck_after_failure_is_allowed() {
        let (manager, _) = make_manager(Script::Offline, InstallMode::InPlace);
        manager.check().await.expect("check");
        manager.check().await.expect("recheck");
        assert!(matches!(
            manager.status(),
            UpdateStatus::Failed {
                retryable: true,
                ..
            }
        ));
    }
}
