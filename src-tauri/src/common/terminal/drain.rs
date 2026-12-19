//! Per-session bounded output queue with credit-style wake protocol.
//!
//! 任务背景（08-25-terminal-memory-governance）：终端输出旧链路逐条 JSON emit，
//! 前端 writeBuffer 无界积压。本模块是"信用制拉取"协议的 Rust 半场：
//!
//! - 生产端（PTY/SSH reader）`push`：写入有界缓冲；饱和时拒收（泵暂停读 =
//!   OS 层背压）；每次成功 push 确保"至多一个唤醒在飞"；
//! - 消费端（`terminal_drain` 命令）`take_and_rearm`：取走全部积压并复位
//!   唤醒标志；若取走期间生产者又插入了数据（竞态窗口），立即补发唤醒，
//!   保证唤醒永不丢失。
//! - 挂起消费（`terminal_drain_wait` 命令）`wait_drain`：Notify 与
//!   wake_in_flight 双轨并行，取到非空后自复位唤醒标志，保证门闸满早退
//!   路径下后续 push 的 notify 不被吞。
//!
//! 唤醒事件本身零载荷，仅是 "可能有数据" 的 hint；正确性以 drain-to-empty
//! 为准（design.md §6 权衡 4）。
//!
//! **可见性只调时延，不动字节完整性**（任务 `12-19-terminal-hidden-lossless-drain`）：隐藏会话
//! （tab 开着但未显示）的 xterm 仍在，输出一个字节都不能丢 —— TUI 只做差量重绘，缺口会让屏幕
//! 与它的模型永久错位。所以隐藏不是「暂停」，而是多路等待按 [`BACKGROUND_FLUSH_DELAY`] /
//! [`BACKGROUND_FLUSH_BYTES`] 批量放行：字节不丢，只是不必来一帧送一次。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::time::Instant;

/// 默认缓冲容量：大于泵 `max_buffer`(256KB)，数学上排除"单批即超限"死锁
/// （design.md §2.2 / §3）。
pub(crate) const DRAIN_BUFFER_CAPACITY: usize = 512 * 1024;

/// 分离态（关掉 tab 后台运行）保留的**尾部**字节数。
///
/// 分离后没有消费者：照常背压会把 PTY 写入堵死 → 后台的 agent 冻在那里。所以分离态
/// 永远接收、丢**最旧**的字节，只留尾部 —— 重新接回来时至少能看到最近的输出。
pub(crate) const DETACHED_TAIL_CAPACITY: usize = 256 * 1024;

/// 隐藏会话的时延预算：缓冲里最旧的字节攒够这么久就放行。
///
/// 任一隐藏会话到期即**整批**放行（见 [`wait_drain_multi`]）：放行后它们同时清空、下一轮起点
/// 对齐，返回次数收敛到约 1/预算，而不是每个会话各自到期各触发一次。
pub(crate) const BACKGROUND_FLUSH_DELAY: Duration = Duration::from_millis(500);

/// 隐藏会话的体量阈值：攒够这么多字节立即放行，大量输出不被预算限速。
///
/// 远小于 [`DRAIN_BUFFER_CAPACITY`]，隐藏会话不会因为预算触发泵背压。
pub(crate) const BACKGROUND_FLUSH_BYTES: usize = 64 * 1024;

/// 多路复用 long-poll 的全局唤醒源（T8）：任何会话 push / close 都唤醒等待者，
/// 等待者自行扫描请求集合里的各个 drain。`notify_one` 存 permit 闭合「扫描后、
/// await 前」的丢唤醒窗口（单前端消费者场景）。
pub(crate) static MULTIPLEX_NOTIFY: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// 前端请求集变更（新增/恢复会话、解除背压）触发的 wake 代数：与普通 push 唤醒区分，
/// 让挂起的 `wait_drain_multi` 立即以空结果返回，前端据此用最新集合重启请求。
static MULTIPLEX_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 唤醒多路复用等待者：notify_waiters 覆盖当前已注册 waiter，notify_one 存 permit 防
/// 「扫描后、await 前」的竞态；多 waiter（测试并行）也不会互相吞唤醒。
fn wake_multiplex() {
    MULTIPLEX_NOTIFY.notify_waiters();
    MULTIPLEX_NOTIFY.notify_one();
}

#[derive(Default)]
pub(crate) struct DrainBuffer {
    data: Vec<u8>,
    max_capacity: usize,
    /// 缓冲从空变非空的时刻（隐藏会话时延预算的起点）；缓冲为空时是 `None`。
    ///
    /// 用 tokio 的 `Instant`：运行时内取运行时时钟（测试可暂停），无运行时的 reader 线程
    /// 回落系统时钟。
    oldest: Option<Instant>,
}

impl DrainBuffer {
    #[cfg(test)]
    const fn new(max_capacity: usize) -> Self {
        Self {
            data: Vec::new(),
            max_capacity,
            oldest: None,
        }
    }

    /// Append bytes. Returns `false` when the buffer is non-empty and the
    /// batch would exceed capacity — caller retries later (backpressure).
    /// An empty buffer always accepts, bounding worst-case residency by the
    /// pump's own `max_buffer`.
    fn push(&mut self, bytes: &[u8]) -> bool {
        if !self.data.is_empty() && self.data.len() + bytes.len() > self.max_capacity {
            return false;
        }
        self.stamp_oldest();
        self.data.extend_from_slice(bytes);
        true
    }

