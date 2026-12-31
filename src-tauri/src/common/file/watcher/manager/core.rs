//! `WatcherManager` 编排：为每个**Workspace**挂载文件监听，计算 git status 快照。
//!
//! 身份维度（本次结构性变更的核心）：资源与快照的键是 [`WorkspaceRef::key`]，不是 project_id。
//! 一个 project 在 git 语义下承载 `1 + N` 个Workspace（主仓 + linked worktree，各自的
//! HEAD / index / workdir 全都独立），只以 project_id 为身份时，worktree 视图既没有权威
//! 生产者（列表不更新）、又与主仓共用一个槽（串 main 内容）。
//!
//! **C1 起：资源生命周期不再决定数据可见性。** 登记表（[`super::store::StatusStore`]）
//! 保存每单元的快照 + `computed_at` + `dirty`，读路径只问登记表（脏/陈旧/缺失 ⇒ 重算，
//! 否则返回），**不问是否挂载** —— 「未挂载」不再是「无权威数据」的同义词。
//! 挂载语义因此退化为「谁有 push 生产者」，它只影响新鲜度的延迟，不影响可观测性。
//!
//! **C2 起：可见集合里的每个单元都可以同时挂载**（用户决策 D-B 已反转 —— 见
//! `git-domain.md §12` 的反转记录）。挂载一个单元**不释放**任何其它单元，因此「A/B 互踢」
//! 在结构上不可能：没有互斥槽位可抢。稀缺性只允许落在**调度顺序**上（先算谁、算多勤，
//! C3 的调度器），不得落在「能不能被观测」上（红线 16）。
//!
//! **C4 起：释放由「可见集合」声明，而不是由「挂了别人」触发**。
//! [`WatcherManager::reconcile_mounted`] 在一次临界区内完成「挂载声明集合 + 释放声明外的
//! 已挂载单元」，这是「会话内访问过的每个单元永久占一套 watcher」那个无界缺口的收口点；
//! 它仍不是互斥 —— 声明式真值的差集与挂载同批发生，不是「挂一个就踢一个」的竞争。
//! 另有一条释放路径是**单元消失**（[`WatcherManager::unwatch`] /
//! [`WatcherManager::unwatch_project`]）。两条路径都保留登记表数据（C1）。
//!
//! 本模块只保留 `WatcherManager` 状态与测试观测口；挂载编排见 `watch`、声明式 reconcile 见
//! `reconcile`、快照读写见 `snapshot`、凭证与 push 写入闸门见 `tickets`。

#[cfg(test)]
use super::super::git_meta::dispatch_git_meta_event;
#[cfg(test)]
use super::super::sink::WatcherEventSink;
#[cfg(test)]
use super::callbacks::GitMetaCallbacks;
use super::handle::WatcherHandle;
use super::store::StatusStore;
pub(crate) use super::tickets::MountTicket;
#[cfg(test)]
use super::tickets::{deliver_push, revoke_ticket_if};
#[cfg(test)]
use crate::common::git::status_worker::GitStatusSnapshot;
use crate::common::git::status_worker::RecomputeGate;
use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// 测试模式下的回调投喂口类型（`no_real_fs` 用）。
///
/// 与 `build_notify_callback` 的返回同形 —— 测试拿到它就能主动投喂合成
/// `notify::Event`，从而验证「事件到达后如何处理」，**不必建真实 FSEvents 流**。
/// 生产代码从不读它（`#[cfg(test)]` 门控）。
#[cfg(test)]
pub type TestEventSink = Box<dyn FnMut(Result<notify::Event, notify::Error>) + Send>;

