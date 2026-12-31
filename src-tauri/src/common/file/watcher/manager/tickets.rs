//! 挂载写入凭证（`MountTicket`）与 Push 快照写入闸门。
//!
//! 凭证把 worker 推送的写权从「持有 `Arc` 克隆即可写」收紧为「持有效挂载票才可写」：
//! 签发（[`WatcherManager::issue_ticket`]）、吊销（[`revoke_ticket_if`] / [`MountTicketGuard`]）
//! 与写入校验（[`store_push_snapshot`] / [`deliver_push`]）都归本模块。

use super::super::sink::{WatcherEvent, WatcherEventSink};
use super::core::WatcherManager;
use super::store::StatusStore;
use crate::common::git::status_worker::GitStatusSnapshot;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Instant;

impl WatcherManager {
    /// 签发票号：登记 `workspace → seq` 并使它成为该单元**唯一有效**的写入凭证
    /// （后签发的票自然使先前的失效，见 [`store_push_snapshot`] 的比对语义）。
    ///
    /// 调用时机是硬契约：必须在 `GitStatusWorker` 创建**之前** —— 首个快照可能先于
    /// handle 登记到达，凭证必须在那之前已在册。
    pub(super) fn issue_ticket(&self, workspace: &str) -> MountTicket {
        let seq = self.ticket_serial.fetch_add(1, Ordering::Relaxed) + 1;
        self.mount_tickets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(workspace.to_string(), seq);
        MountTicket {
            key: workspace.to_string(),
            seq,
        }
    }
}

/// 一次挂载的**写入凭证**（类型化票号）。
///
/// 写权的载体：worker 的推送回调（Push）活在 `watch()` 栈之外，释放单元后仍会触发 ——
/// 晚到的推送若无人校验，会把已作废的槽位重新填上「权威数据」（2026-10 CI 竞态的确定性
/// 回归：`push_after_release_with_stale_ticket_is_rejected`）。凭证把写权从隐式
/// （持有 `Arc` 克隆就能写 = 进程级有效）收紧为显式且可失效（= 挂载级有效）：
/// - 只能由 [`WatcherManager::issue_ticket`] 构造（字段私有，全仓无第二签发方）；
/// - `release_one` / 挂载中止使其失效；[`store_push_snapshot`] 在写入临界区内校验。
///
/// 为什么带 `key`：票是**单元专属**的 —— 校验按 key 查登记表比对 seq，一张票不能给
/// 别的单元写数据（`store_push_snapshot` 以 `debug_assert` 钉住票与快照同单元）。
#[derive(Clone, Debug)]
pub(crate) struct MountTicket {
    pub(crate) key: String,
    pub(crate) seq: u64,
}

/// 挂载凭证的作用域守卫：`watch()` 的 setup 失败出口（watcher 创建失败 / 锁中毒）必须
/// 使票号失效 —— 由 Drop 兜底，不靠「每个出口记得回收」。
///
/// 只在挂载成立（handle 已登记）时 [`commit`](Self::commit)：此后凭证归该挂载所有，
/// 生命周期转由 `release_one`（经 `WatcherHandle::mount_ticket`）管理。
pub(super) struct MountTicketGuard {
    tickets: Arc<Mutex<HashMap<String, u64>>>,
    key: String,
    seq: u64,
    committed: bool,
}

impl MountTicketGuard {
    pub(super) fn arm(tickets: &Arc<Mutex<HashMap<String, u64>>>, ticket: &MountTicket) -> Self {
        Self {
            tickets: Arc::clone(tickets),
            key: ticket.key.clone(),
            seq: ticket.seq,
            committed: false,
        }
    }

    /// 挂载成立：凭证转交 handle，守卫退役（Drop 不再吊销）。
    pub(super) const fn commit(&mut self) {
        self.committed = true;
    }
}

impl Drop for MountTicketGuard {
    fn drop(&mut self) {
        if !self.committed {
            revoke_ticket_if(&self.tickets, &self.key, self.seq);
        }
    }
}

/// 吊销「在册且 seq 匹配」的票号（compare-and-remove）。
///
/// 为什么不是无条件 `remove`：并发「释放 + 重挂载」交错时，无条件删除会把新挂载刚签发的
/// 票一起杀掉 —— 新挂载此后收不到任何数据（worker 推一次被拒一次），比漏杀一票隐蔽得多。
pub(super) fn revoke_ticket_if(tickets: &Arc<Mutex<HashMap<String, u64>>>, key: &str, seq: u64) {
    let mut tickets = tickets
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if tickets.get(key) == Some(&seq) {
        tickets.remove(key);
    }
}