    /// Swap out all buffered bytes, leaving the buffer empty.
    fn take_all(&mut self) -> Vec<u8> {
        self.oldest = None;
        std::mem::take(&mut self.data)
    }

    const fn is_empty(&self) -> bool {
        self.data.is_empty()
    }

    /// 分离态：永远接收，超出 `tail_capacity` 时丢掉**最旧**的字节。
    ///
    /// 一次多丢一些（削到半容量）避免每次 push 都做 O(n) 的前移。
    fn push_dropping_head(&mut self, bytes: &[u8], tail_capacity: usize) {
        self.stamp_oldest();
        self.data.extend_from_slice(bytes);
        if self.data.len() > tail_capacity {
            let excess = self.data.len() - tail_capacity / 2;
            self.data.drain(..excess);
        }
    }

    fn stamp_oldest(&mut self) {
        if self.data.is_empty() {
            self.oldest = Some(Instant::now());
        }
    }

    /// 隐藏会话是否该放行：体量达标立即放行；否则等最旧字节攒够时延预算。空缓冲不放行。
    fn background_ready(&self, now: Instant) -> bool {
        match self.oldest {
            None => false,
            Some(oldest) => {
                self.data.len() >= BACKGROUND_FLUSH_BYTES
                    || now.saturating_duration_since(oldest) >= BACKGROUND_FLUSH_DELAY
            }
        }
    }

    /// 最旧字节的放行时刻（无积压为 `None`）—— 多路等待据此决定最晚何时自查。
    fn background_deadline(&self) -> Option<Instant> {
        self.oldest.map(|oldest| oldest + BACKGROUND_FLUSH_DELAY)
    }
}

/// Shared per-session drain endpoint. Cheap to clone via [`Arc`].
pub(crate) struct SessionDrain {
    buffer: Mutex<DrainBuffer>,
    /// At most one wake notification in flight at any time.
    wake_in_flight: AtomicBool,
    /// Closed flag: session teardown sets this before removing the map entry.
    /// Orphan producers (reader threads still holding an `Arc`) then have
    /// their pushes absorbed — the pump reads through to EOF and exits
    /// instead of parking in a backpressure loop forever (design.md §8.2).
    closed: AtomicBool,
    /// Long-poll waker: `push` 成功后 `notify_one`，无 waiter 时存一个 permit，
    /// 下一次 `notified().await` 立即完成——覆盖 take 与 await 注册之间的竞态窗口。
    notify: tokio::sync::Notify,
    /// 分离态：tab 已关闭但进程继续跑（后台运行）。见 [`DETACHED_TAIL_CAPACITY`]。
    detached: AtomicBool,
}

impl Default for SessionDrain {
    fn default() -> Self {
        Self::with_capacity(DRAIN_BUFFER_CAPACITY)
    }
}

impl SessionDrain {
    #[must_use]
    pub(crate) const fn with_capacity(max_capacity: usize) -> Self {
        Self {
            buffer: Mutex::new(DrainBuffer {
                data: Vec::new(),
                max_capacity,
                oldest: None,
            }),
            wake_in_flight: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            notify: tokio::sync::Notify::const_new(),
            detached: AtomicBool::new(false),
        }
    }

    /// 切换分离态：`true` = 后台运行（无消费者，只留尾部）；`false` = 已接回界面。
    pub(crate) fn set_detached(&self, detached: bool) {
        self.detached.store(detached, Ordering::Release);
    }

    #[must_use]
    pub(crate) fn is_detached(&self) -> bool {
        self.detached.load(Ordering::Acquire)
    }