/// `without_real_fs()` 模式下替代「真实 OS 流」的**合成扇出器**。
///
/// # 为什么必须是扇出而不是单条回调
///
/// 生产结构里 git 元数据有**两条互斥的传输路径**：
/// - 合并（macOS 递归后端）→ 事件进主回调，在 `build_notify_callback` 里被分类；
/// - 独立流（Linux 逐目录注册 / Windows 整树过滤）→ 事件进 `git_meta` 自己的回调。
///
/// 哪条生效由 `git_meta_merge::decide`（平台能力位）决定，**在测试里不可选**。
/// 早先的测试模式只交出主回调，非 macOS 上便两条路径皆无 —— 合并没发生
/// （`merge == false`），独立流又被跳过，`.git/refs/**` 事件落进 `is_hard_noise_path`
/// 被丢弃，而用例仍以为在验证生产链路（本地 macOS 绿、Linux/Windows 红）。
///
/// 现在按「事件路径该归谁」扇出：落在本单元 git 元数据范围内的归 git-meta 出口，
/// 其余归主回调。测试因此不必知道平台走了哪条 —— 它拨的就是该平台的真实扇出点。
#[cfg(test)]
pub struct TestWatchStream {
    /// 主 watcher 回调（内容 / 结构事件；合并路径下也携带 git-meta 分类）。
    pub(super) main: TestEventSink,
    /// 独立流路径的 git 元数据回调。`None` = 本次挂载走的是合并路径。
    pub(super) git_meta: Option<GitMetaCallbacks>,
}

#[cfg(test)]
impl TestWatchStream {
    /// 投喂一条内核事件 —— 与内核**无关**，只验证「事件到达后如何处理」。
    ///
    /// 两条判据都复用生产的单一事实源，不重写：
    /// - 路由/前缀：`GitMetaPaths::touches`；
    /// - 分类与三出口：`dispatch_git_meta_event`（spec 登记的**唯一分发实现**）。
    pub(super) fn feed(&mut self, result: Result<notify::Event, notify::Error>) {
        let event = match result {
            Ok(event) => event,
            // 错误事件只能来自内核；合成模式不产生，语义上属于主流错误出口
            // （与生产中独立流只认路径、不消费 error 的形态一致）。
            Err(e) => return (self.main)(Err(e)),
        };
        if let Some(ctx) = self.git_meta.as_mut() {
            if ctx.paths.touches(&event.paths) {
                dispatch_git_meta_event(
                    &event.paths,
                    &ctx.paths,
                    &mut ctx.on_index_changed,
                    &mut ctx.on_head_changed,
                    &mut ctx.on_refs_changed,
                );
                // 独立流不订阅工作区：git 元数据路径到此为止，不再进主回调。
                return;
            }
        }
        (self.main)(Ok(event));
    }
}

/// 用户级 watcher 排除（`watcherExclude`）模式提供者。
///
/// 组合根注入：watcher 域不感知配置文件路径（配置路径的唯一事实源在 `StorageManager`），
/// 也不在底层模块里做全局 IO。每次挂载调用一次（用户排除在挂载期冻结）。
pub type WatcherExcludesProvider = Arc<dyn Fn() -> Vec<String> + Send + Sync>;

