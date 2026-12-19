//! 接回既有会话时的整屏重绘 knock（SIGWINCH 双跳）。
//!
//! # 为什么需要
//!
//! 分离态（关 tab + 后台运行）没有模拟器，drain 只留尾部、丢最旧的字节。接回时新建的 xterm
//! 从流的**中段**开始解析 —— TUI 只做差量重绘（只重画它认为变过的行），屏幕与它的模型永久
//! 错位：内容重叠、局部不更新，直到用户真的拖一下窗口。
//!
//! 与 TUI 无关的「请整屏重画」信号只有 SIGWINCH，而内核只在尺寸**真的变化**时投递它
//! （macOS / Linux 的 `TIOCSWINSZ` 同尺寸均不发信号，2026-12-19 实测）。所以 knock 必须是
//! `A → A' → A` 双跳：临时改到另一个尺寸再改回来，连续两次 SIGWINCH。
//!
//! # 代价（已知并接受）
//!
//! 接回瞬间 TUI 会按临时尺寸重画一帧再按真实尺寸重画 —— 闪一下。临时尺寸取**多一行**
//! 而不是少一行：全屏 TUI（顶栏 / 正文 / 底部输入框）在多一行时各元素行号不变，中间帧与
//! 终帧几乎一致；少一行则整屏上移。代价换的是「接回后屏幕可信」，`VITE_TERMINAL_REPAINT_KNOCK=0`
//! 可在实机验证期关掉（见前端 `sessionAttach.ts`）。

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// 终端网格尺寸 `(cols, rows)`。
type Size = (u16, u16);

/// 第一跳（真实尺寸）之后、临时尺寸之前的等待。
///
/// 接回时 PTY 的尺寸可能还是拆下去那一刻的 —— 第一跳本身就是一次真改尺寸，已经带了一次
/// SIGWINCH。留一小段间隔让它先被 TUI 处理完，否则它与随后的临时尺寸那一跳在 TUI 侧挤成一次。
pub(crate) const REPAINT_KNOCK_SETTLE: Duration = Duration::from_millis(40);

/// 临时尺寸与还原之间的间隔 —— knock 成不成立就取决于它。
///
/// SIGWINCH 是不可排队的标准信号：两次都到了才跑处理函数的话，内核只投递一次，TUI 看到的
/// 尺寸等于它已知的尺寸 ⇒ 按「尺寸没变」处理、不重画。间隔必须明显长于信号处理函数的调度
/// 延迟（毫秒级）。再长只是让中间帧多停一会儿，不会更稳。
pub(crate) const REPAINT_KNOCK_GAP: Duration = Duration::from_millis(80);

/// knock 的临时尺寸：**多一行**。
///
/// 取多不取少：`rows - 1` 在 `rows == 1` 时下溢；更关键的是中间帧的观感 —— 全屏 TUI 的
/// 顶栏 / 正文在多一行时行号不变，底部输入框只是最后一行被终端裁到屏幕底边。
pub(crate) const fn knock_size(cols: u16, rows: u16) -> Size {
    (cols, rows.saturating_add(1))
}

struct KnockEntry {
    target: Size,
    generation: u64,
}

#[derive(Default)]
struct KnockTable {
    next_generation: u64,
    entries: HashMap<String, KnockEntry>,
}

impl KnockTable {
    fn is_current(&self, guard: &KnockGuard) -> bool {
        self.entries
            .get(&guard.session_id)
            .is_some_and(|entry| entry.generation == guard.generation)
    }
}

