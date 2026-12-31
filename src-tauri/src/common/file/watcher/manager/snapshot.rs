//! `WatcherManager` 的 status 登记表读写面：快照读、新鲜度判定、脏位与 pull 登记。

use super::super::gitignore::GitIgnoreFilter;
use super::core::WatcherManager;
use super::store::DirtyMask;
use crate::common::git::status_worker::{GitStatusSnapshot, RecomputeGate};
use crate::common::git::WorkspaceRef;
use std::sync::Arc;
use std::time::{Duration, Instant};

impl WatcherManager {
    /// 该单元的 git 语义忽略过滤器（S5：读目录层复用做读前剪枝 + ignored 标记；
    /// 非 git 单元 / 尚未挂载时为 None —— 读层退化为仅 .git 硬过滤）。
    #[must_use]
    pub fn gitignore_for(&self, repo: &WorkspaceRef) -> Option<Arc<GitIgnoreFilter>> {
        self.watchers
            .lock()
            .ok()?
            .get(&repo.key())?
            ._gitignore
            .clone()
    }

    /// 请求一次 git status 重算并**有界等待其落地**（返回时快照已反映本调用前
    /// 的全部写入）。
    ///
    /// **为什么必须有这个入口**：`snapshot()` 是状态读接口的唯一数据源，而 worker 只在
    /// 「被信号触发」时重算。任何不走 watcher 的写操作（discard / stage / commit 由 IPC
    /// 直接跑 git 命令改工作区）都不会自动 reflex 到 worker —— 快照于是停留在写前的状态，
    /// 读接口把它当成权威数据返回给前端，覆盖掉我们刚刚拿到的真实结果。
    /// 这正是「操作成功但列表要手动刷新才更新」的根因。
    ///
    /// **单元维度**：旧实现按 project_id 取 worker，于是在 worktree 里做完写操作，
    /// 戳的却是主仓的 worker —— 主仓 status 没变 → 闸门吞掉 → 什么也不会更新。
    ///
    /// 契约：调用方必须在 **git 写操作成功之后** 调用（worker 重算必须晚于写入）。
    ///
    /// **阻塞方法**：Condvar 等待原语 —— async 上下文必须经 `run_blocking` /
    /// `spawn_blocking` 调用（见 `git/commands/index.rs` 的 `wait_status_fresh`）。
    ///
    /// **等待而非仅投递信号的原因**：信号是异步的，写操作返回后前端立即刷新读到的
    /// 仍是写前快照（首刷旧值窗口）；等待重算落地后，读接口天然拿到写后数据
    /// （超时场景由快照事件推送最终收敛）。
    /// 非 git 单元 / 尚未挂载 / 超时 → `false`。
    #[must_use]
    pub fn poke_status_worker_and_wait(&self, repo: &WorkspaceRef, timeout: Duration) -> bool {
        let Some(handle) = self
            .watchers
            .lock()
            .ok()
            .and_then(|m| m.get(&repo.key()).and_then(|h| h.worker.as_ref().cloned()))
        else {
            return false;
        };
        handle.check_and_wait(timeout)
    }

    /// 该单元的权威 status 快照（读接口数据源，**同时更新 LRU 访问时刻**）。
    /// `None` = 登记表里没有该单元（从未算过 / 已被容量淘汰 / 刚被 `forget`）。
    ///
    /// **语义收紧（C1）**：`None` 与「是否挂载」无关。未挂载单元同样可以有权威快照 ——
    /// 是否值得相信由 `computed_at` / `dirty` 决定（见 [`Self::status_needs_recompute`]），
    /// 不再由资源状态推断。
    ///
    /// **调用方不得把 `None` 当作「无变更」** —— 那是「未知」，渲染成空列表等于伪造事实。
    #[must_use]
    pub fn snapshot(&self, repo: &WorkspaceRef) -> Option<Arc<GitStatusSnapshot>> {
        self.status_store
            .lock()
            .ok()?
            .read_snapshot(&repo.key(), Instant::now())
    }

    /// 该单元此刻是否**值得重算**（读路径的唯一判据，与是否挂载无关）。
    ///
    /// 三条任一成立：无条目 / 有脏位 / 超过 [`STALE_AFTER`]。
    #[must_use]
    pub fn status_needs_recompute(&self, repo: &WorkspaceRef) -> bool {
        self.status_store.lock().map_or(true, |store| {
            store.needs_recompute(&repo.key(), Instant::now())
        })
    }

    /// 该单元的重算许可（同一单元同时只有一轮重算在飞，后到者排队）。
    ///
    /// 拿到许可后调用方**必须**重新判 [`Self::status_needs_recompute`] —— 等到的这一轮
    /// 可能已把数据算新，此时再算一次纯属浪费。
    #[must_use]
    pub fn recompute_gate(&self) -> Arc<RecomputeGate> {
        Arc::clone(&self.recompute_gate)
    }

    /// 标记失效（事件 / 写后 / 重算失败的回滚用）。
    pub fn mark_status_dirty(&self, repo: &WorkspaceRef, mask: DirtyMask) {
        if let Ok(mut store) = self.status_store.lock() {
            store.mark_dirty(&repo.key(), mask);
        }
    }

    /// 取走脏位（重算开始）。返回值描述本轮要重算的维度，失败时交回
    /// [`Self::abort_status_recompute`]。
    #[must_use]
    pub fn begin_status_recompute(&self, repo: &WorkspaceRef) -> DirtyMask {
        self.status_store.lock().map_or_else(
            |_| DirtyMask::all(),
            |mut store| store.begin_recompute(&repo.key(), Instant::now()),
        )
    }

    /// 重算失败：把脏位并回去（失败 ≠ 数据新鲜），已有条目**不清空**。
    pub fn abort_status_recompute(&self, repo: &WorkspaceRef, mask: DirtyMask) {
        if let Ok(mut store) = self.status_store.lock() {
            store.abort_recompute(&repo.key(), mask);
        }
    }

    /// 登记一份 **pull 生产者**算出的快照（按需现算）。
    ///
    /// `computed_from` = 本轮计算**开始**的时刻。"晚到的旧结果不得覆盖更新的登记"这条
    /// 栅栏由它实现（取代旧实现里「按是否挂载」的守卫）：若算期间已有更新的快照落地，
    /// 本次结果作废并返回 `None`。
    ///
    /// 返回 `Some(已盖章快照)` = 已写入；`None` = 被更新的登记取代。
    #[must_use]
    pub fn record_pull(
        &self,
        mut snapshot: GitStatusSnapshot,
        computed_from: Instant,
    ) -> Option<Arc<GitStatusSnapshot>> {
        // 上限的唯一实现（与 worker 共用，禁止各写一份）。
        snapshot.enforce_entry_cap();
        let mut store = self
            .status_store
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        store.upsert_if_not_superseded(snapshot, computed_from, Instant::now())
    }
}