/// Manages file-system watchers per repository workspace (main repo or one linked worktree).
///
/// Each mounted workspace gets a dedicated watcher thread that monitors file changes,
/// computes authoritative git status snapshots, and emits them to the frontend.
#[derive(Clone)]
pub struct WatcherManager {
    /// Map of `WorkspaceRef::key()` to active watcher handles.
    pub(super) watchers: Arc<Mutex<HashMap<String, WatcherHandle>>>,
    /// G2 单一权威化 + C1 新鲜度：每单元的**权威快照 + `computed_at` + `dirty` + 号段**。
    ///
    /// 三张表合成一个临界区（见 [`super::store`]）：push 生产者（挂载中的 worker）与
    /// pull 生产者（按需现算）写同一张表、共用同一套 version 单调语义。
    ///
    /// **这里的条目不再随挂载释放而作废** —— 「未挂载」只是「没有 push 生产者」，不是
    /// 「没有权威数据」。旧实现把两者等同（`释放 ⇒ 删槽位`），于是读路径只能拿「是否挂载」
    /// 当新鲜度代理，非激活单元永远读不到可信数据。
    pub(super) status_store: Arc<Mutex<StatusStore>>,
    /// 每单元的重算单飞闸门（同一单元同时只有一轮重算在飞）。见 [`RecomputeGate`]。
    pub(super) recompute_gate: Arc<RecomputeGate>,
    /// 挂载票号登记表（类型化写入凭证 [`MountTicket`] 的在册记录）：单元 key → 当前有效票号。
    ///
    /// 为什么需要（C2 已复核，**保留**：父任务删除台账 D3 的前提是「释放不再存在」，但
    /// [`Self::unwatch`] 仍在）：push 生产者（worker 线程）的生命周期比挂载长半拍 —— 释放后
    /// 仍在飞的回调若无人校验，会把已作废的槽位重新填上「权威数据」（2026-10 CI 竞态的
    /// 确定性回归：`push_after_release_with_stale_ticket_is_rejected`）。写权的载体由此从
    /// 隐式（持有 `Arc` 克隆就能写 = 进程级有效）收紧为显式（持有效票 = 挂载级有效）：
    /// `watch()` 在创建 worker **之前**签发，`release_one` / 挂载中止使其失效，
    /// [`store_push_snapshot`] 在写入临界区内校验。Pull（未挂载单元的现算）不经此闸门
    /// —— 它是显式同步调用，调用方自带写入意图。
    pub(super) mount_tickets: Arc<Mutex<HashMap<String, u64>>>,
    /// 票号发号器（全局单调递增）：票号只需唯一，校验按单元 key 查登记表比对。
    pub(super) ticket_serial: Arc<AtomicU64>,
    /// [`Self::watch`] 的 **check-then-insert 原子性**（唯一职责，C2 起）。
    ///
    /// 旧实现里它还负责「释放除目标外的全部挂载 + 挂载目标」成对原子的保证，那件事随排他
    /// 挂载一起被删除（挂载别人不再释放任何人）。保留它是为了**同单元并发挂载**：`watch()`
    /// 的「已注册则告警返回」与末尾的 `insert` 不在同一个临界区，两个并发调用会各建一套监听
    /// （事件翻倍 + 线程泄漏，`concurrency-guidelines.md` 契约 3）。
    ///
    /// 把这把锁一并删掉会重新打开那个竞态 —— 所以它**不是**排他挂载的残留。
    pub(super) watch_lock: Arc<Mutex<()>>,
    /// 用户级 watcher 排除模式提供者（D2）；默认空 = 只 gitignore + 硬噪声。
    pub(super) watcher_excludes_provider: WatcherExcludesProvider,
    /// 测试开关：为真时不建真实 OS 流，改用 `PlatformWatcher::Noop`。
    ///
    /// **生产恒为 false**（`new()` 处初始化），`watch()` 的编排与状态机
    /// （幂等检查、快照作废、票号签发、handle 登记）在两种模式下**完全相同**，
    /// 只有「建流」这一步被替换。这使「快照槽位隔离 / 号段单调 / 票号吊销」
    /// 这类纯状态机断言不必付出 FSEvents 的代价（27 条并发流 → fseventsd 95%+）。
    ///
    /// 需要验证「事件确实到达」的用例仍走真实路径（C 层，见 `lifecycle_tests`）。
    #[cfg(test)]
    pub(super) no_real_fs: Arc<std::sync::atomic::AtomicBool>,
    /// 测试模式下的合成事件扇出器（见 `no_real_fs` 与 [`TestWatchStream`]）。
    #[cfg(test)]
    pub(super) test_event_sink: Arc<Mutex<Option<TestWatchStream>>>,
    /// 已创建的 watcher 套数（幂等契约观测口，见 `lifecycle_tests.rs`）：
    /// 已创建的 watcher 套数（幂等契约观测口，见 `lifecycle_tests.rs`）：
    /// 「重复 watch 只建一套」用创建计数断言，不用事件批次计数 —— 单次写入的
    /// 多个 FS 事件在负载下可跨 debounce 窗口分多批投递（合法生产行为），
    /// 批次 == 1 的断言在高负载 CI 上会误报。
    #[cfg(test)]
    pub(super) watcher_set_creations: Arc<AtomicUsize>,
}

impl Default for WatcherManager {
    fn default() -> Self {
        Self::new()
    }
}

impl WatcherManager {
    /// Create a new empty `WatcherManager`.
    #[must_use]
    pub fn new() -> Self {
        Self {
            watchers: Arc::new(Mutex::new(HashMap::new())),
            status_store: Arc::new(Mutex::new(StatusStore::new())),
            recompute_gate: Arc::new(RecomputeGate::new()),
            mount_tickets: Arc::new(Mutex::new(HashMap::new())),
            ticket_serial: Arc::new(AtomicU64::default()),
            watch_lock: Arc::new(Mutex::new(())),
            watcher_excludes_provider: Arc::new(Vec::new),
            #[cfg(test)]
            no_real_fs: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            #[cfg(test)]
            test_event_sink: Arc::new(Mutex::new(None)),
            #[cfg(test)]
            watcher_set_creations: Arc::new(AtomicUsize::default()),
        }
    }