    /// Marks the drain as closed. Idempotent.
    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        // Best-effort 唤醒挂起的 long-poll waiter；未注册 waiter 的竞态由
        // `wait_drain` 下一轮 `is_closed` 检查兜底。
        self.notify.notify_waiters();
        wake_multiplex();
    }

    #[must_use]
    pub(crate) fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    /// Producer side: append bytes, then guarantee a wake will be observed.
    ///
    /// Returns `false` when saturated — the pump parks and retries the same
    /// batch; nothing is ever dropped. On a closed drain, bytes are absorbed
    /// (returns `true`, buffers nothing, wakes nobody): the session is gone,
    /// and absorbing lets orphan pumps run to EOF instead of parking forever.
    pub(crate) fn push(&self, bytes: &[u8], wake: impl FnOnce()) -> bool {
        if self.is_closed() {
            return true;
        }
        let detached = self.is_detached();
        let accepted = {
            let mut buf = lock(&self.buffer);
            if detached {
                buf.push_dropping_head(bytes, DETACHED_TAIL_CAPACITY);
                true
            } else {
                buf.push(bytes)
            }
        };
        // Accepted or not, bytes may now be pending; ensure one wake in flight.
        if !self.wake_in_flight.swap(true, Ordering::AcqRel) {
            wake();
        }
        if accepted {
            wake_multiplex();
        }
        accepted
    }

    /// Consumer side: take everything buffered, clear the in-flight flag, and
    /// re-wake immediately if a producer slipped bytes in during the race
    /// window between taking and clearing — this closes the lost-wakeup hole.
    ///
    /// A closed drain reports empty and never re-arms.
    pub(crate) fn take_and_rearm(&self, wake: impl FnOnce()) -> Vec<u8> {
        if self.is_closed() {
            lock(&self.buffer).take_all();
            return Vec::new();
        }
        let data = lock(&self.buffer).take_all();
        self.wake_in_flight.store(false, Ordering::Release);
        if !lock(&self.buffer).is_empty() && !self.wake_in_flight.swap(true, Ordering::AcqRel) {
            wake();
        }
        data
    }
    /// 生产侧唤醒钩子：由 push 调用方在 push 后调用。
    /// permit 合并：无 waiter 时存一个 permit，多次调用折叠为一次唤醒。
    pub(crate) fn notify_one(&self) {
        self.notify.notify_one();
    }

    /// 隐藏会话的时延预算是否到期（体量达标，或最旧字节攒够了预算）。
    fn background_ready(&self) -> bool {
        lock(&self.buffer).background_ready(Instant::now())
    }

    /// 隐藏会话最旧字节的放行时刻；无积压为 `None`。
    fn background_deadline(&self) -> Option<Instant> {
        lock(&self.buffer).background_deadline()
    }

    /// 消费侧挂起等待（仅 async 上下文调用）。
    /// 返回 `Some(bytes)`：非空积压（含等待后被唤醒）；
    /// 返回 `Some(vec![])`：idle 超时（前端续挂）；
    /// 返回 `None`：drain 已关闭（manager 层转 NotFound）。
    pub(crate) async fn wait_drain(&self, idle_timeout: Duration) -> Option<Vec<u8>> {
        loop {
            let data = lock(&self.buffer).take_all();
            if !data.is_empty() {
                // 自复位：取走非空后复位唤醒标志，否则后续 push 的 notify
                // 会被吞（门闸满早退路径下字节滞留至超时才被取走）。
                self.wake_in_flight.store(false, Ordering::Release);
                return Some(data);
            }
            if self.is_closed() {
                return None;
            }
            match tokio::time::timeout(idle_timeout, self.notify.notified()).await {
                Ok(()) => continue,
                Err(_elapsed) => return Some(Vec::new()),
            }
        }
    }

    #[cfg(test)]
    fn is_empty(&self) -> bool {
        lock(&self.buffer).is_empty()
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    super::locks::lock_warn(m, "drain")
}

/// Registry of live session drains, keyed by session id.
pub(crate) type SessionDrainMap = Arc<Mutex<HashMap<String, Arc<SessionDrain>>>>;

#[must_use]
pub(crate) fn new_drain_map() -> SessionDrainMap {
    Arc::new(Mutex::new(HashMap::new()))
}

// ── Drain 查表操作（TerminalManager / RemoteTerminalManager 共用） ─────

/// 轮询降级路径：取走有界缓冲区全部积压字节。
/// 必须走 `take_and_rearm`（而非直接 `take_all`）：它负责复位 `wake_in_flight`，
/// 否则唤醒合并被破坏，后续 push 的唤醒会被吞。空闭包仅表示轮询路径无须补发
/// 事件（唤醒由前端轮询器"拉空为止"保证，wake hint 事件已退役）。
/// `None` 仅表示 session 缺席；锁中毒时容忍继续（`lock_warn`），已注册数据不丢。
/// 切换分离态；drain 不存在（会话已结束）返回 `false`。
pub(crate) fn set_drain_detached(map: &SessionDrainMap, session_id: &str, detached: bool) -> bool {
    match get_drain(map, session_id) {
        Some(drain) => {
            drain.set_detached(detached);
            true
        }
        None => false,
    }
}

pub(crate) fn take_drain(map: &SessionDrainMap, session_id: &str) -> Option<Vec<u8>> {
    let drain = get_drain(map, session_id)?;
    Some(drain.take_and_rearm(|| {}))
}

/// long-poll 路径：有积压立即返回，空则挂起至 push/close/超时。
pub(crate) async fn wait_drain(
    map: &SessionDrainMap,
    session_id: &str,
    timeout: Duration,
) -> Option<Vec<u8>> {
    let drain = get_drain(map, session_id)?;
    drain.wait_drain(timeout).await
}

/// 多路复用 long-poll 的结果（T8）：本次取到的各会话数据 + 已关闭/消失的会话。
pub(crate) struct MultiDrainWait {
    pub chunks: Vec<(String, Vec<u8>)>,
    pub closed: Vec<String>,
}