/// 进行中的 knock 登记表（[`crate::terminal::router::TerminalRouter`] 持有一份，
/// Local / WSL / SSH 共用 —— knock 是传输无关的 PTY 操作）。
///
/// 它回答一个问题：**显式 resize 撞上进行中的 knock 怎么办**。
/// - 目标同尺寸：吸收。knock 的末尾本来就落在那个尺寸上，中途下发只会把两次 SIGWINCH
///   挤到一起（内核合并同尺寸写入 ⇒ 临时尺寸那一跳消失）；
/// - 目标是另一个尺寸：取消 knock 并照常下发 —— 真改尺寸本身就产生 SIGWINCH，knock 已无意义。
///
/// 裁决与下发在**同一个临界区**内完成：先裁决、放锁、再下发的话，「取消 + 下发新尺寸」可能
/// 插在中间，随后 knock 的临时尺寸落到 PTY 上且再也没人改回去。
#[derive(Clone)]
pub(crate) struct RepaintKnocks {
    table: Arc<Mutex<KnockTable>>,
}

/// 一次 knock 的登记凭证：Drop 时摘除登记 —— 序列走完、出错、任务被运行时丢弃，都不留残项。
pub(crate) struct KnockGuard {
    table: Arc<Mutex<KnockTable>>,
    session_id: String,
    generation: u64,
}

impl Drop for KnockGuard {
    fn drop(&mut self) {
        lock(&self.table).entries.retain(|session_id, entry| {
            *session_id != self.session_id || entry.generation != self.generation
        });
    }
}

impl RepaintKnocks {
    pub(crate) fn new() -> Self {
        Self {
            table: Arc::new(Mutex::new(KnockTable::default())),
        }
    }

    /// 登记一次 knock；同会话上一次未完成的序列随之作废。
    pub(crate) fn begin(&self, session_id: &str, target: Size) -> KnockGuard {
        let mut table = lock(&self.table);
        table.next_generation += 1;
        let generation = table.next_generation;
        table
            .entries
            .insert(session_id.to_string(), KnockEntry { target, generation });
        KnockGuard {
            table: Arc::clone(&self.table),
            session_id: session_id.to_string(),
            generation,
        }
    }

    /// knock 序列的一步：仍是本次 knock 才下发。`None` = 已被取代，调用方停止后续步骤。
    pub(crate) fn step<R>(
        &self,
        guard: &KnockGuard,
        size: Size,
        apply: impl FnOnce(Size) -> R,
    ) -> Option<R> {
        let table = lock(&self.table);
        if !table.is_current(guard) {
            return None;
        }
        Some(apply(size))
    }

    /// 显式 resize 的裁决：被进行中的 knock 吸收返回 `None`（调用方不下发），否则下发并返回结果。
    pub(crate) fn resize_explicit<R>(
        &self,
        session_id: &str,
        size: Size,
        apply: impl FnOnce(Size) -> R,
    ) -> Option<R> {
        let mut table = lock(&self.table);
        if table
            .entries
            .get(session_id)
            .is_some_and(|entry| entry.target == size)
        {
            return None;
        }
        table.entries.remove(session_id);
        Some(apply(size))
    }

    /// 仅测试观测：该会话进行中的 knock 目标尺寸。
    #[cfg(test)]
    pub(crate) fn target_for_test(&self, session_id: &str) -> Option<Size> {
        lock(&self.table)
            .entries
            .get(session_id)
            .map(|entry| entry.target)
    }
}

impl Default for RepaintKnocks {
    fn default() -> Self {
        Self::new()
    }
}

fn lock(m: &Mutex<KnockTable>) -> std::sync::MutexGuard<'_, KnockTable> {
    super::locks::lock_warn(m, "repaint_knocks")
}