    /// **测试专用**：取走该 manager 最近一次 `watch()` 组装的合成事件扇出器。
    ///
    /// 只在 `without_real_fs()` 模式下有值（见 `no_real_fs` 字段与 [`TestWatchStream`]）。
    #[cfg(test)]
    pub(super) fn take_test_event_sink(&self) -> Option<TestWatchStream> {
        self.test_event_sink.lock().ok()?.take()
    }

    /// **测试专用**：关闭真实 OS 流（改用 `PlatformWatcher::Noop`）。
    ///
    /// 见 `no_real_fs` 字段说明。供断言对象是「本仓状态机 / 编排」的用例使用 ——
    /// 它们断言的是 `Mutex<HashMap>` 里的状态与端口投递，不需要内核投递。
    /// 跨域夹具（`common::testing`）通过 [`crate::AppStateWrapper`] 的测试态构造器
    /// 注入，因此可见度为 `pub(crate)`。
    #[cfg(test)]
    pub(crate) fn without_real_fs(self) -> Self {
        self.no_real_fs
            .store(true, std::sync::atomic::Ordering::Relaxed);
        self
    }

    /// 注入用户级排除模式提供者（组合根用，见 `AppStateWrapper::new_with_library_store`）。
    /// 读层兜底构造过滤器时用 [`Self::watcher_excludes`] 取同一份来源。
    #[must_use]
    pub fn with_watcher_excludes<F>(mut self, provider: F) -> Self
    where
        F: Fn() -> Vec<String> + Send + Sync + 'static,
    {
        self.watcher_excludes_provider = Arc::new(provider);
        self
    }

    /// 当前用户级排除模式快照（读层 `resolve_gitignore_filter` 构造兜底过滤器用）。
    #[must_use]
    pub fn watcher_excludes(&self) -> Vec<String> {
        (self.watcher_excludes_provider)()
    }

    /// 已创建的 watcher 套数（`#[cfg(test)]` 观测口：直接测量「重复 watch 是否被
    /// 入口护栏拦截」—— map 尺寸测不出来，因为重复 insert 会覆盖旧 handle）。
    #[cfg(test)]
    pub(crate) fn watcher_set_creations(&self) -> usize {
        self.watcher_set_creations.load(Ordering::Relaxed)
    }

    /// 测试观测口：走与 `release_one` **同一条**票号吊销路径（`revoke_ticket_if`）。
    ///
    /// 为什么要暴露它：`release_one` 里「取出 handle」与「吊销票」之间有一段窗口，
    /// 真实并发下新挂载可能在这段窗口内完成并签发新票。用完整 `unwatch` → `watch`
    /// 序列无法构造这个中间态（删除落点永远是旧票），两条策略也就无法区分。
    #[cfg(test)]
    pub(crate) fn revoke_dead_mount_for_test(&self, ticket: &MountTicket) {
        revoke_ticket_if(&self.mount_tickets, &ticket.key, ticket.seq);
    }

    /// 测试观测口：当前在册的挂载票（未挂载 / 已释放 → `None`）。
    #[cfg(test)]
    pub(crate) fn current_ticket(&self, workspace: &str) -> Option<MountTicket> {
        self.mount_tickets
            .lock()
            .ok()?
            .get(workspace)
            .map(|seq| MountTicket {
                key: workspace.to_string(),
                seq: *seq,
            })
    }

    /// 测试观测口：以给定票号走完整的 Push 投递（与 worker 回调**同一条**
    /// [`deliver_push`]）—— 「写入 + emit 的取舍」因此可被确定性断言，不依赖线程时序。
    /// 返回 `None` = 凭证已失效（拒绝写入且未 emit）。
    #[cfg(test)]
    pub(crate) fn deliver_push_with_ticket(
        &self,
        sink: Arc<dyn WatcherEventSink>,
        ticket: &MountTicket,
        snapshot: GitStatusSnapshot,
    ) -> Option<Arc<GitStatusSnapshot>> {
        deliver_push(
            &sink,
            &self.status_store,
            &self.mount_tickets,
            ticket,
            snapshot,
        )
    }
}