/// 多路复用 long-poll：等待请求集合里任一会话有数据 / 关闭 / 超时。
///
/// 三元组 = `(会话 id, drain, 是否隐藏)`。返回的 `chunks` 为各自 `take_and_rearm` 取走的
/// 全部积压；`closed` 为已关闭的会话。
///
/// 隐藏会话按批放行：任一隐藏会话到期（时延预算或体量阈值）就把**所有**有积压的隐藏会话
/// 一并取走 —— 它们随后同时清空、下一轮起点对齐，返回次数收敛到约 1/预算，而不是每个
/// 会话各自到期各触发一次。未到期时隐藏数据原样留在缓冲里（无损），等待上限取「最早后台
/// 到期时刻」，到点回循环顶自查而不是直接返回：没有新 push 也要按时放行。
pub(crate) async fn wait_drain_multi(
    targets: &[(String, Arc<SessionDrain>, bool)],
    timeout: Duration,
) -> MultiDrainWait {
    use std::sync::atomic::Ordering;
    let deadline = Instant::now() + timeout;
    let start_epoch = MULTIPLEX_EPOCH.load(Ordering::Acquire);
    loop {
        // 先注册 notified 再扫描：即便 push 发生在扫描期间，permit（notify_one）也保证不漏醒。
        let notified = MULTIPLEX_NOTIFY.notified();
        tokio::pin!(notified);
        let mut chunks = Vec::new();
        let mut closed = Vec::new();
        let flush_background = targets
            .iter()
            .any(|(_, drain, hidden)| *hidden && drain.background_ready());
        for (id, drain, hidden) in targets {
            if drain.is_closed() {
                closed.push(id.clone());
                continue;
            }
            if *hidden && !flush_background {
                continue;
            }
            let data = drain.take_and_rearm(|| {});
            if !data.is_empty() {
                chunks.push((id.clone(), data));
            }
        }
        if !chunks.is_empty() || !closed.is_empty() {
            return MultiDrainWait { chunks, closed };
        }
        // 前端显式 wake（请求集变更）：立即返回空，让前端用最新集合重启。
        if MULTIPLEX_EPOCH.load(Ordering::Acquire) != start_epoch {
            return MultiDrainWait { chunks, closed };
        }
        let now = Instant::now();
        let remaining = deadline.saturating_duration_since(now);
        if remaining.is_zero() {
            return MultiDrainWait { chunks, closed };
        }
        // 最晚等到最早的隐藏会话到期：它到点时没有 push，只能靠这里的上限把自己叫醒。
        let next_background = targets
            .iter()
            .filter(|(_, _, hidden)| *hidden)
            .filter_map(|(_, drain, _)| drain.background_deadline())
            .min();
        let wait = match next_background {
            Some(at) => remaining.min(at.saturating_duration_since(Instant::now())),
            None => remaining,
        };
        // 被唤醒或等待到期都不在这里下结论：回循环顶自查，由剩余超时决定是否真的结束。
        let _ = tokio::time::timeout(wait, notified).await;
    }
}

/// 二进制多路帧编码（T8）：每条 `[u32 id_len][id utf8][u32 data_len][data]`（小端）；
/// `data_len == u32::MAX` 表示该会话已关闭（无 data）。纯字节零 JSON/base64。
pub(crate) fn encode_multi_drain_frames(result: &MultiDrainWait) -> Vec<u8> {
    const CLOSED_SENTINEL: u32 = u32::MAX;
    let mut out = Vec::new();
    for (id, data) in &result.chunks {
        let id_bytes = id.as_bytes();
        let (Ok(id_len), Ok(data_len)) = (u32::try_from(id_bytes.len()), u32::try_from(data.len()))
        else {
            log::warn!("terminal drain frame drop: id/data length overflow");
            continue;
        };
        out.extend(id_len.to_le_bytes());
        out.extend(id_bytes);
        out.extend(data_len.to_le_bytes());
        out.extend(data);
    }
    for id in &result.closed {
        let id_bytes = id.as_bytes();
        let Ok(id_len) = u32::try_from(id_bytes.len()) else {
            log::warn!("terminal drain closed frame drop: id length overflow");
            continue;
        };
        out.extend(id_len.to_le_bytes());
        out.extend(id_bytes);
        out.extend(CLOSED_SENTINEL.to_le_bytes());
    }
    out
}

/// 唤醒挂起的多路复用 long-poll（前端新增/恢复会话时调用以立即刷新请求集）。
pub(crate) fn notify_multiplex() {
    MULTIPLEX_EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    wake_multiplex();
}

/// 查表取共享 drain（`take_drain`/`wait_drain`/泵分发的共用查表口）。
/// 缺席返回 `None`（调用方转 `NotFound`，前端停止续挂）。
pub(crate) fn get_drain(map: &SessionDrainMap, session_id: &str) -> Option<Arc<SessionDrain>> {
    lock(map).get(session_id).cloned()
}

/// 插入新 session 的 drain（创建会话时调用）。
pub(crate) fn insert_drain(map: &SessionDrainMap, session_id: &str) {
    lock(map).insert(session_id.to_string(), Arc::new(SessionDrain::default()));
}

/// 关闭并移除 session 的 drain（close_session 时调用）。
/// 刻意采用 remove-then-close：先摘表项让查表口（`get_drain`/`take_drain`/
/// `wait_drain`）立即看到缺席（转 NotFound，前端停止续挂），再对取出的
/// 同一个 `Arc` 调 `close()`——仍持有该 `Arc` 的孤儿泵后续 push 照样被黑洞
/// 吸收（读到 EOF 自然退出），与 close-first 等价，且不存在"已 close 但仍
/// 可查到"的并发窗口；残留缓冲随 `Arc` 释放而丢弃（有界，不泄漏）。
pub(crate) fn close_and_remove_drain(map: &SessionDrainMap, session_id: &str) {
    if let Some(d) = lock(map).remove(session_id) {
        d.close();
    }
}