/// knock 序列的后半段（第一跳由调用方同步下发，这一段交给后台任务）：
/// 等一拍 → 临时尺寸 → 等一拍 → 还原。
///
/// 「这一步还该不该发」由调用方在 `apply` 里经 [`RepaintKnocks::step`] 裁决 —— 裁决与下发
/// 要在同一个临界区，所以 `apply` 自己决定跑在哪个线程（router 把它放进阻塞池）。
/// 临时尺寸下发失败即停：尺寸没改成功，PTY 还停在真实尺寸上，没有可还原的东西。
pub(crate) async fn run_repaint_knock<F, Fut, E>(target: Size, mut apply: F)
where
    F: FnMut(Size) -> Fut,
    Fut: Future<Output = Result<(), E>>,
{
    tokio::time::sleep(REPAINT_KNOCK_SETTLE).await;
    if apply(knock_size(target.0, target.1)).await.is_err() {
        return;
    }
    tokio::time::sleep(REPAINT_KNOCK_GAP).await;
    let _ = apply(target).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// 测试侧的互斥锁读取（模块级 `lock` 只服务 `KnockTable`）。
    fn held<T>(m: &Arc<Mutex<T>>) -> std::sync::MutexGuard<'_, T> {
        m.lock().unwrap()
    }

    /// 下发记录：`(尺寸, 距序列开始多久)` —— 顺序与间隔都断言。
    type Log = Arc<Mutex<Vec<(Size, Duration)>>>;

    fn recorder(
        log: &Log,
        start: tokio::time::Instant,
    ) -> impl FnMut(Size) -> std::future::Ready<Result<(), ()>> + use<'_> {
        let log = Arc::clone(log);
        move |size| {
            held(&log).push((size, start.elapsed()));
            std::future::ready(Ok(()))
        }
    }

    fn sizes(log: &Log) -> Vec<Size> {
        held(log).iter().map(|(size, _)| *size).collect()
    }

    fn elapsed(log: &Log) -> Vec<Duration> {
        held(log).iter().map(|(_, at)| *at).collect()
    }

    /// 临时尺寸多一行；`u16` 顶格时饱和（退化成同尺寸写入 = 无信号，无害），绝不下溢。
    #[test]
    fn knock_size_adds_one_row_without_underflow() {
        assert_eq!(knock_size(120, 40), (120, 41));
        assert_eq!(knock_size(80, 1), (80, 2));
        assert_eq!(knock_size(80, u16::MAX), (80, u16::MAX));
    }

    /// 完整序列：真实尺寸 → （间隔）多一行 → （间隔）真实尺寸。
    #[tokio::test(start_paused = true)]
    async fn knock_goes_to_one_more_row_and_back_around_the_real_size() {
        let knocks = RepaintKnocks::new();
        let log: Log = Default::default();
        let start = tokio::time::Instant::now();
        let guard = knocks.begin("s", (120, 40));
        let _ = knocks
            .step(&guard, (120, 40), |size| size)
            .expect("刚登记的 knock 必然是当前这一次");
        held(&log).push(((120, 40), start.elapsed()));

        run_repaint_knock((120, 40), recorder(&log, start)).await;

        assert_eq!(sizes(&log), [(120, 40), (120, 41), (120, 40)]);
        let [first, temp, back] = elapsed(&log)[..] else {
            unreachable!("三步都已记录");
        };
        assert_eq!(temp - first, REPAINT_KNOCK_SETTLE);
        assert_eq!(back - temp, REPAINT_KNOCK_GAP);
    }

    /// knock 进行中，同尺寸的显式 resize 被吸收；knock 不受影响，后续步骤照常下发。
    #[test]
    fn explicit_resize_to_the_knock_target_is_absorbed() {
        let knocks = RepaintKnocks::new();
        let guard = knocks.begin("s", (120, 40));
        let applied: Arc<Mutex<Vec<Size>>> = Default::default();

        let absorbed = knocks.resize_explicit("s", (120, 40), |size| {
            held(&applied).push(size);
        });
        assert!(absorbed.is_none(), "同尺寸不得下发");
        assert!(held(&applied).is_empty());
        assert!(
            knocks.step(&guard, knock_size(120, 40), |_| ()).is_some(),
            "knock 仍在进行中"
        );
    }

    /// knock 进行中真改尺寸（用户拖窗口）：取消 knock、下发新尺寸，临时尺寸不再落到 PTY 上。
    #[test]
    fn explicit_resize_to_another_size_cancels_the_knock() {
        let knocks = RepaintKnocks::new();
        let guard = knocks.begin("s", (120, 40));
        let applied: Arc<Mutex<Vec<Size>>> = Default::default();
        let record = |size: Size| {
            held(&applied).push(size);
        };

        let result = knocks.resize_explicit("s", (100, 30), record);
        assert!(result.is_some(), "真改尺寸必须下发");
        assert!(
            knocks.step(&guard, knock_size(120, 40), record).is_none(),
            "被取消的 knock 不得再下发临时尺寸"
        );
        assert!(
            knocks.step(&guard, (120, 40), record).is_none(),
            "也不得把尺寸改回 knock 的目标 —— 那会覆盖用户刚拖出来的尺寸"
        );
        assert_eq!(
            held(&applied).iter().copied().collect::<Vec<_>>(),
            [(100, 30)]
        );
    }

    /// 同会话重新接回（StrictMode 双调用 / 快速切 tab）：旧序列作废，不与新序列交错。
    #[test]
    fn a_new_knock_supersedes_the_older_sequence() {
        let knocks = RepaintKnocks::new();
        let old = knocks.begin("s", (120, 40));
        let new = knocks.begin("s", (120, 40));
        let applied: Arc<Mutex<Vec<Size>>> = Default::default();

        assert!(
            knocks
                .step(&old, knock_size(120, 40), |size| held(&applied).push(size))
                .is_none(),
            "旧序列必须停下"
        );
        assert!(
            knocks
                .step(&new, knock_size(120, 40), |size| held(&applied).push(size))
                .is_some(),
            "新序列照常"
        );
        assert_eq!(
            held(&applied).iter().copied().collect::<Vec<_>>(),
            [(120, 41)]
        );
    }

    /// 序列结束（凭证 Drop）后登记随之摘除：之后的显式 resize 不再被吸收。
    #[test]
    fn dropping_the_guard_unregisters_the_knock() {
        let knocks = RepaintKnocks::new();
        let guard = knocks.begin("s", (120, 40));
        drop(guard);

        let applied = knocks.resize_explicit("s", (120, 40), |size| size);
        assert_eq!(applied, Some((120, 40)), "knock 已结束，照常下发");
    }

    /// 旧凭证在**新序列进行中**被 Drop，不得把新序列的登记摘掉。
    #[test]
    fn dropping_a_superseded_guard_keeps_the_new_registration() {
        let knocks = RepaintKnocks::new();
        let old = knocks.begin("s", (120, 40));
        let new = knocks.begin("s", (120, 40));
        drop(old);

        assert!(knocks.step(&new, (120, 41), |_| ()).is_some());
        drop(new);
        assert!(knocks.resize_explicit("s", (120, 40), |_| ()).is_some());
    }

    /// 临时尺寸下发失败（会话已结束）：不再尝试还原。
    #[tokio::test(start_paused = true)]
    async fn a_failed_temp_resize_stops_the_sequence() {
        let attempts = Arc::new(Mutex::new(Vec::<(Size, Duration)>::new()));
        let start = tokio::time::Instant::now();

        run_repaint_knock((120, 40), |size| {
            held(&attempts).push((size, start.elapsed()));
            std::future::ready(Err::<(), _>(()))
        })
        .await;

        // 只试了临时尺寸那一步，还原没有发出
        assert_eq!(
            held(&attempts)
                .iter()
                .map(|(size, _)| *size)
                .collect::<Vec<_>>(),
            [(120, 41)]
        );
        assert_eq!(held(&attempts)[0].1, REPAINT_KNOCK_SETTLE);
    }

    /// 序列走完登记自动摘除（凭证随任务结束 Drop）。
    #[tokio::test(start_paused = true)]
    async fn the_registration_is_gone_once_the_sequence_completes() {
        let knocks = RepaintKnocks::new();
        let guard = Arc::new(knocks.begin("s", (120, 40)));
        run_repaint_knock((120, 40), |size| {
            let knocks = knocks.clone();
            let guard = Arc::clone(&guard);
            async move {
                knocks
                    .step(&guard, size, |_| ())
                    .map_or(Ok(()), |_| Ok::<(), ()>(()))
            }
        })
        .await;
        drop(guard);

        assert!(knocks.resize_explicit("s", (120, 40), |_| ()).is_some());
    }
}
