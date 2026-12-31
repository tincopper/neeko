//! `WatcherManager::watch`：为单个 Workspace 组装 watcher、worker、scheduler、心跳与回调。

use super::super::debounce::{DebounceSender, ThrottleScheduler, TreeChangeDebounceSender};
use super::super::gitignore::GitIgnoreFilter;
use super::super::manifest::WatchManifest;
use super::super::registration::{spawn_maintenance_thread, WatchRegistration, MAX_WATCH_DIRS};
use super::super::sink::{WatcherEvent, WatcherEventSink};
use super::super::types::GitPerfSuggestionEvent;
use super::callbacks::build_notify_callback;
#[cfg(test)]
use super::core::TestWatchStream;
use super::core::WatcherManager;
use super::handle::WatcherHandle;
use super::tickets::{deliver_push, MountTicketGuard};
use crate::common::git::local::is_git_repo;
use crate::common::git::status_worker::GitStatusWorker;
use crate::common::git::WorkspaceRef;
#[cfg(test)]
use crate::platform::watch_backend::PlatformWatcher;
use crate::platform::watch_backend::{
    build_exclusion_paths, create_file_watcher, watch_backend, WatchBackend,
};
use notify::Config;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

impl WatcherManager {
    /// Start watching one repository workspace for file changes and maintain its snapshot.
    pub fn watch(&self, repo: WorkspaceRef, sink: Arc<dyn WatcherEventSink>) {
        let workspace = repo.key();
        let path = repo.root_pathbuf();
        // 入口不变量：同一单元只允许一套 watcher。重复注册会**翻倍投递事件**并再泄漏
        // 一套后台线程（实测：同项目被 watch 4 次 → 单次变更 emit 3 次）。
        // 「配置变更」不需要重建 watcher —— 它走 `WatchMaintenance::ReloadAll`。
        if let Ok(watchers) = self.watchers.lock() {
            if watchers.contains_key(&workspace) {
                log::warn!(
                    "[Watcher] workspace {} is already watched at {}, ignoring duplicate watch",
                    workspace,
                    path.display()
                );
                return;
            }
        }

        let sink_for_diff = Arc::clone(&sink);

        // 该单元先前若存在快照（切走过），**C1 起不再作废**：权威数据不和资源生命周期
        // 耦合。是否可信由登记表的 `computed_at` / `dirty` 判定，读路径据此重算
        // （旧实现把「无生产者」当成「无权威数据」，那是把资源状态泄漏进数据契约的入口）。

        // 非 git 单元：跳过所有 git 相关资源（worker / scheduler / heartbeat / git meta watcher），
        // 仅保留文件监听 + 文件树变更事件。避免对非 git 目录启动 git status worker 执行 git rev-parse 等命令。
        let git_repo = is_git_repo(&path);

        // 1. 创建 GitStatusWorker —— status 的 push 生产者（D1）。
        // 每次实质变化产出**完整 versioned 快照**：写共享注册表（invoke 读接口
        // 的数据源，D2 收编）+ 发 v2 事件整体通知（D3）。
        //
        // 写入凭证（`MountTicket`）**先于 worker 创建**签发：首个快照可能在本函数登记
        // handle 之前就到达，凭证必须在那之前已在册（见 `store_push_snapshot` 的闸门说明）。
        // 签发后**立刻 arm** `ticket_guard`：此后任何 setup 失败出口（watcher 创建失败 /
        // 锁中毒 / worker 线程创建 panic 的 unwind）都由 Drop 兜底吊销 —— 不靠每个出口记得回收。
        let (worker, scheduler, mount_ticket, mut ticket_guard) = if git_repo {
            let ticket = self.issue_ticket(&workspace);
            let guard = MountTicketGuard::arm(&self.mount_tickets, &ticket);
            let store_for_push = self.status_store.clone();
            let tickets_store = self.mount_tickets.clone();
            let ticket_for_cb = ticket.clone();
            let worker = GitStatusWorker::start(repo.clone(), move |snapshot| {
                // 凭证有效 → 盖章写入 + emit；失效（已释放 / 被重挂载取代）→ 丢弃且不 emit。
                // version 由登记表盖章后**再**推送：事件里的 version 必须与登记表里的一致，
                // 否则前端的乱序闸门会拿两套序号互比（见 `deliver_push`）。
                let _ = deliver_push(
                    &sink_for_diff,
                    &store_for_push,
                    &tickets_store,
                    &ticket_for_cb,
                    snapshot,
                );
            });

            // 2. 创建 ThrottleScheduler -- 合并 notify 事件，驱动 worker.check()
            let worker_clone = worker.clone();
            let scheduler = ThrottleScheduler::new(move || {
                worker_clone.check();
            });

            // 立即触发一次 git status 检查，获取初始状态（首个快照由 worker 线程异步产出）
            worker.check();

            // 挂载中止（下方任意 setup 失败出口）⇒ guard 未 commit，Drop 时吊销票号
            // （compare-and-remove，不误杀并发重挂载的新票）。
            (Some(worker), Some(scheduler), Some(ticket), Some(guard))
        } else {
            log::info!(
                "[Watcher] Skipping git status worker for non-git workspace {} at {}",
                workspace,
                path.display()
            );
            (None, None, None, None)
        };

        // 3. 创建 file-changed debounce sender
        let debounce = DebounceSender::new(repo.clone(), Arc::clone(&sink));

        // 3b. 创建 file-tree-changed debounce sender（专门处理 Create/Remove/Rename，
        // S2-1：收集变更路径的父目录集合，前端只重载命中桶）
        let tree_debounce = TreeChangeDebounceSender::new(repo.clone(), Arc::clone(&sink));

        // 4. 创建 notify watcher -- 递归监听 + 路径过滤
        // 从 scheduler 克隆 Sender 传给 notify 闭包（非 git 单元时为 None）
        let scheduler_tx = scheduler.as_ref().map(|s| s.sender());
        let debounce_tx_for_notify = debounce.tx.clone();
        let tree_debounce_tx = tree_debounce.tx.clone();
        let sink_for_watcher_error = Arc::clone(&sink);
        // git 语义忽略过滤器：编译该单元工作树的 .gitignore / .git/info/exclude 规则，
        // 与 git 自身行为一致（不再是硬编码目录名黑名单）。
        // 非 git 单元时为 None，不做 gitignore 过滤。
        let gitignore_filter = if git_repo {
            Some(GitIgnoreFilter::with_user_excludes(
                path.clone(),
                &(self.watcher_excludes_provider)(),
            ))
        } else {
            None
        };
        // W2：监听边界清单在**构造 watcher 之前**算出 —— 它的 `ignored_roots` 是 macOS
        // 物理排除集合，而排除必须在 `FSEventStreamStart` 之前设置。清单同时回传给注册层
        // （避免 `SelectiveRegistration` 后端重复遍历整棵树）。
        //
        // 只在会消费它的后端上计算：`RecursiveFilterOnly`（Windows）既不逐目录注册、
        // 也不做物理排除，多算一次全树遍历纯属浪费（且会改变 Windows 的挂载成本）。
        let manifest = if watch_backend() == WatchBackend::RecursiveFilterOnly {
            None
        } else {
            gitignore_filter
                .as_ref()
                .map(|filter| WatchManifest::compute(&path, Some(filter), MAX_WATCH_DIRS))
        };
        // 物理排除集合只在能真正排除的后端上计算（macOS）：其余后端（含 Linux
        // `SelectiveRegistration`）工厂会丢弃它，且 `build_exclusion_paths` 与整树遍历
        // 都无收益 —— 避免 Linux/Windows 上的无谓工作量。
        let exclusions = if watch_backend().can_exclude_subtrees() {
            manifest
                .as_ref()
                .map(|manifest| build_exclusion_paths(manifest.ignored_roots()))
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        // S2：filter 以 Option<Arc<..>> 共享给闭包（事件过滤 + 规则热重载）、
        // 注册维护线程、WatcherHandle —— 单一实例三方可见
        let gitignore_filter_for_notify: Option<Arc<GitIgnoreFilter>> =
            gitignore_filter.map(Arc::new);
        let gitignore_for_handle = gitignore_filter_for_notify.clone();
        // 注册维护通道：闭包（回调）只投递消息，独立线程执行 watch/unwatch
        let (maintenance_tx, maintenance_rx) =
            mpsc::channel::<super::super::registration::WatchMaintenance>();
        let maintenance_tx_for_closure = maintenance_tx.clone();
        // git 元数据：判定是否并入主 watcher（规则住在 git_meta_merge 模块，
        // 本函数只负责顺序与失败策略）。
        // 回滚开关在这里读**一次**（挂载期冻结）：`decide` 是纯判定函数，不读环境。
        let git_meta_decision = super::git_meta_merge::decide(
            &path,
            git_repo,
            &exclusions,
            watch_backend().can_exclude_subtrees(),
            super::git_meta_merge::merge_disabled_by_env(),
            &workspace,
        );
        let merge_git_meta = git_meta_decision.merge;
        // **单一构造点**：三条出口的语义（index/refs 只发调度信号、head 才 emit 事实）
        // 只在这里构造一次，再按 `merge` 分给**两条传输路径之一**：
        //   合并 → 塞进主回调；不合并（Linux 逐目录注册 / Windows 整树过滤）→ 独立流。
        // 两条传输共用同一份 `GitMetaCallbacks`，语义不可能分叉。
        let git_meta_callbacks = git_meta_decision.paths.as_ref().map(|paths| {
            super::git_meta_merge::build_callbacks(
                &workspace,
                &repo,
                paths,
                Arc::clone(&sink),
                scheduler.as_ref().map(|s| s.sender()),
            )
        });
        // 互斥分配：同一份回调只能给一条传输，否则同一事件会驱动两次重算、推两份快照。
        let (merged_git_meta, standalone_git_meta) = if merge_git_meta {
            log::info!(
                "[Watcher:{}] git meta merged into main watcher (single FSEvents stream)",
                workspace
            );
            (git_meta_callbacks, None)
        } else {
            (None, git_meta_callbacks)
        };
        // 测试模式要把它 `.take()` 进扇出器；生产模式只按值传给独立流。
        // 用遮蔽（shadowing）而不是 `mut`：生产构建里这个绑定永远不会被可变借用，
        // 无条件写 `mut` 会在 `cargo clippy --all-targets` 里报 `unused_mut`。
        #[cfg(test)]
        let mut standalone_git_meta = standalone_git_meta;

        let notify_callback = build_notify_callback(
            repo.clone(),
            sink_for_watcher_error,
            gitignore_filter_for_notify,
            maintenance_tx_for_closure,
            debounce_tx_for_notify,
            tree_debounce_tx,
            scheduler_tx,
            git_repo,
            merged_git_meta,
        );

        // 测试开关（生产恒 false）：不建 OS 流，并把**回调本体**交给测试，
        // 由测试主动投喂合成事件 —— 这样 `watch()` 的编排与状态机（幂等检查、
        // 快照作废、票号签发、handle 登记）全部照常执行，只有「内核投递」被替换。
        // 见 `no_real_fs` 字段与 [`TestWatchStream`]。
        #[cfg(test)]
        let notify_result = if self.no_real_fs.load(Ordering::Relaxed) {
            // 两条流的回调各就各位：`standalone_git_meta` 已被取走（`None`）说明本次挂载
            // 走的是合并路径，git 元数据事件由主回调自己分类；否则由扇出器转给独立流出口。
            if let Ok(mut slot) = self.test_event_sink.lock() {
                *slot = Some(TestWatchStream {
                    main: Box::new(notify_callback),
                    git_meta: standalone_git_meta.take(),
                });
            }
            Ok(PlatformWatcher::Noop)
        } else {
            create_file_watcher(notify_callback, Config::default(), &exclusions)
        };
        #[cfg(not(test))]
        let notify_result = create_file_watcher(notify_callback, Config::default(), &exclusions);

        let watcher = match notify_result {
            Ok(w) => w,
            Err(e) => {
                log::warn!("[Watcher] create error for {}: {}", path.display(), e);
                return;
            }
        };
        // Arc<Mutex> 包装：S2 注册维护线程需要 &mut 执行 watch/unwatch
        let watcher = Arc::new(std::sync::Mutex::new(watcher));

        // S2 注册：初始 watch + 结构维护通道（ignored 子树在注册层排除）
        let registration = Arc::new(std::sync::Mutex::new(WatchRegistration::default()));
        {
            let mut w = match watcher.lock() {
                Ok(watcher) => watcher,
                Err(e) => {
                    log::warn!(
                        "[Watcher:{}] watcher mutex poisoned during registration: {}",
                        workspace,
                        e
                    );
                    return;
                }
            };
            let mut reg = match registration.lock() {
                Ok(registration) => registration,
                Err(e) => {
                    log::warn!(
                        "[Watcher:{}] registration mutex poisoned during registration: {}",
                        workspace,
                        e
                    );
                    return;
                }
            };
            // MutexGuard 不实现 Watcher：显式解引用到内层 &mut PlatformWatcher
            reg.register_root(
                &mut *w,
                &path,
                gitignore_for_handle.as_deref(),
                manifest.as_ref(),
            );
        }
        spawn_maintenance_thread(
            // 只给 Weak：强所有者是下面的 WatcherHandle（见 maintenance.rs 的生命周期契约）
            Arc::downgrade(&watcher),
            path.clone(),
            gitignore_for_handle.clone(),
            Arc::clone(&registration),
            maintenance_rx,
        );

        log::info!(
            "[Watcher] Started watching workspace {} at {}",
            workspace,
            path.display()
        );

        // 4b. 创建 git 元数据 watcher -- 单独监听**该单元自己的** git 目录（HEAD / index / refs），
        // 绕过 git 忽略过滤（该过滤会丢弃 .git 内事件，导致 checkout 后 worker 无法感知
        // 分支变化、changes 列表残留旧分支数据）。
        //
        // 身份补全后不再需要「跨目录补挂别的单元」：linked worktree 的 HEAD/index 位于其
        // 私有 gitdir（`<common>/.git/worktrees/<name>/`），由**该单元自己的**这条 watcher
        // 监听（`resolve_git_meta_paths` 会读 `.git` 指针文件定位）。旧实现里那套
        // `resolve_worktree_roots` + `rearm_worktrees_if_needed` 的机制，存在的唯一前提就是
        // 「worktree 没有自己的资源」—— 前提消失，机制退役。
        //
        // 与合并路径**共用同一份回调**：`standalone_git_meta` 就是上面 `build_callbacks`
        // 的产物，这里只把它接到独立流上（下方 `capture_test_stream` 在测试模式下接的是
        // 同一条传输）—— 两条传输路径的语义不可能分叉。
        //
        // 测试模式（`without_real_fs`）不建真实 OS 流，改用 `TestWatchStream` 把
        // **两条流的回调都拿下**再按路径扇出，因此「非 macOS 上的独立流」也有合成入口。
        //
        // 不需要单独的「跳过真实流」判断：上面的 `standalone_git_meta.take()` 已经
        // 把它取空，本分支自然落 `_ => None`。早先写 `!skip_real_fs` 是双重判定，
        // 而它在那时已恒为真（take 发生在更早处）—— 读起来像活判据，实际是死条件。
        let head_watcher = match standalone_git_meta {
            Some(ctx) => super::git_meta_merge::into_standalone_stream(ctx, &workspace),
            // `None` 两种来源殊途同归：
            // - 合并路径已接管（或本就不是 git 单元）；
            // - 测试模式：回调已被扇出器取走，由它接管投递。
            None => None,
        };

        // 停止信号（供心跳线程使用）
        let stop = Arc::new(AtomicBool::new(false));

        // 5. 启动心跳线程：周期性主动触发一次 git status 检查
        // 作为 notify 在 Windows 下可能丢失事件时的兜底机制。
        // 非 git 单元跳过心跳线程（无 worker 可驱动）。
        let heartbeat = if git_repo {
            let heartbeat_worker = worker.clone();
            let heartbeat_stop = stop.clone();
            let heartbeat_unit = repo.thread_tag();
            Some(
                std::thread::Builder::new()
                    .name(format!("git-heartbeat-{heartbeat_unit}"))
                    .spawn(move || {
                        let mut tick: u32 = 0;
                        loop {
                            std::thread::sleep(Duration::from_secs(10));
                            if heartbeat_stop.load(Ordering::Relaxed) {
                                log::debug!("[Watcher] Heartbeat stopping for {}", heartbeat_unit);
                                break;
                            }
                            tick = (tick + 1) % 3;
                            if tick == 0 {
                                log::debug!("[Watcher] Heartbeat check for {}", heartbeat_unit);
                                if let Some(ref w) = heartbeat_worker {
                                    w.check();
                                }
                            }
                        }
                    })
                    .expect("Failed to spawn heartbeat thread"),
            )
        } else {
            None
        };

        // 6. 一次性性能引导检测（G7，公理 3「借力 git 本身的优化」）：大仓库且
        // fsmonitor/untracked cache 未启用时发一次建议事件（独立线程，同步桥安全；
        // 只提示不代改用户仓库配置）。仅 git 单元：与 worker/heartbeat 同款门控。
        if git_repo {
            let sink_for_perf = Arc::clone(&sink);
            let perf_unit = workspace.clone();
            let perf_project_id = repo.project_id().to_string();
            let perf_root = path;
            let perf_tag = repo.thread_tag();
            let _ = std::thread::Builder::new()
                .name(format!("git-perf-{perf_tag}"))
                .spawn(move || {
                    let suggestions = crate::common::git::perf::detect_perf_suggestions(&perf_root);
                    if suggestions.is_empty() {
                        return;
                    }
                    log::info!(
                        "[Watcher:{}] {} git perf suggestions",
                        perf_unit,
                        suggestions.len()
                    );
                    sink_for_perf.emit(WatcherEvent::PerfSuggestion(&GitPerfSuggestionEvent {
                        workspace_key: perf_unit,
                        project_id: perf_project_id,
                        suggestions,
                    }));
                });
        }

        if let Ok(mut watchers) = self.watchers.lock() {
            watchers.insert(
                workspace,
                WatcherHandle {
                    _watcher: Some(watcher),
                    _registration: registration,
                    _maintenance_tx: Some(maintenance_tx),
                    _scheduler: scheduler,
                    worker,
                    mount_ticket,
                    _head_watcher: head_watcher,
                    _debounce: debounce,
                    _tree_debounce: tree_debounce,
                    _gitignore: gitignore_for_handle,
                    stop_signal: stop,
                    _heartbeat: heartbeat,
                },
            );
            // 套数计数在 insert 成功处自增（一套完整资源真正落地）
            #[cfg(test)]
            self.watcher_set_creations.fetch_add(1, Ordering::Relaxed);
            // 挂载成立：凭证转交 handle（Drop 不再吊销；释放路径见 `release_one`）。
            // 锁中毒走到不了这里 ⇒ guard 保持未 commit，函数退出时兜底吊销。
            if let Some(guard) = ticket_guard.as_mut() {
                guard.commit();
            }
        }
    }
}