/// 列出所有活跃 session ID（close_all_sessions 时调用）。
pub(crate) fn session_ids(map: &SessionDrainMap) -> Vec<String> {
    lock(map).keys().cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::thread;

    fn counter_wake(count: &AtomicUsize) -> impl FnOnce() + '_ {
        move || {
            count.fetch_add(1, Ordering::SeqCst);
        }
    }

    // ── DrainBuffer ───────────────────────────────────────────────────────

    /// 分离态：永远接收、不背压、只留尾部。
    ///
    /// 回归钉子：分离后若照常背压，没有消费者 → drain 满 → PTY 写入被堵死，
    /// 后台的 agent 冻在那里（用户选了「后台运行」却得到一条卡死的会话）。
    #[test]
    fn detached_drain_never_backpressures_and_keeps_only_the_tail() {
        let drain = SessionDrain::with_capacity(8);
        assert!(drain.push(b"12345678", || {}), "满之前正常接收");

        drain.set_detached(true);
        // 满着也照收（分离态丢最旧，不返回 false）。
        assert!(drain.push(b"9", || {}), "分离态必须永远接收");
        assert!(drain.push(b"abcdefgh", || {}));

        let tail = drain.take_and_rearm(|| {});
        assert!(
            tail.ends_with(b"abcdefgh"),
            "尾部必须完整保留：{:?}",
            String::from_utf8_lossy(&tail)
        );
        assert!(tail.len() <= DETACHED_TAIL_CAPACITY, "只留尾部，不无限增长");

        // 接回界面：恢复正常背压。
        drain.set_detached(false);
        assert!(!drain.is_detached());
    }

    #[test]
    fn buffer_roundtrip_and_clear() {
        let mut b = DrainBuffer::new(16);
        assert!(b.push(b"abc"));
        assert!(b.push(b"def"));
        assert_eq!(b.take_all(), b"abcdef");
        assert!(b.is_empty());
    }

    #[test]
    fn buffer_saturates_when_non_empty_over_limit() {
        let mut b = DrainBuffer::new(8);
        assert!(b.push(b"12345678")); // exactly full
        assert!(!b.push(b"x"), "non-empty over-limit push must be rejected");
        assert_eq!(b.take_all(), b"12345678");
        assert!(b.push(b"y"), "emptied buffer accepts again");
    }

    #[test]
    fn buffer_accepts_oversized_batch_when_empty() {
        let mut b = DrainBuffer::new(8);
        assert!(
            b.push(&[0u8; 64]),
            "empty buffer unconditionally accepts (deadlock guard)"
        );
    }

    // ── SessionDrain wake protocol ────────────────────────────────────────

    #[test]
    fn wake_fires_once_per_consumption_cycle() {
        let drain = SessionDrain::default();
        let n = AtomicUsize::new(0);

        assert!(drain.push(b"a", counter_wake(&n)));
        assert!(drain.push(b"b", counter_wake(&n)), "second push coalesced");
        assert_eq!(n.load(Ordering::SeqCst), 1, "at most one wake in flight");

        let got = drain.take_and_rearm(counter_wake(&n));
        assert_eq!(got, b"ab");
        assert!(drain.is_empty());

        assert!(drain.push(b"c", counter_wake(&n)));
        assert_eq!(n.load(Ordering::SeqCst), 2, "new cycle must re-wake");
    }

    #[test]
    fn rejected_push_still_guarantees_a_wake() {
        // Saturated sink: producer gets `false` but an in-flight wake from the
        // last accepted push is what brings the consumer to free space.
        let drain = SessionDrain::with_capacity(4);
        let n = AtomicUsize::new(0);

        assert!(drain.push(b"abcd", counter_wake(&n)));
        assert!(
            !drain.push(b"x", || {}),
            "non-empty over-limit push must be rejected"
        );
        assert_eq!(drain.take_and_rearm(counter_wake(&n)), b"abcd");
        // Space freed: retry succeeds and starts a fresh wake cycle.
        assert!(drain.push(b"x", counter_wake(&n)));
        assert_eq!(n.load(Ordering::SeqCst), 2);
    }

    // ── Closed semantics (orphan-reader shutdown) ────────────────────────

    #[test]
    fn closed_drain_absorbs_pushes_without_buffering_or_waking() {
        // 会话关闭后残留的孤儿 reader 泵继续 push：必须被黑洞吸收（返回 true
        // 让泵读到 EOF 自然退出，而非永久停泊背压循环），且不得缓冲、不得唤醒。
        let drain = SessionDrain::default();
        let n = AtomicUsize::new(0);
        drain.close();

        assert!(drain.is_closed());
        assert!(drain.push(b"orphan bytes", counter_wake(&n)));
        assert!(drain.is_empty(), "closed drain must not buffer");
        assert_eq!(n.load(Ordering::SeqCst), 0, "closed drain must not wake");

        // 二次 close 幂等。
        drain.close();
        assert!(drain.push(b"more", counter_wake(&n)));
        assert!(drain.is_empty());
    }

    #[test]
    fn closed_drain_take_returns_empty_and_never_rearms() {
        let drain = SessionDrain::default();
        let n = AtomicUsize::new(0);
        // close 前的 push 不计数（wake 计数只用于度量 close 之后的行为）。
        drain.push(b"stale", || {});

        drain.close();

        assert_eq!(
            drain.take_and_rearm(counter_wake(&n)),
            Vec::<u8>::new(),
            "closed drain reports empty to the consumer"
        );
        assert_eq!(
            n.load(Ordering::SeqCst),
            0,
            "closed drain must never re-arm wakes"
        );
    }

    #[test]
    fn open_drain_unaffected_by_closed_semantics() {
        // 未 close 的正常路径行为不变（防回归守卫）。
        let drain = SessionDrain::default();
        let n = AtomicUsize::new(0);
        assert!(!drain.is_closed());
        assert!(drain.push(b"data", counter_wake(&n)));
        assert_eq!(n.load(Ordering::SeqCst), 1);
        assert_eq!(drain.take_and_rearm(counter_wake(&n)), b"data");
    }

    #[test]
    fn take_rearms_when_producer_slipped_in_during_race_window() {
        // Deterministic simulation of the race:
        //   take() empties buffer → producer pushes → re-arm check sees it.
        // We cannot interleave inside take_and_rearm single-threaded, so we
        // verify the observable contract instead: after take, any subsequent
        // push triggers exactly one fresh wake even though old data existed.
        let drain = SessionDrain::default();
        let n = AtomicUsize::new(0);

        drain.push(b"old", || {});
        assert_eq!(drain.take_and_rearm(|| {}), b"old");
        // Race window: producer writes between take and frontend loop stop.
        drain.push(b"late", counter_wake(&n));
        assert_eq!(n.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn concurrent_push_take_conserves_bytes_and_never_hangs() {
        use std::sync::atomic::AtomicUsize as AU;
        use std::time::{Duration, Instant};

        const TOTAL: usize = 50_000;
        const CHUNK: usize = 97;
        // 字节样本：`i % 251 < 251` 恒可进 u8（单点转换，生产/断言两处复用）。
        fn sample_byte(i: usize) -> u8 {
            u8::try_from(i % 251).expect("mod 251 fits u8")
        }
        let drain = Arc::new(SessionDrain::with_capacity(1024));
        let wakes = Arc::new(AU::new(0));

        let producer = {
            let drain = drain.clone();
            let wakes = wakes.clone();
            thread::spawn(move || {
                let mut sent = 0usize;
                while sent < TOTAL {
                    let end = (sent + CHUNK).min(TOTAL);
                    let bytes: Vec<u8> = (sent..end).map(sample_byte).collect();
                    // Retry on saturation — same contract as OutputPump.
                    while !drain.push(&bytes, {
                        let wakes = wakes.clone();
                        move || {
                            wakes.fetch_add(1, Ordering::Relaxed);
                        }
                    }) {
                        std::thread::sleep(Duration::from_micros(50));
                    }
                    sent = end;
                }
            })
        };

        let consumer = {
            let drain = drain.clone();
            thread::spawn(move || {
                let mut received: Vec<u8> = Vec::new();
                let deadline = Instant::now() + Duration::from_secs(10);
                while received.len() < TOTAL {
                    if Instant::now() > deadline {
                        panic!("consumer starved — lost wakeup?");
                    }
                    let chunk = drain.take_and_rearm(|| {});
                    received.extend_from_slice(&chunk);
                    if chunk.is_empty() {
                        std::thread::sleep(Duration::from_micros(50));
                    }
                }
                received
            })
        };

        producer.join().expect("producer panicked");
        let received = consumer.join().expect("consumer panicked");
        assert_eq!(received.len(), TOTAL);
        for (i, b) in received.iter().enumerate() {
            assert_eq!(*b, sample_byte(i), "byte order preserved at {i}");
        }
        assert!(wakes.load(Ordering::Relaxed) >= 1);
    }
    // ── wait_drain long-poll ──────────────────────────────────────────────

    #[tokio::test]
    async fn wait_drain_returns_buffered_data_immediately() {
        use std::time::Duration;
        let drain = SessionDrain::default();
        drain.push(b"hello", || {});
        let got = drain
            .wait_drain(Duration::from_millis(50))
            .await
            .expect("open drain must return Some");
        assert_eq!(got, b"hello");
    }

    #[tokio::test]
    async fn wait_drain_parks_until_push_then_returns_bytes() {
        use std::time::Duration;
        let drain = std::sync::Arc::new(SessionDrain::default());
        let waiter = {
            let drain = drain.clone();
            tokio::spawn(async move { drain.wait_drain(Duration::from_secs(5)).await })
        };
        // 让 waiter 先进入挂起态，再 push。
        tokio::time::sleep(Duration::from_millis(50)).await;
        drain.push(b"wake-me", || drain.notify_one());
        let got = waiter
            .await
            .expect("waiter task panicked")
            .expect("open drain must return Some");
        assert_eq!(got, b"wake-me");
    }

    #[tokio::test]
    async fn wait_drain_no_lost_wakeup_when_push_precedes_park() {
        use std::time::Duration;
        let drain = SessionDrain::default();
        // push 先于 wait 注册：permit 语义必须让这次 wait 立即返回，不丢唤醒。
        drain.push(b"early", || drain.notify_one());
        let got = drain
            .wait_drain(Duration::from_millis(50))
            .await
            .expect("open drain must return Some");
        assert_eq!(got, b"early");
    }

    #[tokio::test]
    async fn wait_drain_returns_none_when_closed() {
        use std::time::Duration;
        let drain = SessionDrain::default();
        drain.close();
        assert_eq!(drain.wait_drain(Duration::from_millis(10)).await, None);
    }

    #[tokio::test]
    async fn wait_drain_returns_empty_on_idle_timeout() {
        use std::time::Duration;
        let drain = SessionDrain::default();
        let got = drain
            .wait_drain(Duration::from_millis(20))
            .await
            .expect("timeout must return Some(empty)");
        assert!(got.is_empty());
    }

    #[tokio::test]
    async fn close_wakes_parked_waiter() {
        use std::time::Duration;
        let drain = std::sync::Arc::new(SessionDrain::default());
        let waiter = {
            let drain = drain.clone();
            tokio::spawn(async move { drain.wait_drain(Duration::from_secs(5)).await })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        drain.close();
        assert_eq!(
            waiter.await.expect("waiter task panicked"),
            None,
            "close must wake parked waiter with None"
        );
    }

    #[test]
    fn poisoned_drain_map_take_still_returns_bytes() {
        // 中毒容忍：map poison 后查表继续可用（into_inner），已注册数据不丢。
        let map = new_drain_map();
        insert_drain(&map, "p1");
        lock(&map)
            .get("p1")
            .expect("registered")
            .push(b"kept", || {});
        let clone = Arc::clone(&map);
        let _ = thread::spawn(move || {
            let _guard = clone.lock().unwrap();
            panic!("poison-inject");
        })
        .join();
        assert_eq!(
            take_drain(&map, "p1").expect("poisoned take must continue"),
            b"kept"
        );
    }

    /// 前端循环的等价物：空返回就重新请求，直到拿到数据或总预算耗尽（`None`）。
    ///
    /// 必须循环：`MULTIPLEX_EPOCH` 是进程级静态量，并行执行的其它用例调用 `notify_multiplex()`
    /// 也会把这里的等待叫醒并空返回 —— 那正是前端的 wake 语义，不是数据丢了。
    async fn next_chunks(
        targets: &[(String, Arc<SessionDrain>, bool)],
        budget: Duration,
    ) -> Option<Vec<(String, Vec<u8>)>> {
        let deadline = Instant::now() + budget;
        loop {
            let result =
                wait_drain_multi(targets, deadline.saturating_duration_since(Instant::now())).await;
            if !result.chunks.is_empty() {
                return Some(result.chunks);
            }
            if Instant::now() >= deadline {
                return None;
            }
        }
    }

    #[tokio::test]
    async fn wait_drain_multi_returns_chunk_from_any_session() {
        use std::time::Duration;
        let a = Arc::new(SessionDrain::default());
        let b = Arc::new(SessionDrain::default());
        let drains = vec![
            ("a".to_string(), Arc::clone(&a), false),
            ("b".to_string(), Arc::clone(&b), false),
        ];
        let waiter = tokio::spawn({
            let drains = drains.clone();
            async move { next_chunks(&drains, Duration::from_millis(500)).await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        b.push(b"hello", || {});
        let chunks = waiter
            .await
            .expect("waiter panicked")
            .expect("chunk within budget");
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].0, "b");
        assert_eq!(chunks[0].1, b"hello");
    }

    #[tokio::test]
    async fn wait_drain_multi_reports_closed_and_times_out_empty() {
        use std::time::Duration;
        let open = Arc::new(SessionDrain::default());
        let closed = Arc::new(SessionDrain::default());
        closed.close();
        let drains = vec![
            ("open".to_string(), Arc::clone(&open), false),
            ("closed".to_string(), Arc::clone(&closed), false),
        ];
        let result = wait_drain_multi(&drains, Duration::from_millis(100)).await;
        assert!(result.chunks.is_empty());
        assert_eq!(result.closed, vec!["closed".to_string()]);

        let only_open = vec![("open".to_string(), open, false)];
        let timeout_result = wait_drain_multi(&only_open, Duration::from_millis(20)).await;
        assert!(timeout_result.chunks.is_empty());
        assert!(timeout_result.closed.is_empty());
    }

    #[test]
    fn encode_multi_drain_frames_roundtrip_layout() {
        let result = MultiDrainWait {
            chunks: vec![("s1".to_string(), b"abc".to_vec())],
            closed: vec!["gone".to_string()],
        };
        let bytes = encode_multi_drain_frames(&result);
        let mut off = 0;
        let read_u32 = |off: &mut usize| -> u32 {
            let v = u32::from_le_bytes(bytes[*off..*off + 4].try_into().unwrap());
            *off += 4;
            v
        };
        let id_len = read_u32(&mut off) as usize;
        assert_eq!(&bytes[off..off + id_len], b"s1");
        off += id_len;
        let data_len = read_u32(&mut off) as usize;
        assert_eq!(&bytes[off..off + data_len], b"abc");
        off += data_len;
        let id_len2 = read_u32(&mut off) as usize;
        assert_eq!(&bytes[off..off + id_len2], b"gone");
        off += id_len2;
        assert_eq!(read_u32(&mut off), u32::MAX);
        assert_eq!(off, bytes.len());
    }

    #[tokio::test]
    async fn wait_drain_multi_returns_early_on_frontend_wake() {
        use std::time::{Duration, Instant};
        let drain = Arc::new(SessionDrain::default());
        let drains = vec![("s1".to_string(), drain, false)];
        let waiter = tokio::spawn(async move {
            let start = Instant::now();
            let result = wait_drain_multi(&drains, Duration::from_secs(5)).await;
            (result, start.elapsed())
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        notify_multiplex();
        let (result, elapsed) = waiter.await.expect("waiter panicked");
        assert!(result.chunks.is_empty());
        assert!(
            elapsed < Duration::from_millis(500),
            "wake must return promptly: {elapsed:?}"
        );
    }

    // ── 隐藏会话的时延预算（可见性只调时延，不动字节完整性）──────────────
    //
    // 隐藏 = tab 开着但未显示：它的 xterm 仍在，输出一个字节都不能丢；只是不必来一帧就
    // 往前端送一次。以下用例跑在暂停的 tokio 时钟上（`start_paused`）：500ms 预算即时推进，
    // 不真等、不受 CI 负载影响。

    /// 纯判定：空缓冲不放行；小体积要等预算；预算到期或体量达标才放行。
    #[test]
    fn background_ready_waits_for_delay_or_size() {
        let mut buf = DrainBuffer::new(4 * BACKGROUND_FLUSH_BYTES);
        assert!(
            !buf.background_ready(Instant::now()),
            "空缓冲没有可放行的东西"
        );

        buf.push(b"spinner-frame");
        let oldest = buf.oldest.expect("push 时起算时延预算");
        assert!(!buf.background_ready(oldest), "刚到的小体积数据必须 hold");
        assert!(
            !buf.background_ready(oldest + BACKGROUND_FLUSH_DELAY / 2),
            "预算过半仍不放行"
        );
        assert!(
            buf.background_ready(oldest + BACKGROUND_FLUSH_DELAY),
            "预算到期即放行"
        );

        buf.take_all();
        buf.push(&vec![0u8; BACKGROUND_FLUSH_BYTES]);
        assert!(
            buf.background_ready(Instant::now()),
            "体量达标立即放行：大量输出不被预算限速"
        );
    }

    /// 隐藏数据在预算内被 hold：期间因前端 wake 返回时**不带**它；预算到期后没有新 push 也按时
    /// 放行（等待上限取「最早后台到期时刻」，不是整个超时窗）。
    #[tokio::test(start_paused = true)]
    async fn hidden_data_is_held_until_the_delay_budget_elapses() {
        use std::time::Duration;
        let hidden = Arc::new(SessionDrain::default());
        let targets = vec![("h".to_string(), Arc::clone(&hidden), true)];
        hidden.push(b"frame-1", || {});
        let pushed_at = Instant::now();

        // 预算内被前端显式 wake：立即返回，但隐藏数据还在缓冲里
        let waiter = tokio::spawn({
            let targets = targets.clone();
            async move { wait_drain_multi(&targets, Duration::from_secs(5)).await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        notify_multiplex();
        let result = waiter.await.expect("waiter panicked");
        assert!(result.chunks.is_empty(), "预算内不得放行隐藏数据");
        assert!(!hidden.is_empty(), "数据必须原样留在缓冲里（无损）");

        // 预算到期：没有新 push、没有 wake，等待自己醒来放行
        let chunks = next_chunks(&targets, Duration::from_secs(5))
            .await
            .expect("预算到期后放行");
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].0, "h");
        assert_eq!(chunks[0].1, b"frame-1");
        assert!(
            Instant::now() >= pushed_at + BACKGROUND_FLUSH_DELAY,
            "必须等到预算到期才放行"
        );
        assert!(hidden.is_empty());
    }

    /// 任一隐藏会话到期 ⇒ 整批放行：后到者一并取走，返回次数收敛而不是每个会话各触发一次。
    #[tokio::test(start_paused = true)]
    async fn any_ready_hidden_session_flushes_the_whole_background_batch() {
        use std::time::Duration;
        let first = Arc::new(SessionDrain::default());
        let second = Arc::new(SessionDrain::default());
        let targets = vec![
            ("first".to_string(), Arc::clone(&first), true),
            ("second".to_string(), Arc::clone(&second), true),
        ];
        first.push(b"older", || {});
        tokio::time::sleep(BACKGROUND_FLUSH_DELAY / 2).await;
        second.push(b"younger", || {});

        let chunks = next_chunks(&targets, Duration::from_secs(5))
            .await
            .expect("first 的预算到期后放行");
        let mut ids: Vec<String> = chunks.iter().map(|(id, _)| id.clone()).collect();
        ids.sort();
        // second 自己的预算还差一半，但随 first 的到期一起放行
        assert_eq!(ids, vec!["first".to_string(), "second".to_string()]);
        assert!(first.is_empty() && second.is_empty());
    }

    /// 前台会话不受预算影响：有输出立即返回；且不顺手带走尚未到期的隐藏数据。
    #[tokio::test(start_paused = true)]
    async fn foreground_output_returns_immediately_without_flushing_hidden_data() {
        use std::time::Duration;
        let visible = Arc::new(SessionDrain::default());
        let hidden = Arc::new(SessionDrain::default());
        let targets = vec![
            ("visible".to_string(), Arc::clone(&visible), false),
            ("hidden".to_string(), Arc::clone(&hidden), true),
        ];
        hidden.push(b"held", || {});
        let waiter = tokio::spawn({
            let targets = targets.clone();
            async move { next_chunks(&targets, Duration::from_secs(5)).await }
        });
        tokio::time::sleep(Duration::from_millis(20)).await;
        visible.push(b"now", || {});
        let chunks = waiter
            .await
            .expect("waiter panicked")
            .expect("前台输出立即返回");

        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].0, "visible");
        assert!(!hidden.is_empty(), "隐藏数据留到自己的预算");
    }
}