/// 快照登记内核：号段推进 + `version` 盖章 + 插槽。**调用方必须已持有 `store` 锁**
/// （签名强制「闸门/守卫 + 取号 + 插入同临界区」的原子性契约 —— 分成多次持锁时，并发
/// 生产者能交错出「取小号却后插入」，槽位回退到旧数据而号段已前进，前端无从察觉）。
///
/// 号段取自 `version_floors` 而非槽位里那份快照：槽位数据会随挂载释放作废，号段不能跟着退。
/// 若只看槽位，「切走 → 释放 → 切回」后第一份快照永远从 1 起号，而前端槽位里可能还留着
/// 切走前的 3，`version <= prev` 会把这份**更新**的数据判成旧的丢掉（2026-09-29 真 app 手测
/// 日志里 13 次推送全是 v1 即此形态）。
///
/// 为什么版本号不能由生产者自带：同一个槽位有两种生产者（push = 挂载中的 worker 线程，
/// pull = 未挂载单元的现算）。worker 的计数器活在线程里、从 1 起算，pull 的计数器活在
/// 注册表里 —— 两套序号交错必然出现平手或回退，而前端按 version 做单元内乱序闸门
/// （`version <= prev` 直接丢弃）。被丢弃的那一次正是「数据已经新了、界面还留着旧的」。
///
/// 因此：**寻址与竞态只看注册表**，生产者的差别只影响新鲜度与闸门（见两个调用入口）。
/// `snapshot.version` 在此被覆盖，生产者传什么都不作数（保留字段只为让 worker 自身的
/// 迭代测试可断言）。
///
/// **锁纪律**（改动前必读）：嵌套锁序固定为 `store → tickets`。全仓不存在反向嵌套
/// （`release_one` / `watch` / `poke_status_worker_and_wait` 对 watchers 与 store 都是先释放
/// 再取的另一把，`watch_lock` 只在最外层），因此无死锁环。
/// 新增代码不得引入 `tickets → store` 的持锁嵌套。
///
/// **锁中毒不中止**：登记路径的锁一律按本文件既有策略恢复
/// （`unwrap_or_else(PoisonError::into_inner)`）。快照登记是「读接口的数据源」，
/// 一次中毒（任一持锁线程 panic）若让登记失败，轻则读命令拿不到数据、重则把整条命令
/// 升级成进程 abort —— 本应用的底线是不闪退，登记失败必须退化成可用状态。
/// Push 登记（挂载中 worker 的产出）：**凭证闸门**与写入在同一 `store` 临界区内。
///
/// 返回 `None` = 票号已失效（该次挂载已被释放 / 已被重挂载取代）——调用方必须丢弃写入
/// 且不得 emit：晚到推送把已作废槽位重新填上「权威数据」正是 2026-10 CI 竞态的形态
/// （确定性回归：`push_after_release_with_stale_ticket_is_rejected`）。
///
/// 为什么闸门是票号而不是 `watchers.contains_key`：
/// 1. `watch()` 在创建 worker 前签发票号、在 watcher 建好后才登记 handle —— 冷启动首个
///    快照**合法地**先于 handle 登记到达，按挂载状态拒写会静默丢掉它（且 worker 的变化
///    闸门不会补发）；
/// 2. 「释放 → 重挂载」后旧 worker 的晚到推送会被 `contains_key` 放行（新挂载在册），
///    拿到更大 version 覆盖新数据 —— 比亡羊补牢更隐蔽的变体，票号一并拒掉；
/// 3. 闸门与插入同临界区，且 `release_one` **先吊销票** —— 两件事共同排除
///    「校验通过 → 释放发生 → 晚到插入复活数据」的窗口。
fn store_push_snapshot(
    store: &Arc<Mutex<StatusStore>>,
    tickets: &Arc<Mutex<HashMap<String, u64>>>,
    ticket: &MountTicket,
    snapshot: GitStatusSnapshot,
) -> Option<Arc<GitStatusSnapshot>> {
    let key = snapshot.workspace_key.clone();
    debug_assert_eq!(ticket.key, key, "票是单元专属的，必须与快照同单元");
    let mut store = store
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let current = tickets
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .get(&key)
        .copied();
    if current != Some(ticket.seq) {
        return None;
    }
    Some(store.upsert_push(snapshot, Instant::now()))
}

/// Push 投递的完整决策（worker 回调与确定性测试**共用同一实现**）：
/// 凭证有效 → 盖章写入 + emit；失效 → 丢弃写入且 **不 emit**（禁止陈旧事件复活已释放单元）。
/// 返回 `Some(已盖章快照)` = 已写入并已 emit。
pub(super) fn deliver_push(
    sink: &Arc<dyn WatcherEventSink>,
    store: &Arc<Mutex<StatusStore>>,
    tickets: &Arc<Mutex<HashMap<String, u64>>>,
    ticket: &MountTicket,
    snapshot: GitStatusSnapshot,
) -> Option<Arc<GitStatusSnapshot>> {
    let Some(stamped) = store_push_snapshot(store, tickets, ticket, snapshot) else {
        log::debug!(
            "[Watcher] dropped late push for released workspace {}",
            ticket.key
        );
        return None;
    };
    sink.emit(WatcherEvent::StatusSnapshot(&stamped));
    Some(stamped)
}
