use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::Notify;

/// 变更唤醒句柄 —— `team_wait` 的等待者**只**依赖它（design §4.3）。
///
/// # 为什么是「代数 + Notify」两个字段而不是一个 channel
///
/// `Notify` 的 `notify_waiters()` **只唤醒已经注册的等待者**，它没有记忆：在
/// 「检查快照」与「进入 await」之间发生的唤醒会被丢弃，等待者于是白等满 timeout。
/// 代数（epoch）补上这块记忆 —— 等待者先注册、后读代数，再比对一次：代数变了就
/// 说明检查之后发生过变更，立刻重查而不是傻等（见 [`crate::agent::team::wait`]）。
///
/// # 顺序契约：**先置位、后 notify**
///
/// [`TeamWake::bump`] 先 `fetch_add` 再 `notify_waiters()`。倒过来会让被唤醒者读到
/// 旧代数、于是认为「没变过」而重回 await —— 唤醒被吞掉（同一个坑在
/// `agent/chat/adapter/pi_rpc/process.rs::annotate` 的注释里已经写透过一遍）。
///
/// # 内存序选择
///
/// 写用 `Release`、读用 `Acquire`（不用 `SeqCst`）：代数只需要保证「观察到新代数」
/// ⇒「看到该变更之前写入的团队状态」。真实状态的可见性由 `inner` 锁本身保证，
/// 这里只是不让编译器/CPU 把代数读提到快照读之后。`SeqCst` 会给每个计数器加全局
/// 栅栏，而这里没有任何跨变量的全序需求。
#[derive(Clone)]
pub struct TeamWake {
    epoch: Arc<AtomicU64>,
    notify: Arc<Notify>,
}

impl Default for TeamWake {
    fn default() -> Self {
        Self {
            epoch: Arc::new(AtomicU64::new(0)),
            notify: Arc::new(Notify::new()),
        }
    }
}

impl TeamWake {
    /// 当前变更代数。等待者用它判定「上次检查之后有没有变过」。
    #[must_use]
    pub fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::Acquire)
    }

    /// 唤醒注册点（`Notify::notified()` 的入口）。
    ///
    /// 暴露 `&Notify` 而不是包一层 `async fn`：调用方必须能在**同一个表达式**里
    /// `notified()` → `pin!` → `enable()`，包成 async fn 就丢掉了「同步注册」这个
    /// 关键性质。
    #[must_use]
    pub fn notifier(&self) -> &Notify {
        &self.notify
    }

    /// 置位 + 唤醒。**必须先 `fetch_add` 再 `notify_waiters`**（见类型文档）。
    ///
    /// 返回**置位之后**的代数：失效脉冲的 `rev` 取的就是它，而调高与读回必须来自同一个
    /// 原子动作 —— 分成 `fetch_add` 再 `epoch()` 两步读，中间插进一次写就会把两次写报成
    /// 同一个 `rev`（前端去重于是吞掉一次真变化）。
    pub(super) fn bump(&self) -> u64 {
        let rev = self.epoch.fetch_add(1, Ordering::Release) + 1;
        self.notify.notify_waiters();
        rev
    }
}
