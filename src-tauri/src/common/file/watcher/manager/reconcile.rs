//! 挂载集合的声明式 reconcile 与资源释放（`unwatch` / `unwatch_project` / `stop_all`）。

use super::super::sink::WatcherEventSink;
use super::core::WatcherManager;
use super::tickets::revoke_ticket_if;
use crate::common::git::WorkspaceRef;
use std::sync::atomic::Ordering;
use std::sync::Arc;

impl WatcherManager {
    /// 释放某单元的全部资源（watcher 句柄 drop → debounce channel 关闭、停止信号置位）。
    ///
    /// **C1 起不再作废快照**：释放的语义是「没有 push 生产者」，不是「没有权威数据」。
    /// 残留快照的可信度由 `computed_at` 决定 —— 陈旧则读路径重算，与挂载状态无关。
    pub fn unwatch(&self, repo: &WorkspaceRef) {
        self.release_one(&repo.key());
        crate::common::file::services::invalidate_remote_ignored_cache(repo.project_id());
    }

    /// 项目被移除 / 路径变更时，释放该项目下**所有**单元的挂载，并作废其登记。
    ///
    /// **号段随条目一起回收**（`StatusStore::forget_project`）：项目不存在了，前端那两个槽位
    /// 也不会再被读。单元级的「切走视图」不走这里 —— 那条路径保留数据与号段
    /// （见 [`super::store`]）。
    pub fn unwatch_project(&self, project_id: &str) {
        let units: Vec<String> = self
            .watchers
            .lock()
            .map(|m| {
                m.keys()
                    .filter(|k| {
                        WorkspaceRef::parse_key(k).is_some_and(|(pid, _)| pid == project_id)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        for workspace in units {
            self.release_one(&workspace);
        }
        // 项目没了：数据与号段一起回收（单元级的「切走视图」不走这里）。
        if let Ok(mut store) = self.status_store.lock() {
            store.forget_project(project_id);
        }
        crate::common::file::services::invalidate_remote_ignored_cache(project_id);
    }

    /// **声明式 reconcile（唯一的挂载入口）**：把挂载集合收敛到 `keep`（可见集合），返回
    /// `(created, released)`。
    ///
    /// 语义（C4）：
    /// - `units` 里的单元**未挂载则挂载**。**幂等**：先判 [`Self::is_watched`] 再调
    ///   [`Self::watch`] —— 后者的重复注册分支是 WARN，诊断语义是「有人绕过了挂载入口」
    ///   （D-B 落地前正是它暴露了启动期双发起点）。调用方会**合法地**重申同一单元（前端集合
    ///   未变时的重申、激活态被改写成后端 canonical 形态后的一次重发），被合法路径撞上等于把
    ///   告警作废，因此幂等性必须在入口强制；
    /// - 已挂载但**不在 `keep` 里**的单元**释放**（[`Self::release_one`]，保留登记表数据 ——
    ///   「释放 ≠ 数据作废」，C1 语义）。
    ///
    /// **差集与挂载必须在同一个 `watch_lock` 临界区内完成**：先算差集再释放会在中间被并发挂载
    /// 插队，把「刚被别的调用点挂上」的单元误杀（R1.3 的实现要点）。
    ///
    /// **`keep` 是调用方的声明，不是 `units` 的投影**：远端单元（WSL / SSH，无 push 生产者）
    /// 从不挂载，但它们属于可见集合 —— 若把 `keep` 缩成 `units`，任何「远端单元在册」的声明
    /// 都会退化成「释放本地单元」。释放集合因此只与 `keep` 求差，与 `units` 无关。
    ///
    /// **不收敛的部分**：`keep` 之外的**未挂载**单元不产生任何动作（没有资源可释放）；
    /// `units` 的 setup 失败（`watch` 内部已记录告警）不计入 `created`，调用方据此退化为一次 pull。
    ///
    /// **临界区**：整批在 [`Self::watch_lock`] 内完成 —— 它保护两件事：`watch()` 的
    /// check-then-insert（同单元并发挂载不得建出两套监听），以及「差集 + 挂载 + 释放」的原子性。
    ///
    /// **阻塞**：内含 notify 递归注册（Linux 上同步遍历整树）与 fs 探测 ⇒ 调用方
    /// 必须在阻塞池内（`run_blocking` / `spawn_blocking`，红线 3）。
    #[must_use = "返回 (新建, 释放) 的 key；忽略它等于丢掉一次可观测的生命周期事件"]
    pub fn reconcile_mounted(
        &self,
        units: Vec<(WorkspaceRef, Arc<dyn WatcherEventSink>)>,
        keep: &[String],
    ) -> (Vec<String>, Vec<String>) {
        let total = units.len();
        let keep: std::collections::HashSet<&str> = keep.iter().map(String::as_str).collect();
        let _watch_guard = self.watch_lock.lock().unwrap_or_else(|e| e.into_inner());

        let mut created = Vec::new();
        for (repo, sink) in units {
            let key = repo.key();
            if self.is_watched(&repo) {
                // 重申挂载是空操作：不重建 watcher，也不动已落地的快照（worker 的产出可能刚到）。
                continue;
            }
            self.watch(repo, sink);
            // setup 失败不计入新建：调用方据此退化为一次 pull。
            if self.is_watched_key(&key) {
                created.push(key);
            }
        }

        // 离热释放：与挂载同临界区（见上）。`release_one` 只释放资源，登记表数据保留。
        let stale: Vec<String> = self
            .watched_units()
            .into_iter()
            .filter(|key| !keep.contains(key.as_str()))
            .collect();
        for key in &stale {
            self.release_one(key);
        }

        // R4.2：挂载集合可从日志读出 —— 批量命令在这里留**一条**记录（未新建的单元由更早那次
        // 调用的 `Started watching workspace` 记录体现，不去撑重复日志）。
        log::info!(
            "[Watcher] reconcile mounted {} units (new: {}, released: {})",
            total,
            created.len(),
            stale.len()
        );
        (created, stale)
    }

    /// 摘掉一个单元的挂载资源（`unwatch` / `unwatch_project` 的公共内核）。
    ///
    /// **只释放资源，不动登记表**（C1）：数据是否可信由 `computed_at` / `dirty` 决定，
    /// 与资源是否存在无关。号段同理不再需要「活得比数据久」的特殊处理 —— 它和数据同表、
    /// 同生命周期（只有容量淘汰与 `forget` 会动它）。
    ///
    /// **票号吊销与移除 handle 同临界区**（顺序契约，勿动）：晚到推送的凭证校验与快照写入
    /// 在同一临界区（见 [`store_push_snapshot`]）。吊销只针对**该挂载自己的票**
    /// （compare-and-remove）：并发「释放 + 重挂载」交错时，无条件删除会误杀新挂载刚签发的票
    /// （新挂载此后收不到任何数据，比漏杀一票隐蔽得多）。
    fn release_one(&self, workspace: &str) {
        let released = {
            let mut watchers = self
                .watchers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            watchers.remove(workspace)
        };
        if let Some(handle) = released {
            handle.stop_signal.store(true, Ordering::Relaxed);
            log::debug!("[Watcher] released workspace {workspace}");
            if let Some(ticket) = &handle.mount_ticket {
                revoke_ticket_if(&self.mount_tickets, &ticket.key, ticket.seq);
            }
        }
    }

    /// 该单元是否已挂载资源（区分「冷启动中」与「压根没挂 → 走 pull」两种 None）。
    #[must_use]
    pub fn is_watched(&self, repo: &WorkspaceRef) -> bool {
        self.is_watched_key(&repo.key())
    }

    /// 按 key 判挂载（[`Self::is_watched`] 的内核：`reconcile_mounted` 在 `watch()` **之后**
    /// 复查同一身份时已无处借 `WorkspaceRef` 了）。
    fn is_watched_key(&self, key: &str) -> bool {
        self.watchers.lock().is_ok_and(|m| m.contains_key(key))
    }

    /// 当前挂载中的单元 key 集合（测试观测口：可见集合契约的唯一可观测面）。
    #[must_use]
    pub fn watched_units(&self) -> Vec<String> {
        self.watchers
            .lock()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default()
    }

    /// Stop all active file watchers.
    pub fn stop_all(&self) {
        log::info!("[Watcher] Stopping all watchers...");
        let stopped: Vec<(String, String)> = if let Ok(mut watchers) = self.watchers.lock() {
            let units: Vec<(String, String)> = watchers
                .keys()
                .filter_map(|k| {
                    WorkspaceRef::parse_key(k).map(|(pid, _)| (k.clone(), pid.to_string()))
                })
                .collect();
            for (_unit, watcher) in watchers.drain() {
                watcher.stop_signal.store(true, Ordering::Relaxed);
            }
            units
        } else {
            Vec::new()
        };
        for (_unit, project_id) in stopped {
            crate::common::file::services::invalidate_remote_ignored_cache(&project_id);
        }
        // 票号一并清空：所有挂载已停止 ⇒ 在册票全部失效（晚到推送一律被拒）。
        // 与 release 的「票先死」同向；全停场景无「误杀新票」可能，直接 clear。
        self.mount_tickets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        log::info!("[Watcher] All watchers stopped");
    }
}
