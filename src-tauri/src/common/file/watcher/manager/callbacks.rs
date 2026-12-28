//! notify 事件回调构建：事件分类、gitignore 规则热重载、debounce / 维护消息投递。
//!
//! 闭包体从 `WatcherManager::watch` 抽离为独立构建函数，全部依赖经参数显式注入。

use super::super::debounce::TreeChangeMsg;
use super::super::git_meta::{dispatch_git_meta_event, GitMetaPaths};
use super::super::gitignore::GitIgnoreFilter;
use super::super::registration::WatchMaintenance;
use super::super::sink::{WatcherEvent, WatcherEventSink};
use super::super::types::FileTreeChangedEvent;
use super::classify::{is_ignore_rules_event, relevant_event_paths, structure_event_paths};
use crate::common::git::WorkspaceRef;
use crate::platform::watch_backend::watch_backend;
use notify::event::ModifyKind;
use notify::{Event, EventKind};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};

/// git 元数据事件的三路出口：在 hard-noise 过滤前分发（index / refs 调度查询，HEAD 发事实）。
pub(super) struct GitMetaCallbacks {
    /// 该单元的 git 元数据路径（HEAD / index / refs / packed-refs）。
    pub(super) paths: GitMetaPaths,
    /// index 变更 → 只发查询调度信号（信号≠事实）。
    pub(super) on_index_changed: Box<dyn FnMut() + Send>,
    /// HEAD 变更 → 调度信号 + emit `GitChanged`。
    pub(super) on_head_changed: Box<dyn FnMut() + Send>,
    /// refs 变更 → 只发查询调度信号。
    pub(super) on_refs_changed: Box<dyn FnMut() + Send>,
}

/// 文件树结构变更类型：集中分发树刷新与目录注册维护动作（新增变体只需补齐 match）。
#[derive(Clone, Copy, Debug)]
enum StructureChange {
    Create,
    Remove,
    Rename,
}

impl StructureChange {
    const fn from_kind(kind: &EventKind) -> Option<Self> {
        match kind {
            EventKind::Create(_) => Some(Self::Create),
            EventKind::Remove(_) => Some(Self::Remove),
            EventKind::Modify(ModifyKind::Name(_)) => Some(Self::Rename),
            _ => None,
        }
    }

    /// 目录注册维护消息（栈上定长数组，零 Vec 分配；Rename 先清旧路径再补新路径）。
    fn maintenance_msgs(self, path: &Path) -> [Option<WatchMaintenance>; 2] {
        match self {
            Self::Create => [Some(WatchMaintenance::AddDir(path.to_path_buf())), None],
            Self::Remove => [Some(WatchMaintenance::RemoveDir(path.to_path_buf())), None],
            Self::Rename => [
                Some(WatchMaintenance::RemoveDir(path.to_path_buf())),
                Some(WatchMaintenance::AddDir(path.to_path_buf())),
            ],
        }
    }
}

/// watcher 关闭后通道断连属正常收尾，忽略发送错误。
fn send_signal<T>(tx: &mpsc::Sender<T>, msg: T) {
    let _ = tx.send(msg);
}

/// 构建 notify 事件回调（`RecommendedWatcher::new` 的事件处理闭包）。
///
/// - `Err`（overflow 等）：无法保证目录缓存一致，直发空 `dirs` 的 `TreeChanged`；
/// - git 元数据：在 hard-noise 丢弃前分发（`.git` 路径随后仍交过滤丢弃，不漏进前端事件）；
/// - 规则变化 / `Flag::Rescan`：合并为一次全量树刷新（空 `dirs`）与按需 `ReloadAll`；
/// - 内容与结构事件：按 gitignore / 硬噪声过滤后投递 debounce 与目录注册维护。
#[allow(clippy::too_many_arguments)]
pub(super) fn build_notify_callback(
    repo: WorkspaceRef,
    sink: Arc<dyn WatcherEventSink>,
    gitignore_filter: Option<Arc<GitIgnoreFilter>>,
    maintenance_tx: mpsc::Sender<WatchMaintenance>,
    debounce_tx: mpsc::Sender<PathBuf>,
    tree_debounce_tx: mpsc::Sender<TreeChangeMsg>,
    scheduler_tx: Option<mpsc::Sender<()>>,
    git_repo: bool,
    git_meta: Option<GitMetaCallbacks>,
) -> impl FnMut(Result<Event, notify::Error>) + Send + 'static {
    let pid_log = repo.key();
    let project_id = repo.project_id().to_string();
    let mut git_meta = git_meta;

    move |result: Result<Event, notify::Error>| {
        let event = match result {
            Ok(ev) => ev,
            Err(e) => {
                log::warn!("[Watcher:{}] notify error: {}", pid_log, e);
                sink.emit(WatcherEvent::TreeChanged(&FileTreeChangedEvent {
                    workspace_key: pid_log.clone(),
                    project_id: project_id.clone(),
                    dirs: Vec::new(),
                }));
                return;
            }
        };

        if let Some(ctx) = git_meta.as_mut() {
            if ctx.paths.touches(&event.paths) {
                dispatch_git_meta_event(
                    &event.paths,
                    &ctx.paths,
                    &mut ctx.on_index_changed,
                    &mut ctx.on_head_changed,
                    &mut ctx.on_refs_changed,
                );
            }
        }

        // 规则变化只存在于带过滤器的单元；FullRefresh 空 dirs 覆盖任意深度的 ignored 标注失效。
        let rules_changed = match gitignore_filter.as_deref() {
            Some(filter) if is_ignore_rules_event(&event.paths) => {
                filter.reload();
                crate::common::file::services::invalidate_remote_ignored_cache(&project_id);
                crate::common::file::services::invalidate_local_gitignore_cache();
                true
            }
            _ => false,
        };

        // Rescan（macOS MustScanSubDirs / Linux Q_OVERFLOW）以 Ok 事件投递：漏事件窗口内的结构
        // 变更不再可信；逐目录注册后端还可能漏挂窗口内新建的目录，需重算注册边界补挂。
        let need_rescan = event.need_rescan();
        if need_rescan {
            log::warn!(
                "[Watcher:{}] Rescan flag received — full tree resync scheduled",
                pid_log
            );
        }
        if rules_changed || need_rescan {
            send_signal(&tree_debounce_tx, TreeChangeMsg::FullRefresh);
        }
        if rules_changed || (need_rescan && watch_backend().registers_selectively()) {
            send_signal(&maintenance_tx, WatchMaintenance::ReloadAll);
        }

        let relevant_paths = relevant_event_paths(&event.paths, gitignore_filter.as_deref());
        let structure_change = StructureChange::from_kind(&event.kind);
        let tree_paths = structure_event_paths(
            &event.paths,
            structure_change.is_some(),
            gitignore_filter.as_deref(),
        );

        if relevant_paths.is_empty() && tree_paths.is_empty() {
            return;
        }

        log::trace!(
            "[Watcher:{}] FS event {:?}, paths={:?}, relevant={}",
            pid_log,
            event.kind,
            event.paths,
            !relevant_paths.is_empty()
        );

        if git_repo && !relevant_paths.is_empty() {
            if let Some(tx) = &scheduler_tx {
                send_signal(tx, ());
            }
        }
        for p in &relevant_paths {
            send_signal(&debounce_tx, p.clone());
        }

        if let Some(kind) = structure_change {
            for p in &tree_paths {
                send_signal(&tree_debounce_tx, TreeChangeMsg::Path(p.clone()));
                for msg in kind.maintenance_msgs(p).into_iter().flatten() {
                    send_signal(&maintenance_tx, msg);
                }
            }
        }
    }
}
