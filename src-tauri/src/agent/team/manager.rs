//! `TeamManager` —— 团队域的**唯一写入口**（design §1.1）。
//!
//! 状态迁移一律经 [`crate::agent::team::completion::advance`]，租约判定一律经
//! [`crate::agent::team::lease`]。这两个约束让「谁能把任务改成 done」这类问题只有一个答案。
//!
//! # 为什么是同步的（红线 3）
//!
//! 本文件**没有** `async fn`，也**不**调用 `spawn_blocking`：它唯一的阻塞调用是 SQLite
//! （`rusqlite`，同步 API），而把它包成 `async` 只会让「锁被跨 await 持有」变成可能。
//! 调用方（命令层、MCP dispatch、hooks 观察者）负责把整次调用放进 `spawn_blocking`
//! —— 那里才知道自己在哪个 runtime 上。**本层一旦自己 spawn，调用方就无法成组地
//! 等待一次事务**，而这正是「先 close PTY 再归档成员」需要的语义。
//!
//! # 并发形状
//!
//! 内存镜像（`HashMap`）与库在同一把 `Mutex` 内一起改：库写成功而内存没改，或反之，
//! 都会立刻造出第二个真相源。锁的粒度是「一次迁移」，**不跨方法**。
//!
//! # 唤醒契约（`team_wait` 的依赖，design §4.3）
//!
//! 本层是本域**唯一**的写入口，所以「什么时候该叫醒等待者」也只有这一个答案：
//!
//! 1. 任何会改动 member / task 状态的方法，都必须走 `self.lock_writing()` 而不是
//!    `self.inner.lock()` —— 前者的守卫在**释放锁之后**置代数 + `notify_waiters()`；
//! 2. 顺序固定为「**先置位、后 notify**」。倒过来会让被唤醒者读到旧代数而重回 await，
//!    唤醒被吞（同一个坑：`agent/chat/adapter/pi_rpc/process.rs::annotate`）；
//! 3. 纯读方法用 `self.inner.lock()`，**不得**唤醒 —— 否则什么都没变也会惊动所有等待者。
//!
//! 守卫的意义在于「遗漏是静默的」：漏写一行 `bump()` 不会让任何现有测试变红，只会让
//! 队长白等满 timeout（而那恰好是 design 最不愿看到的退化：改提示词级等待）。
//!
//! # 失效脉冲（前端面板的依赖，P3）
//!
//! 同一个守卫还负责给前端发 [`crate::agent::team::events::TeamPulse`]：**任何写路径都恰好
//! 一次脉冲**（含 `?` 早退路径），读路径零次。脉冲与 `notify_waiters` 共用发射点不是巧合 ——
//! 它们观察的是同一件事实（「状态变过了」），分两处写就一定会有一处先被遗忘。
//! 正因挂在守卫里，上述「漏写是静默的」在这里不再成立：
//! `a_write_emits_exactly_one_pulse_with_a_strictly_increasing_revision` 与
//! `read_paths_emit_no_pulses_and_leave_the_revision_alone` 直接钉住这个结构事实。

use parking_lot::{Mutex, MutexGuard, RwLock};
use std::collections::HashMap;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;

use crate::agent::team::completion::advance;
use crate::agent::team::events::TeamNotifier;
use crate::agent::team::identity::preamble::MAX_PERSONA_CHARS;
use crate::agent::team::lease::{lease_expired, next_reclaim_count, should_auto_release};
use crate::agent::team::mcp::dispatch::{assignee_value, reject_control_chars};
use crate::agent::team::mcp::schema::{spec_for, ToolName};
use crate::agent::team::store::{TeamEventRecord, TeamStore};
use crate::agent::team::types::{
    Artifact, ArtifactKind, DoneVerification, MemberRole, MemberSignal, MemberState, RolePreset,
    TaskRef, Team, TeamMember, TeamState, TeamTask, TeamTaskState, Workspace,
};
use crate::common::error::AppError;

/// 审计事件类别：任务被认领。
pub const EVENT_CLAIM: &str = "claim";
/// 审计事件类别：任务状态被显式更新。
pub const EVENT_UPDATE: &str = "update";
/// 审计事件类别：队长越过 owner 判 done。
pub const EVENT_FORCE_DONE: &str = "force_done";
/// 审计事件类别：失败 / 冻结的任务被队长重试回 `pending`（人工重试 = 新预算）。
pub const EVENT_RETRY: &str = "retry";
/// 审计事件类别：租约到期，任务回到 `pending`。
pub const EVENT_RECLAIM: &str = "reclaim";
/// 审计事件类别：回收次数超限，任务被冻结。
pub const EVENT_BLOCKED: &str = "blocked";
/// 审计事件类别：成员信号引起的迁移。
pub const EVENT_SIGNAL: &str = "signal";

/// 成员凭证签发（审计只记"何时签的"，**不记明文也不记 hash**）。
pub const EVENT_ISSUE_TOKEN: &str = "issue_token";

/// 审计事件类别：一名成员被归档（进程已关 → `Offline` + 凭证作废 + 在飞任务回 `pending`）。
pub const EVENT_CLOSE_MEMBER: &str = "close_member";

/// 审计事件类别：团队进入 `Closing`（整队关闭开始）。
pub const EVENT_CLOSE_BEGIN: &str = "close_begin";

/// 审计事件类别：团队落终态 `Sealed`（`sealed_at` 写入的那一次）。
pub const EVENT_CLOSE_TEAM: &str = "close_team";

/// 审计事件类别：团队显示名被用户改过（`旧名 → 新名`）。
///
/// 与关闭类事件同族（团队级的账），但**不是**生命周期的一部分：名字不参与任何判据。
pub const EVENT_RENAME_TEAM: &str = "rename_team";

/// 审计事件类别：团队的工作区身份跟着 worktree 改名换了一段（`旧路径 → 新路径`）。
///
/// 与 [`EVENT_RENAME_TEAM`] 同族（团队级的账），但**不是**生命周期事件：地址不参与任何
/// 状态迁移，只影响下一次为该队起成员时解析哪个根。
pub const EVENT_RETARGET_WORKSPACE: &str = "retarget_workspace";

/// 审计事件类别：启动归位（把上一个进程的运行态改成事实）。
///
/// 与关闭类事件**分开**：重启不是用户动作，混进 `close_*` 会让「谁关掉了这个成员」
/// 在审计里答错。
pub const EVENT_BOOT_RECONCILE: &str = "boot_reconcile";

/// 启动归位在审计里的 actor（不是成员 id：没有任何人做过这件事）。
pub const RECONCILE_ACTOR: &str = "neeko:boot";

/// 一个团队的启动归位结果（只有真的改过才会出现在报告里）。
///
/// 仅日志消费（组合根 `format!` 打印），不是跨栈 wire 契约 —— 不派生 `Serialize`。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TeamReconcile {
    /// 团队 id。
    pub team_id: String,
    /// 被归位到 `offline` 的成员数（进程不可能跨重启存活）。
    pub members_offline: usize,
    /// 被清空凭证的成员数（撤销跨重启幽灵授权）。
    pub credentials_revoked: usize,
    /// `closing → open`：收尾者已随进程消失，这个队必须回到可操作状态。
    pub reopened: bool,
}

/// 启动归位报告：只含**真的改过**的团队（干净启动是空报告）。
///
/// 仅日志消费（组合根 `format!` 打印），不是跨栈 wire 契约 —— 不派生 `Serialize`。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BootReconcile {
    /// 有变化的团队（按 id 排序：报告不随 HashMap 迭代顺序摆动）。
    pub teams: Vec<TeamReconcile>,
}

impl BootReconcile {
    /// 有没有任何变化（组合根据此决定日志级别：干净启动不该吵）。
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.teams.is_empty()
    }
}

/// 审计事件类别：收到一次关闭**请求**（`graceful` 是否被要求）。
///
/// `graceful` 本期不兑现（没有 shutdown 协议），所以这里记的是「收到过这个意图」而不是
/// 「做过优雅收尾」—— 红线 14：审计不得声明没发生的能力。
pub const EVENT_CLOSE_REQUEST: &str = "close_request";

/// 属于「有 owner 在干活」的任务态集合 —— 租约与审批只对这些态有意义。
/// **活性即续期**：把起租时间前移到 `now`。
///
/// # 为什么租约必须能续
///
/// `claimed_at + lease_ttl` 单独用是**时长上限**，而它想表达的是**活性**（"这个成员还在
/// 干"）。没有续期，回收器一上线就会去抢健康成员手里的活：一个跑 40 分钟的任务在
/// `lease_ttl = 1800s` 处被回收，成员还在写代码、而 `reclaim_count` 已经往上加 —— 四轮
/// 之后任务进 `blocked`，可它从来没失败过。
///
/// 续期的判据只有一条：**owner 自己的活动**（`task_update` / hook 上报）。
/// 队长改别人的任务不算那个人的活性。
const fn renew_lease(task: &mut TeamTask, now: i64) {
    // 终态不续期：`done` / `failed` 的任务已经离开 active 集，`reclaim_expired` 不会再看它。
    if is_active(task.state) {
        task.claimed_at = Some(now);
    }
}

const fn is_active(state: TeamTaskState) -> bool {
    matches!(
        state,
        TeamTaskState::Claimed | TeamTaskState::InProgress | TeamTaskState::AwaitingApproval
    )
}

const fn is_terminal_task(state: TeamTaskState) -> bool {
    matches!(
        state,
        TeamTaskState::Done | TeamTaskState::Failed | TeamTaskState::Blocked
    )
}

const fn is_terminal_member(state: MemberState) -> bool {
    matches!(
        state,
        MemberState::Done | MemberState::Failed | MemberState::Offline
    )
}

/// 这个运行态是否**已经在描述当前这个进程**（恢复后不该被覆盖成 `Spawned`）。
///
/// 与 [`is_terminal_member`] 分开：`Stalled` 不是终态（它还能被信号改写），但它与终态一样
/// 是**针对某个已消失进程**的裁决。拿它当「运行态」会让 `team_resume` 之后的花名册
/// 一直显示「停滞」—— 判据写成一个穷尽 `match`（不用 `matches!`）是为了让新增的
/// `MemberState` 变体必须在这里表态。
const fn is_reporting_member_state(state: MemberState) -> bool {
    match state {
        MemberState::Spawned | MemberState::Running | MemberState::Awaiting | MemberState::Idle => {
            true
        }
        // 终态与 `Stalled` 都是「那个进程已经不在（或已不可信）」的结论。
        MemberState::Done | MemberState::Failed | MemberState::Offline | MemberState::Stalled => {
            false
        }
    }
}

/// 一个队任务板的三个计数（[`TeamManager::task_counts`]）。
///
/// 单独成类型而不是三个 `usize` 返回值：调用点看到 `counts.open` 就知道它是「未终结」，
/// 而不是「open 是第几个参数」—— 三个同型参数是最容易传反的一种签名。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TaskCounts {
    /// 板上任务总数。
    pub total: usize,
    /// 未终结的任务数（非 `done` / `failed` / `blocked`）。
    pub open: usize,
    /// 已完成的任务数。
    pub done: usize,
}

/// 内存镜像 + 共享库。
pub struct TeamManager {
    store: TeamStore,
    /// 团队共享区的**根**（`team/<team_id>/share` 的 base）。组合根传 storage 根 ——
    /// 与成员隔离配置目录、成员 env 里的 `NEEKO_TEAM_SHARE_DIR` 同一个来源；管理器对
    /// artifacts 的路径校验用它（红线 8）。默认根 = `paths::app_dir()`（生产装配）。
    share_root: PathBuf,
    inner: Mutex<Inner>,
    /// 变更唤醒句柄（`team_wait` 的等待者挂在它上面，design §4.3）。
    wake: TeamWake,
    /// 前端事件端口（**晚绑定**：启动期 hydrate 时还没有窗口，见
    /// [`TeamManager::set_notifier`]）。`None` = 还没有前端在听，静默不发。
    notifier: RwLock<Option<Arc<dyn TeamNotifier>>>,
}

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
    fn bump(&self) -> u64 {
        let rev = self.epoch.fetch_add(1, Ordering::Release) + 1;
        self.notify.notify_waiters();
        rev
    }
}

/// 写路径的锁守卫：**释放 `inner` 锁之后**才置位并唤醒等待者。
///
/// # 为什么是守卫而不是在每个方法末尾手写 `drop(inner); wake.bump();`
///
/// 漏写 = 等待者白等满 timeout，而这类缺陷在 code review 里几乎看不见（缺的是
/// **不存在**的那一行）。守卫把「先释放、后置位+notify」变成结构事实：任何拿到写锁的
/// 方法，离开作用域时一定唤醒 —— 包括 `?` 提前返回的路径（错误路径上的多余唤醒是
/// 无害的：等待者重查一次快照而已，而漏唤醒是不可恢复的）。
///
/// # 前端失效脉冲挂在这里，与唤醒同一个落点
///
/// 事件载荷是 `TeamPulse { rev }`（见 [`crate::agent::team::events`]）。它和 `notify_waiters`
/// 是同一件事实的**两个消费者**（等待者 / 面板），所以必须共用一个发射点：分成两处写，
/// 「某个写路径忘了发事件」就会变成一个只能靠肉眼发现的静默缺陷 —— 而这里漏发一次，前端
/// 面板就永久停在一个错的状态上（没有任何机制会让它自愈）。
///
/// 顺序：先放锁 → 抬代数 → 发脉冲。发脉冲时**不持任何锁**（`emit` 会走 Tauri 的 IPC 路径）。
///
/// 顺序不可颠倒：持锁 `notify_waiters()` 会让被唤醒者立刻去抢同一把锁（惊群 + 无谓
/// 竞争），而 [`TeamWake::bump`] 的契约本来就要求锁已释放。
struct WriteGuard<'a> {
    inner: Option<MutexGuard<'a, Inner>>,
    wake: &'a TeamWake,
    notifier: &'a RwLock<Option<Arc<dyn TeamNotifier>>>,
}

impl Deref for WriteGuard<'_> {
    type Target = Inner;

    fn deref(&self) -> &Inner {
        // `Drop` 之前永远 `Some`：`Drop` 是最后一步，之后不再解引用。
        match &self.inner {
            Some(inner) => inner,
            None => unreachable!("WriteGuard 的锁只在 Drop 里被取走"),
        }
    }
}

impl DerefMut for WriteGuard<'_> {
    fn deref_mut(&mut self) -> &mut Inner {
        match &mut self.inner {
            Some(inner) => inner,
            None => unreachable!("WriteGuard 的锁只在 Drop 里被取走"),
        }
    }
}

impl Drop for WriteGuard<'_> {
    fn drop(&mut self) {
        // 顺序即契约：先放锁，再置位 + 唤醒，最后发失效脉冲。
        drop(self.inner.take());
        let rev = self.wake.bump();
        // 端口先克隆出 `Arc` 再发：发脉冲时不持 `notifier` 的读锁（emit 是外部调用，
        // 持锁期间拿锁的实现方会直接死锁）。
        let listener = self.notifier.read().clone();
        if let Some(notifier) = listener {
            notifier.pulse(rev);
        }
    }
}

#[derive(Default)]
struct Inner {
    teams: HashMap<String, Team>,
    members: HashMap<String, TeamMember>,
    /// 任务镜像，键是 [`TaskRef`]（`team_id` + `id`），**不是** `id`。
    ///
    /// `t1` 在每个队都存在，所以 `HashMap<String, TeamTask>` 会让两个队的 `t1` 互相覆盖
    /// —— 症状是「改 A 队的任务，B 队的同名任务跟着变了」，而任何单队测试都发现不了。
    tasks: HashMap<TaskRef, TeamTask>,
    /// 每个成员的取证水位线（`verified` 只能由显式 `task_update(done)` / `force_done` 抬高）。
    ///
    /// 不进库：design §6 硬规则 3 说 done 的权威是任务板，所以重启后由
    /// 「该成员是否有 `done` 任务」重新推导（[`TeamManager::derive_verification`]），
    /// 不需要第二份会漂移的持久化状态。
    verification: HashMap<String, DoneVerification>,
    /// 角色库镜像（键 = 名字；真相源是 `team_role` 表，启动 hydrate，见 [`Self::load`]）。
    roles: HashMap<String, RolePreset>,
}

impl TeamManager {
    /// 用给定的库建一个空的内存镜像。
    #[must_use]
    pub fn new(store: TeamStore) -> Self {
        Self::with_share_root(store, crate::common::paths::app_dir())
    }

    /// 测试 / 隔离场景：共享区根指向给定目录（通常是 tempdir），不要往真实
    /// `~/.neeko` 里写校验用的路径。
    #[must_use]
    pub fn with_share_root(store: TeamStore, share_root: PathBuf) -> Self {
        Self {
            store,
            share_root,
            inner: Mutex::new(Inner::default()),
            wake: TeamWake::default(),
            notifier: RwLock::new(None),
        }
    }

    /// 绑定前端事件端口（**晚绑定**，组合根在端点启动前调一次）。
    ///
    /// # 为什么不是构造参数
    ///
    /// `TeamManager` 在 `AppStateWrapper` 构造期就要存在（其他域的状态都依赖它），
    /// 而 `AppHandle` 要等 `setup` 才可用 —— 构造期绑定会逼出一层 `Option<AppHandle>`
    /// 在域里的泄漏（与 `app_state.set_team_reaper` 同构：先建对象，再注入句柄）。
    ///
    /// # 为什么 `None` 是合法的静默态
    ///
    /// 启动期 hydrate（[`Self::load`]）不该发事件：那一刻没有前端窗口在听，发出去的
    /// 脉冲只会被丢弃，而「丢弃」和「没发」在日志里长得一样。所以未绑定 = 静默不发，
    /// 不是错误。
    pub fn set_notifier(&self, notifier: Arc<dyn TeamNotifier>) {
        *self.notifier.write() = Some(notifier);
    }

    /// 取一个唤醒句柄（廉价克隆：只复制两个 `Arc`）。
    ///
    /// 等待者拿到它之后**不持锁**等待，只在「快照没满足」时注册唤醒。
    #[must_use]
    pub fn wake_handle(&self) -> TeamWake {
        self.wake.clone()
    }

    /// 当前变更代数（= [`TeamWake::epoch`]，方便等待者只依赖 manager）。
    #[must_use]
    pub fn epoch(&self) -> u64 {
        self.wake.epoch()
    }

    /// 写路径的锁入口：与 `self.inner.lock()` 唯一的区别是**离开作用域时会唤醒等待者**。
    ///
    /// 只有会改动 member / task 状态的方法才允许用它；纯读一律继续用 `self.inner.lock()`
    /// —— 读操作唤醒等待者会造成「什么都没变却把所有人叫醒」的空转。
    fn lock_writing(&self) -> WriteGuard<'_> {
        WriteGuard {
            inner: Some(self.inner.lock()),
            wake: &self.wake,
            notifier: &self.notifier,
        }
    }

    /// 从库恢复（启动路径）：团队 / 成员 / 任务 / 角色库全部读进内存，取证按任务板推导。
    pub fn load(store: TeamStore, share_root: PathBuf) -> Result<Self, AppError> {
        let manager = Self::with_share_root(store, share_root);
        let teams = manager.store.list_teams()?;
        let mut members = Vec::new();
        let mut tasks = Vec::new();
        for team in &teams {
            members.extend(manager.store.list_members(&team.id)?);
            tasks.extend(manager.store.list_tasks(&team.id)?);
        }
        let roles = manager.store.list_roles()?;
        {
            let mut inner = manager.inner.lock();
            for team in teams {
                inner.teams.insert(team.id.clone(), team);
            }
            for member in members {
                inner.members.insert(member.id.clone(), member);
            }
            for task in tasks {
                inner.tasks.insert(task.key(), task);
            }
            for role in roles {
                inner.roles.insert(role.name.clone(), role);
            }
        }
        manager.recompute_all_verification();
        Ok(manager)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 角色库（persona 预设；真相源是 `team_role` 表，镜像与库在同一把锁内一起改）
    // ═══════════════════════════════════════════════════════════════════

    /// 全部角色预设（按创建时间再按名字稳定排序；纯读，不唤醒等待者）。
    #[must_use]
    pub fn list_roles(&self) -> Vec<RolePreset> {
        let mut roles: Vec<RolePreset> = self.inner.lock().roles.values().cloned().collect();
        roles.sort_by(|a, b| (a.created_at, a.name.as_str()).cmp(&(b.created_at, b.name.as_str())));
        roles
    }

    /// 按名字解析一条预设；不存在 ⇒ `NotFound` 并**列出可用名单** —— 与池子拒绝
    /// 同一模式（只说「不行」不说「有谁」，队长只能靠试）。
    pub fn resolve_role(&self, name: &str) -> Result<RolePreset, AppError> {
        let inner = self.inner.lock();
        inner.roles.get(name).cloned().ok_or_else(|| {
            let mut names: Vec<&str> = inner.roles.keys().map(String::as_str).collect();
            names.sort_unstable();
            let available = if names.is_empty() {
                "none saved yet".to_owned()
            } else {
                names.join(", ")
            };
            AppError::NotFound(format!(
                "unknown persona `{name}`; saved personas: {available}"
            ))
        })
    }

    /// 保存（新增或编辑）一条预设：先校验，再**同一把锁内**写库 + 改镜像。
    pub fn save_role(&self, mut role: RolePreset) -> Result<(), AppError> {
        role.name = role.name.trim().to_owned();
        role.preamble = role.preamble.trim().to_owned();
        validate_role(&role)?;
        {
            let mut inner = self.lock_writing();
            self.store.upsert_role(&role)?;
            inner.roles.insert(role.name.clone(), role);
        }
        Ok(())
    }

    /// 删除一条预设；不存在 ⇒ `NotFound`（不合成假成功）。
    pub fn delete_role(&self, name: &str) -> Result<(), AppError> {
        {
            let mut inner = self.lock_writing();
            if !inner.roles.contains_key(name) {
                return Err(AppError::NotFound(format!(
                    "unknown persona `{name}`; nothing to delete"
                )));
            }
            self.store.delete_role(name)?;
            inner.roles.remove(name);
        }
        Ok(())
    }

    /// 共享库（供测试与组合根）。
    #[must_use]
    pub const fn store(&self) -> &TeamStore {
        &self.store
    }

    // ═══════════════════════════════════════════════════════════════════
    // 读（不迁移状态）
    // ═══════════════════════════════════════════════════════════════════

    /// 读一个团队。
    #[must_use]
    pub fn team(&self, team_id: &str) -> Option<Team> {
        self.inner.lock().teams.get(team_id).cloned()
    }

    /// 读一名成员。
    #[must_use]
    pub fn member(&self, member_id: &str) -> Option<TeamMember> {
        self.inner.lock().members.get(member_id).cloned()
    }

    /// 读**一个团队**的全部成员（含队长、含已封存的），按 id 排序。
    ///
    /// # 为什么在 manager 上而不是让调用方 `store().list_members()`
    ///
    /// 两个读者（`view::roster` 与 `resume::resume_team`）要的是同一件事：镜像里的当前
    /// 花名册。走得库的读路径会多一次同步 I/O（要进阻塞池，红线 3），而花名册本来就是
    /// `load` 时 hydrate 进镜像的 —— 再读一次库只是把同一份事实抄两遍。
    ///
    /// 排序是**契约**：`HashMap` 的迭代顺序不稳定，而恢复报告 / 审计的顺序必须是确定的
    /// （两次调用看到两个顺序会让 diff 变成噪声）。
    #[must_use]
    pub fn members_of(&self, team_id: &str) -> Vec<TeamMember> {
        let inner = self.inner.lock();
        let mut members: Vec<TeamMember> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id)
            .cloned()
            .collect();
        members.sort_by(|a, b| a.id.cmp(&b.id));
        members
    }

    /// 读一个任务（**必须同时给队与 id**，见 [`TaskRef`]）。
    ///
    /// 签名里没有「只给 id」的形态是刻意的：`t1` 在每个队都存在，只给 id 的查询要么
    /// 需要猜一个队、要么需要遍历全部队再挑一条 —— 两种都会把「读到别队的同名任务」
    /// 变成一个随时可能发生的事故（判据：`a_task_id_is_only_unique_inside_its_team`）。
    #[must_use]
    pub fn task(&self, key: &TaskRef) -> Option<TeamTask> {
        self.inner.lock().tasks.get(key).cloned()
    }

    /// 读**全部**团队行（按 id 排序），供 `view::list_teams` 这类跨队读路径用。
    ///
    /// 只读内存镜像：团队行是 `load` 时期 hydrate 的，与库同一把锁内一起改。排序在这里做是
    /// 为了让调用方看到的是一个**稳定集合**（`HashMap` 的遍历顺序不稳定，而排序口径 ——
    /// 「最近的在前」—— 属于展示层，见 `view::list_teams`）。
    #[must_use]
    pub fn teams(&self) -> Vec<Team> {
        let inner = self.inner.lock();
        let mut teams: Vec<Team> = inner.teams.values().cloned().collect();
        teams.sort_by(|a, b| a.id.cmp(&b.id));
        teams
    }

    /// 团队的**成员数（不含队长）**。
    ///
    /// 用途只有两处，且必须同源：`team_spawn` 的上限判据与 `team_options` 的
    /// `memberCount`（队长据此算「还能加几个」）。写两份计数必然有一份把队长也算进去 ——
    /// 而那种偏差只在“刚好卡在上限”时显形。
    ///
    /// 只读内存镜像（锁内无 I/O）：花名册是 `load` 时期建的，与库同一把锁内一起改。
    /// 已 `Offline` 的成员仍计入 —— 它在花名册上占着名字与 `max_members` 的名额，
    /// 直到被 `team_close` 归档（否则一个反复起不来的 CLI 可以无限重试）。
    #[must_use]
    pub fn member_count(&self, team_id: &str) -> u32 {
        let inner = self.inner.lock();
        let count = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id && member.role == MemberRole::Worker)
            .count();
        u32::try_from(count).unwrap_or(u32::MAX)
    }

    /// 团队的**队长成员 id**（`None` = 该队没有队长行）。
    ///
    /// 真相源是 `team_member.role == Lead`，与关闭路径上的审计 `actor`（[`lead_of`]）
    /// 共用同一个判据函数（[`lead_id_in`]）—— 两处各数一遍会造出「两个队长」。
    ///
    /// 侧栏用它把“谁是队长”与 live 会话归属求交（红线 17：会话层不存队长身份，
    /// 那份副本一旦陈旧就会让侧栏接管一个已经不存在的队长会话）。
    /// 与 [`Self::member_count`] 同一种镜像读法（锁内无 I/O）。
    #[must_use]
    pub fn lead_member_id(&self, team_id: &str) -> Option<String> {
        let inner = self.inner.lock();
        lead_id_in(&inner, team_id)
    }

    /// 任务板的三个计数（`team_list` 这类**只需要数字**的读路径用它）。
    ///
    /// # 为什么不是 `tasks(team_id).len()`
    ///
    /// [`Self::tasks`] 会在锁内把整段任务行 clone 出来。对「要板视图」的调用方那是必需的，
    /// 对「要三个数字」的调用方则是把红线 4 的时间维度破了：`team_list` 每次面板脉冲都会走，
    /// 而它要的只是 `total` / `open` / `done`。
    ///
    /// 判据的口径与 `view::team_status_view` **一致**（未终结 = 非 `done` / `failed` /
    /// `blocked`），因为两处用的是同一个判据函数（[`is_terminal_task`]）。
    #[must_use]
    pub fn task_counts(&self, team_id: &str) -> TaskCounts {
        let inner = self.inner.lock();
        let mut counts = TaskCounts::default();
        for task in inner.tasks.values().filter(|task| task.team_id == team_id) {
            counts.total += 1;
            if !is_terminal_task(task.state) {
                counts.open += 1;
            }
            if task.state == TeamTaskState::Done {
                counts.done += 1;
            }
        }
        counts
    }

    /// 板上是否还有**未终结**任务指派给这个成员（`team_spawn` 的人数护栏）。
    ///
    /// 判据用同一个 [`is_terminal_task`]：`done` / `failed` / `blocked` 的任务不该再为它
    /// 起进程（那是重试/改派，属于另一条路径）。这里只答「有没有」而不返回整行 ——
    /// 调用方不需要任务内容，把整段 `TeamTask` clone 出来只是给红线 4 添一个时间维度。
    #[must_use]
    pub fn has_open_assignment(&self, team_id: &str, member_id: &str) -> bool {
        let inner = self.inner.lock();
        inner.tasks.values().any(|task| {
            task.team_id == team_id
                && !is_terminal_task(task.state)
                && task.assignee.as_deref() == Some(member_id)
        })
    }

    /// 读团队全部任务（板视图），按 id 排序。
    #[must_use]
    pub fn tasks(&self, team_id: &str) -> Vec<TeamTask> {
        let inner = self.inner.lock();
        let mut out: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|t| t.team_id == team_id)
            .cloned()
            .collect();
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }

    /// 读一名成员 **+ 它的取证水位线**，两者在**同一把锁内**取出。
    ///
    /// 分成两次读（[`Self::member`] + [`Self::verification`]）会让快照里出现自相矛盾的
    /// 组合：`claim_task` 会把取证重置为 `Unverified`，两次读之间插进一次认领就会得到
    /// 「刚认领了 t2 但取证已验证」的行 —— 而 `team_wait` 的判据正是读这两列。
    #[must_use]
    pub fn member_with_verification(
        &self,
        member_id: &str,
    ) -> Option<(TeamMember, DoneVerification)> {
        let inner = self.inner.lock();
        let member = inner.members.get(member_id)?.clone();
        let verification = inner
            .verification
            .get(member_id)
            .copied()
            .unwrap_or(DoneVerification::Unverified);
        Some((member, verification))
    }

    /// 成员的取证水位线；未知成员返回 `None`。
    #[must_use]
    pub fn verification(&self, member_id: &str) -> Option<DoneVerification> {
        let inner = self.inner.lock();
        if !inner.members.contains_key(member_id) {
            return None;
        }
        Some(
            inner
                .verification
                .get(member_id)
                .copied()
                .unwrap_or(DoneVerification::Unverified),
        )
    }

    /// 团队的审计记录（按写入顺序）。
    pub fn events(&self, team_id: &str) -> Result<Vec<TeamEventRecord>, AppError> {
        Ok(self.store.list_events(team_id)?)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 建（团队 / 成员 / 任务）
    // ═══════════════════════════════════════════════════════════════════

    /// 建队。id 冲突一律拒绝（覆盖写会静默丢掉整队状态）。
    pub fn create_team(&self, team: Team) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        self.insert_team(&mut inner, team)
    }

    /// 建队 + 队长成员，**一次写入**（「以队长身份开会话」的落库点）。
    ///
    /// # 为什么不是 `create_team` + `add_member`
    ///
    /// 两步之间失败会留下一个**没有队长**的团队：授权矩阵里所有 Lead 操作从此无人可做，
    /// 而它看起来和正常团队一样（`team_status` 里只有成员列表短一截）。一次锁内写完，
    /// 这个中间态就不存在。
    ///
    /// 拒绝条件与两个单步方法相同（id 冲突 / 队长唯一），且都由**同一组**私有 helper
    /// 裁决 —— 两处各写一遍的话，「第二个队长」这条规则的例外会出现在写入路径不同的那一侧。
    pub fn create_team_with_lead(&self, team: Team, lead: TeamMember) -> Result<(), AppError> {
        if lead.team_id != team.id {
            return Err(AppError::InvalidInput(format!(
                "lead {} belongs to team {}, not {}",
                lead.id, lead.team_id, team.id
            )));
        }
        if lead.role != MemberRole::Lead {
            return Err(AppError::InvalidInput(format!(
                "member {} must have the lead role to be created together with its team",
                lead.id
            )));
        }
        let mut inner = self.lock_writing();
        self.insert_team(&mut inner, team)?;
        self.insert_member(&mut inner, lead)
    }

    /// 加入一名成员。
    ///
    /// 一个团队**只有一个队长**（design §2 的「一名队长 + N 名成员」）：
    /// 第二个 `Lead` 被拒，否则授权矩阵会出现两个都能 `close` 的主体。
    pub fn add_member(&self, member: TeamMember) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        self.insert_member(&mut inner, member)
    }

    /// 写入一条团队行（**调用方已持锁**）。
    fn insert_team(&self, inner: &mut Inner, team: Team) -> Result<(), AppError> {
        if inner.teams.contains_key(&team.id) {
            return Err(conflict(format!("team {} already exists", team.id)));
        }
        self.store.upsert_team(&team)?;
        inner.teams.insert(team.id.clone(), team);
        Ok(())
    }

    /// 写入一条成员行（**调用方已持锁**）：团队必须存在、id 唯一、一队只有一个队长。
    fn insert_member(&self, inner: &mut Inner, member: TeamMember) -> Result<(), AppError> {
        if !inner.teams.contains_key(&member.team_id) {
            return Err(not_found(format!("team {}", member.team_id)));
        }
        if inner.members.contains_key(&member.id) {
            return Err(conflict(format!("member {} already exists", member.id)));
        }
        if member.role == MemberRole::Lead
            && inner
                .members
                .values()
                .any(|m| m.team_id == member.team_id && m.role == MemberRole::Lead)
        {
            return Err(conflict(format!(
                "team {} already has a lead",
                member.team_id
            )));
        }
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(())
    }

    /// 派活。只接受 `pending` / `proposed` 作为初态（其它状态必须由迁移到达）。
    pub fn create_task(&self, task: TeamTask) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        if !inner.teams.contains_key(&task.team_id) {
            return Err(not_found(format!("team {}", task.team_id)));
        }
        // 唯一性判据是 `(team_id, id)`：别的队的同名任务不是冲突（每个队的板都从 t1 开始）。
        if inner.tasks.contains_key(&task.key()) {
            return Err(conflict(format!("task {} already exists", task.key())));
        }
        if !matches!(task.state, TeamTaskState::Pending | TeamTaskState::Proposed) {
            return Err(invalid(format!(
                "task {} must start pending or proposed, got {:?}",
                task.key(),
                task.state
            )));
        }
        // `lease_ttl <= 0` 会让任务一被认领就到期，看起来像「成员永远在丢失任务」。
        if task.lease_ttl <= 0 {
            return Err(invalid(format!(
                "task {} lease_ttl must be positive, got {}",
                task.key(),
                task.lease_ttl
            )));
        }
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        Ok(task)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 迁移（唯一写入口）
    // ═══════════════════════════════════════════════════════════════════

    /// 认领任务（不变量 1 / 3）。
    pub fn claim_task(
        &self,
        key: &TaskRef,
        member_id: &str,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;

        // 不变量 1：只有 `pending` 可被认领。`claimed`/`in_progress` 已有 owner，
        // `blocked` 是冻结态，`proposed` 还必须先被队长 accept。
        if task.state != TeamTaskState::Pending {
            return Err(conflict(format!(
                "task {key} is {:?}, only pending can be claimed",
                task.state
            )));
        }
        // 指派闸门（v24 / R3）：有计划事实时**只有被指派者**能认领。
        //
        // 它只缩小候选集，不代替认领：下面的状态迁移与 `claimed_at` 照旧要执行。
        // 未指派（`None`）保持「谁先到谁得」—— 老任务全是 `None`，漏了这个分支会让
        // 它们再也没人能认领。
        //
        // `Conflict` 而不是 `Unsupported`：等一等 / 换个人就好（与 `target_blocked`
        // 同一类判据）。文案给出**下一步动作**（让队长改派），否则模型只能反复试探。
        if let Some(assignee) = &task.assignee {
            if assignee != member_id {
                return Err(conflict(format!(
                    "task {key} is assigned to {assignee}, not to {member_id}; ask the lead to \
                     retry it with a new assignee if ownership must move"
                )));
            }
        }
        // 跨队认领：owner 关系跨队毫无意义，且会让授权矩阵算错队伍。
        if member.team_id != task.team_id {
            return Err(conflict(format!(
                "member {member_id} belongs to {}, task {key} to {}",
                member.team_id, task.team_id
            )));
        }
        // 不变量 3：依赖必须在本队板上存在、且已 done。
        //
        // **跨队 id 不被当成依赖满足**：`depends_on` 里只有一个队内 id，所以解析时
        // 必须补上本队 —— 只按 id 找会让 A 队任务的 `t1` 被 B 队的 `t1` 满足
        // （判据：`depends_on_resolves_inside_the_team`）。
        // 「依赖不存在」抛 NotFound 而不是 Conflict：那是数据缺陷，不是瞬时冲突。
        for dependency in &task.depends_on {
            let dep_key = TaskRef::new(task.team_id.clone(), dependency.as_str());
            let dep = inner
                .tasks
                .get(&dep_key)
                .ok_or_else(|| not_found(format!("dependency {dep_key}")))?;
            if dep.state != TeamTaskState::Done {
                return Err(conflict(format!(
                    "dependency {dep_key} is {:?}, not done",
                    dep.state
                )));
            }
        }

        task.state = TeamTaskState::Claimed;
        task.owner = Some(member.id.clone());
        task.claimed_at = Some(now);

        // 取证按任务重置：上一件任务的 `Verified` 不得延续到新任务。
        // 否则「成员完成过 t1」会让 t2 在还没声明前就显示「已验证」——
        // 那正是「完成的唯一权威是任务板」要禁止的事。
        inner
            .verification
            .insert(member.id.clone(), DoneVerification::Unverified);

        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            member_id,
            EVENT_CLAIM,
            Some(task.id.clone()),
            None,
        )?;
        Ok(task)
    }

    /// 改任务的 `workspace`（不变量 5：`state != pending` 后不可变）。
    pub fn set_task_workspace(
        &self,
        key: &TaskRef,
        workspace: Workspace,
        actor: &str,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;

        // 不变量 5：一旦被认领，workspace 就是成员的 cwd —— 改它等于让产物落在
        // 一个没人看过的地方。只允许在 `pending` 时指定。
        if task.state != TeamTaskState::Pending {
            return Err(conflict(format!(
                "task {key} is {:?}, workspace is immutable after claim",
                task.state
            )));
        }

        task.workspace = workspace;
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            actor,
            EVENT_UPDATE,
            Some(task.id.clone()),
            Some("workspace".to_owned()),
        )?;
        Ok(task)
    }

    /// 显式更新任务状态（L2）。**只有 owner 能改自己的任务**。
    ///
    /// `summary` 为 `Some` 时更新摘要，`None` 时保持原值（不提供「清空」语义：
    /// 摘要被清掉会让板上那一行失去唯一上下文）。
    pub fn update_task(
        &self,
        key: &TaskRef,
        actor: &str,
        new_state: TeamTaskState,
        summary: Option<&str>,
        artifacts: Option<&[Artifact]>,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let actor_member = inner
            .members
            .get(actor)
            .cloned()
            .ok_or_else(|| not_found(format!("member {actor}")))?;

        // 不变量 2：`done`（以及 failed 等一切显式声明）只能由 owner 触达。
        // 队长越过 owner 的唯一路径是 [`Self::force_done`]，那条路径会记审计。
        if task.owner.as_deref() != Some(actor) {
            return Err(conflict(format!(
                "task {key} is owned by {:?}, not {actor}",
                task.owner
            )));
        }
        // 吸收态：已完成的判死不可撤销（否则「done」可以被悄悄改回进行中）。
        if is_terminal_task(task.state) {
            return Err(conflict(format!("task {key} is already {:?}", task.state)));
        }
        // 合法目标态：owner 能做的只有「继续/等审批/完成/失败」。
        // `pending`/`claimed`/`blocked` 由系统或队长路径负责，`proposed` 是另一种起点。
        if !matches!(
            new_state,
            TeamTaskState::InProgress
                | TeamTaskState::AwaitingApproval
                | TeamTaskState::Done
                | TeamTaskState::Failed
        ) {
            return Err(invalid(format!(
                "owner cannot move task {key} to {new_state:?}"
            )));
        }
        // 任务必须真的在 owner 手里（`pending` 先 claim，`proposed` 先 accept）。
        if !is_active(task.state) {
            return Err(conflict(format!(
                "task {key} is {:?}, claim it first",
                task.state
            )));
        }

        // R3：summary 超限在**入口拒绝**（不是静默截断）—— 拒绝文案给出可行动的下一步
        // （写进共享区，artifacts 带路径，summary 只留结论）。恰好等于上限通过（闭区间）。
        // 校验在锁内做不了 I/O 之外的事，纯长度判定无副作用。
        if let Some(summary) = summary {
            Self::ensure_summary_fits(summary)?;
        }
        task.state = new_state;
        if let Some(summary) = summary {
            task.summary = Some(summary.to_owned());
            // 新写入不再产生截断：能写进来就是没截（store 层的 clamp 降级为兜底）。
            task.summary_truncated = false;
        }
        // R2：artifacts 是**声明当前产物集的增量**（追加 + 按 (kind, value) 去重）——
        // 逐轮汇报不丢早先引用过的路径；`None` = 本轮不动既有产物。
        if let Some(incoming) = artifacts {
            self.validate_artifacts(&inner, &task.team_id, incoming)?;
            if incoming.is_empty() {
                // 空数组 = 声明「当前产物集为空」：显式清空，不是 no-op。
                task.artifacts.clear();
            } else {
                for artifact in incoming {
                    if !task.artifacts.contains(artifact) {
                        task.artifacts.push(artifact.clone());
                    }
                }
            }
        }
        // 显式更新本身就是活性证据（见 `renew_lease`）。
        renew_lease(&mut task, now);

        if new_state == TeamTaskState::Done {
            inner
                .verification
                .insert(actor_member.id.clone(), DoneVerification::Verified);
        }
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            actor,
            EVENT_UPDATE,
            Some(task.id.clone()),
            Some(format!("state={new_state:?} at={now}")),
        )?;
        Ok(task)
    }

    /// 队长越过 owner 判 `done`，**必须记审计**（不变量 2）。
    pub fn force_done(
        &self,
        key: &TaskRef,
        actor: &str,
        reason: &str,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let lead = inner
            .members
            .get(actor)
            .cloned()
            .ok_or_else(|| not_found(format!("member {actor}")))?;

        // 授权矩阵（design §3.2）：只有本队队长能 force_done。
        if lead.role != MemberRole::Lead || lead.team_id != task.team_id {
            return Err(conflict(format!(
                "member {actor} is not the lead of {}",
                task.team_id
            )));
        }
        // 只有「在干活」的任务能被判死：`pending` 没人做过，终态不该被改写。
        if !is_active(task.state) {
            return Err(conflict(format!(
                "task {key} is {:?}, cannot force_done",
                task.state
            )));
        }

        let previous = format!("{:?} owner={:?}", task.state, task.owner);
        task.state = TeamTaskState::Done;
        if let Some(owner) = &task.owner {
            inner
                .verification
                .insert(owner.clone(), DoneVerification::Verified);
        }
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            &lead.id,
            EVENT_FORCE_DONE,
            Some(task.id.clone()),
            Some(format!("{previous} reason={reason} at={now}")),
        )?;
        Ok(task)
    }

    /// 重试一个**失败或冻结**的任务：放回 `pending`，预算清零（R1-R3，2026-11-13 裁决）。
    ///
    /// # 状态门与「预算」语义
    ///
    /// 允许的起点只有 `failed` / `blocked`：前者是成员显式声明的失败，后者是自动回收
    /// 超限后的冻结（自动回收对它已永久关闭，人工重试是唯一出路）。`done` 拒绝 ——
    /// 重开等于撤销「完成」这一声明，正确动作是建新任务并声明依赖；其余在飞态
    /// （`pending` / `claimed` / `in_progress` / `awaiting_approval` / `proposed`）
    /// 不是「失败了」，重试它们只会把还活着的活搅乱。
    ///
    /// `reclaim_count = 0` 是**人工重试 = 新预算**：计数衡量的是「这块板自己反复失败」，
    /// 人已经介入并做了裁决，让旧计数压着新尝试只会逼用户重建任务、丢掉上下文。
    /// 归零之后仍受 [`MAX_RECLAIM_COUNT`] 约束 —— 重试不引入无限重试（R6）。
    ///
    /// `summary` / `body`（以及未改派时的 `assignee`）一律不动：交接内容是重试的
    /// 价值本身。
    ///
    /// # 改派校验只有一份
    ///
    /// `assignee` 的寻址与校验（本队成员 / 计划成员 `name@{team}`）在
    /// [`crate::agent::team::mcp::dispatch::assignee_value`] —— `task_create` 的必填
    /// 指派与这里的可选改派共用同一实现，本地命令不再需要第二份。它在**锁外**调用：
    /// 它自己要读成员镜像，在写锁内调它会死锁。
    pub fn retry_task(
        &self,
        key: &TaskRef,
        actor: &str,
        assignee: Option<&str>,
        now: i64,
    ) -> Result<TeamTask, AppError> {
        // R3 改派：先在锁外校验（它内部读镜像；写锁内调用 = 同线程读锁死锁）。
        let assignee = match assignee {
            None => None,
            Some(raw) => Some(assignee_value(
                self,
                &key.team_id,
                spec_for(ToolName::TaskRetry).wire,
                raw,
            )?),
        };
        let mut inner = self.lock_writing();
        let mut task = inner
            .tasks
            .get(key)
            .cloned()
            .ok_or_else(|| not_found(format!("task {key}")))?;
        let actor_member = inner
            .members
            .get(actor)
            .cloned()
            .ok_or_else(|| not_found(format!("member {actor}")))?;

        // 授权矩阵（design §3.2）：只有本队队长能重试。MCP 侧另有逐格授权；manager
        // 侧与 `force_done` 同一条判据 —— 本地命令与工具面共用它，谁都不能绕开。
        if actor_member.role != MemberRole::Lead || actor_member.team_id != task.team_id {
            return Err(conflict(format!(
                "member {actor} is not the lead of {}",
                task.team_id
            )));
        }
        // 状态门：`done` 单独一条文案（它要指出「建新任务」这个可行动的下一步），
        // 其余非 failed/blocked 一条总述 —— 两者都是 `Conflict`（等一等 / 换个动作就好）。
        let previous = task.state;
        if previous == TeamTaskState::Done {
            return Err(conflict(format!(
                "task {key} is done; done is final — create a new task with \
                 `task_create` and declare `depends_on` on this one instead of reopening it"
            )));
        }
        if !matches!(previous, TeamTaskState::Failed | TeamTaskState::Blocked) {
            return Err(conflict(format!(
                "task {key} is {previous:?}; only failed/blocked tasks can be retried"
            )));
        }
        if let Some(assignee) = assignee {
            task.assignee = Some(assignee);
        }

        task.state = TeamTaskState::Pending;
        task.owner = None;
        task.claimed_at = None;
        task.reclaim_count = 0;
        // summary 与 `summary_truncated` 一律不动：重试的价值就是交接内容原样留给下一个人
        // —— 老行（曾被静默截断）的标记也不能被一次无关的重写洗掉。
        self.store.upsert_task(&task)?;
        inner.tasks.insert(task.key(), task.clone());
        self.audit(
            &mut inner,
            &task.team_id,
            actor,
            EVENT_RETRY,
            Some(task.id.clone()),
            Some(format!("{previous:?} → pending at={now}")),
        )?;
        Ok(task)
    }

    /// R3：summary 的 4 KiB 上限在**写入入口拒绝**（不是静默截断）。
    ///
    /// 文案给出可行动的下一步：长内容写进共享区（成员 env 里的 `NEEKO_TEAM_SHARE_DIR`），
    /// 用 `task_update` 的 `artifacts`（kind `"path"`）带路径，summary 只留结论。
    /// 恰好等于上限通过（闭区间 —— 「正好 4 KiB 的结论」是合法的）。
    fn ensure_summary_fits(summary: &str) -> Result<(), AppError> {
        if summary.len() <= crate::agent::team::store::SUMMARY_MAX_BYTES {
            return Ok(());
        }
        Err(AppError::InvalidInput(format!(
        "summary is {} bytes, over the {}-byte hard cap. Keep the summary to a conclusion only, \
         and hand off long content by reference: write the details into the team share area \
         (${}) and attach the file path via `task_update` `artifacts` (kind \"path\")",
        summary.len(),
        crate::agent::team::store::SUMMARY_MAX_BYTES,
        crate::agent::team::identity::TEAM_SHARE_DIR_ENV,
    )))
    }

    /// R2 / 红线 8：`path` 类 artifacts 必须是**绝对路径**，canonicalize 之后必须落在允许根
    /// （团队根 / 共享区）之内；`commit` / `pull_request` 只做非空校验。相对路径明确拒绝 ——
    /// 「按 cwd 猜」会把同一个文件在两个成员嘴里变成两个身份。
    ///
    /// I/O（canonicalize）在 manager 的调用方都已在阻塞池里（红线 3）；共享区根取
    /// [`TeamManager` 的 `share_root`](Self::with_share_root)，与执行层的 provisioning 同源。
    fn validate_artifacts(
        &self,
        inner: &Inner,
        team_id: &str,
        artifacts: &[Artifact],
    ) -> Result<(), AppError> {
        let team = inner
            .teams
            .get(team_id)
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        // 根也走 canonicalize（红线 8 的同一条）：macOS 上 `/var/...` 与 `/private/var/...`
        // 是同一个目录的两种字符串身份，不规范化就是「成员写进了团队根却被判越界」。
        let team_root =
            std::fs::canonicalize(&team.project_path).unwrap_or_else(|_| team.project_path.clone());
        let share_dir = crate::common::paths::team_share_dir_under(&self.share_root, team_id);
        let share_root = std::fs::canonicalize(&share_dir).ok();
        for artifact in artifacts {
            match artifact.kind {
                ArtifactKind::Commit | ArtifactKind::PullRequest => {
                    if artifact.value.trim().is_empty() {
                        return Err(AppError::InvalidInput(format!(
                            "artifact value for kind `{:?}` must be non-empty",
                            artifact.kind
                        )));
                    }
                }
                ArtifactKind::Path => {
                    let raw = Path::new(&artifact.value);
                    if !raw.is_absolute() {
                        return Err(AppError::InvalidInput(format!(
                        "artifact path `{}` must be absolute (relative paths are rejected — the \
                         member's cwd is not part of the contract); write it under the team root \
                         or the share area (${})",
                        artifact.value,
                        crate::agent::team::identity::TEAM_SHARE_DIR_ENV,
                    )));
                    }
                    let resolved = std::fs::canonicalize(raw).map_err(|err| {
                        AppError::InvalidInput(format!(
                        "artifact path `{}` does not exist ({err}): reference a file you actually \
                         wrote, under the team root or the share area (${})",
                        artifact.value,
                        crate::agent::team::identity::TEAM_SHARE_DIR_ENV,
                    ))
                    })?;
                    let under_share = share_root
                        .as_ref()
                        .is_some_and(|root| resolved.starts_with(root));
                    if !resolved.starts_with(&team_root) && !under_share {
                        return Err(AppError::InvalidInput(format!(
                        "artifact path `{}` resolves outside the allowed roots (team root {} or \
                         the share area {})",
                        artifact.value,
                        team_root.display(),
                        share_dir.display(),
                    )));
                    }
                }
            }
        }
        Ok(())
    }

    /// 为成员签发一个新凭证：**明文只返回给调用方一次**，库里只留 `sha256`。
    ///
    /// # 为什么签发不在 `mcp::dispatch` 里
    ///
    /// 工具的返回值会进模型上下文（`tools/call` 的 `content[0].text`），进而进会话
    /// transcript 与导出。明文 token 一旦出现在那里，就等于把成员凭证写进了对话历史 ——
    /// 与 design §3.1「明文只在下发的 MCP 配置里出现一次」直接冲突。
    ///
    /// 所以 `team_spawn` 只建成员（`token_hash` 为空 ⇒ **不可认证**），凭证由执行层
    /// （真正写 MCP 配置、真正起 PTY 的那一层）在这里取一次并用掉。
    ///
    /// # 重复调用
    ///
    /// 会**轮换**：旧凭证立即失效（旧 hash 被覆盖）。执行层重试时因此不会留下两把能用的钥匙。
    pub fn issue_token(&self, member_id: &str, now: i64) -> Result<String, AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;

        let token = crate::agent::team::identity::new_token();
        member.token_hash = crate::agent::team::identity::hash_token(&token);
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member.clone());

        // 审计只记事实，不记明文也不记 hash：`team_event` 会被导出做排查。
        self.audit(
            &mut inner,
            &member.team_id,
            member_id,
            EVENT_ISSUE_TOKEN,
            Some(member_id.to_owned()),
            Some(format!("rotated at={now}")),
        )?;
        Ok(token)
    }

    /// 抬高成员的上报单调水位线（`seq` 去重，design §7.2 / AC12）。返回 `true` = 已接受。
    ///
    /// # 为什么比较在 manager 而不在观察者
    ///
    /// 水位线是 `TeamMember.last_seq` —— 它同时存在内存镜像与库里，二者必须在**同一把锁内**
    /// 一起改（否则下一帧读到旧水位线，去重失效）。所以判定 + 写库 + 写镜像只能在这里。
    ///
    /// 单调性在本方法内兜底（`seq <= last_seq` 一律不变），即便调用方算错了也不会让水位线倒退。
    /// 陈旧上报连此落一条 audit：否则「为什么收到信号却没反应」在审计上无从解释。
    pub fn note_signal_seq(&self, member_id: &str, seq: u64) -> Result<bool, AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        if seq <= member.last_seq {
            let (team_id, watermark) = (member.team_id.clone(), member.last_seq);
            self.audit(
                &mut inner,
                &team_id,
                member_id,
                EVENT_SIGNAL,
                Some(member_id.to_owned()),
                Some(format!("stale seq={seq} watermark={watermark}")),
            )?;
            return Ok(false);
        }
        member.last_seq = seq;
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(true)
    }

    /// 记录成员的**原生会话 id**（hook 上报的 `agent_session_id`）。
    ///
    /// 只在首次见到时写（同一成员的 native id 稳定，重写无意义）；成员已死也照样记 ——
    /// 它正是「已退出成员仍可打开历史会话」的依据。返回 `true` = 本次写入了新值。
    pub fn note_agent_session_id(
        &self,
        member_id: &str,
        native_session_id: &str,
    ) -> Result<bool, AppError> {
        let trimmed = native_session_id.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        if member.agent_session_id.as_deref() == Some(trimmed) {
            return Ok(false);
        }
        member.agent_session_id = Some(trimmed.to_owned());
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(true)
    }

    /// 应用一条成员信号（观察者的唯一入口；P1.5 只负责 `HookEvent → MemberSignal`）。
    ///
    /// 迁移一律走 [`advance`]：本方法不含任何状态判据，所以「Idle 不升级为 Done」这类
    /// 硬规则只有一处实现。
    pub fn observe_signal(
        &self,
        member_id: &str,
        signal: MemberSignal,
        now: i64,
    ) -> Result<MemberState, AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;

        // 该成员名下所有「在干活」的任务；没有任务时用惰性态 `Pending` 作为替身
        // （`advance` 对 Pending 的任何信号都是不动的，任务侧因此不会有副作用）。
        let mut owned: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|t| t.owner.as_deref() == Some(member_id) && is_active(t.state))
            .cloned()
            .collect();
        owned.sort_by(|a, b| a.id.cmp(&b.id));

        let targets: Vec<Option<TeamTask>> = if owned.is_empty() {
            vec![None]
        } else {
            owned.into_iter().map(Some).collect()
        };

        let mut verification = inner
            .verification
            .get(member_id)
            .copied()
            .unwrap_or(DoneVerification::Unverified);

        for target in targets {
            let task_state = target.as_ref().map_or(TeamTaskState::Pending, |t| t.state);
            let (next_member, next_task, next_verification) =
                advance(member.state, task_state, verification, signal);
            member.state = next_member;

            // 取证只由**在飞任务**驱动。
            //
            // 没有在飞任务时（典型：任务已 `done`，这是迟到/重复的 `turn_completed`），
            // `Pending` 只是占位 —— 若也让它改写取证，L1（回合结束）就能撤回
            // L2（显式声明）的裁决，直接把 `Verified` 抹成 `Unverified`。
            // 方向恰好反了：一个人已经声明过做完，不能因为又说了句「我说完了」就变成未声明。
            if target.is_some() {
                verification = next_verification;
            }

            if let Some(mut task) = target {
                let before = task.claimed_at;
                task.state = next_task;
                // 活性信号即使不改状态（`InProgress → InProgress`）也要续期，否则一个
                // 持续干活但一直不声明状态的成员会被回收器当成死人；而 `Exited` / `Failed`
                // **不能**续期 —— 那会让「已经死了」再拖满一个 `lease_ttl`（AC3 的反方向）。
                if signal.is_liveness() {
                    renew_lease(&mut task, now);
                }
                if task.state != task_state || task.claimed_at != before {
                    self.store.upsert_task(&task)?;
                    inner.tasks.insert(task.key(), task);
                }
            }
        }

        inner.verification.insert(member.id.clone(), verification);
        self.store.upsert_member(&member)?;
        let team_id = member.team_id.clone();
        inner.members.insert(member.id.clone(), member.clone());
        self.audit(
            &mut inner,
            &team_id,
            &member.id,
            EVENT_SIGNAL,
            Some(member.id.clone()),
            Some(format!("{signal:?} → {:?} at={now}", member.state)),
        )?;
        Ok(member.state)
    }

    /// 回收过期租约（不变量 4 / AC3）。
    ///
    /// 返回被回收（含被冻结）的任务的 [`TaskRef`]（不是裸 id —— `t1` 在别的队也存在）。
    /// 过期任务的 owner 若不是终态，成员落 `Stalled`
    /// —— design §2.1 的「任意 ──lease 到期──▶ Stalled」。
    pub fn reclaim_expired(&self, now: i64) -> Result<Vec<TaskRef>, AppError> {
        let mut inner = self.lock_writing();
        let mut expired: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|t| is_active(t.state))
            .filter(|t| match t.claimed_at {
                Some(claimed_at) => lease_expired(claimed_at, t.lease_ttl, now),
                // 活跃态却没有起租时间 = 写坏了。当作已到期回收，而不是永久卡住。
                None => true,
            })
            .cloned()
            .collect();
        // 回收是**跨队**的一拍：排序必须带上 `team_id`，否则两个队的 `t1` 谁先谁后取决于
        // `HashMap` 的遍历顺序，而审计行的次序就不再稳定。
        expired.sort_by(|a, b| (&a.team_id, &a.id).cmp(&(&b.team_id, &b.id)));

        let mut reclaimed = Vec::new();
        for mut task in expired {
            let previous_owner = task.owner.clone();
            let count = next_reclaim_count(task.reclaim_count);
            let release = should_auto_release(count);

            // 不变量 4：超过上限就冻结，而不是继续回到 `pending` 等人再抢一次。
            // 「冻结」= 离开 active 态 ⇒ 后续任何 `reclaim_expired` 都不会再碰它。
            task.state = if release {
                TeamTaskState::Pending
            } else {
                TeamTaskState::Blocked
            };
            task.owner = None;
            task.claimed_at = None;
            task.reclaim_count = count;

            self.store.upsert_task(&task)?;
            inner.tasks.insert(task.key(), task.clone());
            reclaimed.push(task.key());

            let kind = if release {
                EVENT_RECLAIM
            } else {
                EVENT_BLOCKED
            };
            self.audit(
                &mut inner,
                &task.team_id,
                "system",
                kind,
                Some(task.id.clone()),
                Some(format!("reclaim_count={count} at={now}")),
            )?;

            if let Some(owner_id) = previous_owner {
                self.stall_member(&mut inner, &owner_id)?;
            }
        }
        Ok(reclaimed)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 关闭（单成员 / 整队）—— 两相位的「归档」那一半
    // ═══════════════════════════════════════════════════════════════════

    /// 记录一次关闭**请求**（决定层已经校验完目标之后调）。
    ///
    /// # 为什么单独一条审计
    ///
    /// `graceful` 的值只对这个事实有意义：本期没有 shutdown 协议，能否优雅收尾**不是**
    /// 状态迁移。把它塞进 `close_member` 的 detail 会让人以为「那次关闭是优雅的」——
    /// 而它只是「被要求过」。审计行是唯一能区分这两者的地方。
    ///
    /// # 它是**写路径**（用 `lock_writing()`，不是 `inner.lock()`）
    ///
    /// 它确实不改内存镜像，但它要写库（审计行）—— 而「写库」这件事的观察面不是内存镜像，
    /// 是**面板与等待者**：审计是抽屉里的事件流，一条新事件出现却不发脉冲，抽屉就会停在
    /// 旧列表上（用户的观感是「我点了关闭，什么都没发生」）。先用读锁再写库则更糟：那把锁
    /// 没有守卫，`?` 早退时连一次脉冲都不会有，而这类遗漏在所有行为测试里都是静默的。
    ///
    /// 判据：`recording_a_close_request_emits_exactly_one_pulse`。
    pub fn record_close_request(
        &self,
        team_id: &str,
        member_id: Option<&str>,
        graceful: bool,
        now: i64,
    ) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let actor = lead_of(&inner, team_id);
        self.audit(
            &mut inner,
            team_id,
            &actor,
            EVENT_CLOSE_REQUEST,
            member_id.map(str::to_owned),
            Some(format!("graceful={graceful} at={now}")),
        )
    }

    /// 恢复一名成员的**运行态**：终态（`offline` / `done` / `failed`）回到 `spawned`。
    ///
    /// # 为什么必须写这一下
    ///
    /// 新起的进程并不 `offline`，但成员行上还留着重启前归位写的 `offline`。不写回
    /// `spawned` 会有两个后果：`finish_team_close` 会把一个**正在跑**的成员当成「已经死了」，
    /// 于是在关队时提前 seal（进程还在、团队已封存）；花名册也会把一个活会话显示成离线。
    ///
    /// 三条边界：
    ///
    /// | 情形 | 行为 |
    /// | --- | --- |
    /// | 已经在描述**当前进程**（`spawned` / `running` / `awaiting` / `idle`） | **no-op**（重复恢复幂等，不写库不审计） |
    /// | 已封存（`sealed_at` 有值） | **no-op**：封存是用户意图，恢复不得把它翻回运行态 |
    /// | 终态**或 `stalled`**，且未封存 | `state = spawned` + 一条 `resume_member` 审计 |
    ///
    /// `stalled` 必须与终态同侧：它是**活性裁决**（「这么久没说话」），而恢复起的是一个
    /// 新进程 —— 留着旧裁决会让花名册一直显示「停滞」，而那个判断针对的进程早已不在。
    ///
    /// `token_hash` **不在这里动**：凭证由 `CredentialLedger::admit` 在起进程的同一个
    /// 动作里签发（“签发 + 认门”是一个动作，见 `execution::CredentialLedger` 的文档）。
    pub fn mark_member_resumed(&self, member_id: &str, now: i64) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        // 封存后的成员永远不是「可恢复的」：即使有人错把它交给本函数，也不得把用户
        // 关掉的成员翻回运行态（判据 `resume_never_clears_the_seal`）。
        if member.sealed_at.is_some() || is_reporting_member_state(member.state) {
            return Ok(());
        }
        let native = member
            .agent_session_id
            .clone()
            .unwrap_or_else(|| "-".to_owned());
        member.state = MemberState::Spawned;
        // 库先写、镜像后改（与本文件其它写路径同一纪律）。
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member.clone());
        self.audit(
            &mut inner,
            &member.team_id,
            crate::agent::team::resume::LOCAL_ACTOR,
            crate::agent::team::resume::EVENT_RESUME_MEMBER,
            Some(member.id.clone()),
            Some(format!("native={native} → Spawned at={now}")),
        )?;
        Ok(())
    }

    /// 记一条 `team_resume` 的流水账（一次调用**恰好一条**，detail 由调用方拼好）。
    ///
    /// 与 [`Self::mark_member_resumed`] 分开：那份是逐成员的事实（台账），这份是**这次动作**
    /// 的全景（谁被跳过、谁只能新开、谁起不来）。写在循环之后，所以它不会在逐成员失败时
    /// 丢掉 —— 一个成员起不来不能让整次恢复连记录都没了。
    pub fn record_team_resume(&self, team_id: &str, detail: String) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        if !inner.teams.contains_key(team_id) {
            return Err(not_found(format!("team {team_id}")));
        }
        self.audit(
            &mut inner,
            team_id,
            crate::agent::team::resume::LOCAL_ACTOR,
            crate::agent::team::resume::EVENT_RESUME_TEAM,
            None,
            Some(detail),
        )
    }

    /// 成员关闭成功后的归档：`MemberState → Offline` + `sealed_at` 落定 + 凭证立即作废，
    /// 在飞任务回 `pending`。
    ///
    /// 返回被释放（回到 `pending`）的任务的 [`TaskRef`]（不是裸 id —— `t1` 在别的队也有）。
    ///
    /// # 调用顺序是契约（design §7.1）
    ///
    /// 只允许在**进程已经关掉之后**调（`MemberExecutor::close` 成功之后）。反过来会出现
    /// 「成员行已 `Offline`、PTY 还活着」的窗口：域侧认为它已消失，而 terminal 域里那个
    /// 会话还在跑，谁也不会去收。
    ///
    /// # 为什么不加 `reclaim_count`
    ///
    /// `reclaim_count` 是**失败**判据（`> MAX_RECLAIM_COUNT → blocked`），不是操作计数。
    /// 手动关队不是任务失败 —— 让它替人的决定背锅会让「这个任务反复失败」这个指标失去
    /// 意义。`reclaim_expired` 那条路仍然 +1，两者**不可合并**。
    ///
    /// # 凭证
    ///
    /// `token_hash` 被清空 ⇒ 身份表（从库组装、过滤空 hash）里不再有这个成员 ⇒
    /// 旧 token 下一次请求就是 401。清空与「让门重新组装」是两个动作：后者是端口的
    /// 责任（`CredentialLedger::refresh`），因为只有端点持有身份表与门。
    ///
    /// # 幂等
    ///
    /// 对已 `Offline` 且凭证已空的成员再调一次是**一次空操作**（不重复写行、不重复审计）。
    /// 这使「整队关闭失败后重试」不会在审计里制造噪音。
    ///
    /// # 队长
    ///
    /// 队长成员**不允许**走这条（关队长 = 关队）：返回 `InvalidInput` 并指向整队关闭。
    pub fn finish_member_close(&self, member_id: &str, now: i64) -> Result<Vec<TaskRef>, AppError> {
        let mut inner = self.lock_writing();
        let member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        if member.role == MemberRole::Lead {
            return Err(invalid(format!(
                "member `{member_id}` is the lead of team `{}`; closing the lead is closing the \
                 team — call `team_close` without `member_id` (that path archives the lead too)",
                member.team_id
            )));
        }
        let actor = lead_of(&inner, &member.team_id);
        self.archive_member(&mut inner, member_id, &actor, "member_close", now)
    }

    /// 整队进入关闭中：`Open → Closing`，返回**需要关进程**的成员 id（worker 全部）。
    ///
    /// # 为什么返回全部 worker（含已 `Offline` 的）
    ///
    /// `Offline` 只说明「上一次判定它死了」，不说明那个会话在 terminal 域里真的不在了
    /// —— 那是 terminal 域的事实，本域看不到。把它们一并交出去（`close` 是幂等的）
    /// 就得到一条**安全的重复路径**：整队关闭可以反复调，每次都把「没有进程」这个事实
    /// 重新确认一遍。
    ///
    /// 队长**不在**返回列表里：它的进程就是发起这次调用的那个会话，从内部关掉它等于在
    /// 应答途中杀掉调用方。队长行由 [`Self::finish_team_close`] 随团队一起归档。
    ///
    /// # 幂等
    ///
    /// 已 `Sealed` 的团队返回空列表（没有进程可关，也不重复写 `sealed_at`）；
    /// 已在 `Closing` 的团队返回同样的目标集，且**不重复写审计**。
    pub fn begin_team_close(&self, team_id: &str, now: i64) -> Result<Vec<String>, AppError> {
        let mut inner = self.lock_writing();
        let mut team = inner
            .teams
            .get(team_id)
            .cloned()
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        if team.state == TeamState::Sealed {
            return Ok(Vec::new());
        }

        let mut targets: Vec<String> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id && member.role == MemberRole::Worker)
            .map(|member| member.id.clone())
            .collect();
        targets.sort();

        if team.state == TeamState::Open {
            team.state = TeamState::Closing;
            self.store.upsert_team(&team)?;
            inner.teams.insert(team.id.clone(), team.clone());
            let actor = lead_of(&inner, team_id);
            self.audit(
                &mut inner,
                team_id,
                &actor,
                EVENT_CLOSE_BEGIN,
                Some(team_id.to_owned()),
                Some(format!(
                    "open → closing targets=[{}] at={now}",
                    targets.join(",")
                )),
            )?;
        }
        Ok(targets)
    }

    /// 所有成员都关完之后落终态：`Closing → Sealed` + `sealed_at`，队长行一并归档。
    ///
    /// # 拒绝条件
    ///
    /// - 团队还 `Open` ⇒ `Conflict`（跳过 `begin_team_close` 会让「先关进程、再落终态」
    ///   这个顺序失去保障 —— 那正是「成员行已归档、会话还活着」的路径）；
    /// - 还有 worker 不是 `Offline` ⇒ `Conflict` 并点名它们（否则会出现「团队已封存、成员还活着」）。
    ///
    /// # 幂等
    ///
    /// 已 `Sealed` ⇒ `Ok(())`，**不重写** `sealed_at`（第一次封存的时刻是事实）。
    pub fn finish_team_close(&self, team_id: &str, now: i64) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let mut team = inner
            .teams
            .get(team_id)
            .cloned()
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        match team.state {
            TeamState::Sealed => return Ok(()),
            TeamState::Open => {
                return Err(conflict(format!(
                    "team `{team_id}` is open; it must enter `closing` before it can be sealed \
                     (call `team_close` — that path closes members first)"
                )))
            }
            TeamState::Closing => {}
        }

        let mut open: Vec<String> = inner
            .members
            .values()
            .filter(|member| {
                member.team_id == team_id
                    && member.role == MemberRole::Worker
                    && member.state != MemberState::Offline
            })
            .map(|member| member.id.clone())
            .collect();
        open.sort();
        if !open.is_empty() {
            return Err(conflict(format!(
                "team `{team_id}` still has members that are not offline: {}; it stays in \
                 `closing` until they are",
                open.join(", ")
            )));
        }

        let actor = lead_of(&inner, team_id);
        // 队长随团队归档：它的进程是**发起方**（关它等于在应答途中杀掉调用方），
        // 所以这里只做状态迁移与凭证作废 —— 进程的收尾归 app 的关闭协议 / 面板。
        let leads: Vec<String> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id && member.role == MemberRole::Lead)
            .map(|member| member.id.clone())
            .collect();
        for lead in leads {
            self.archive_member(&mut inner, &lead, &actor, "team_close", now)?;
        }

        team.state = TeamState::Sealed;
        team.sealed_at = Some(now);
        self.store.upsert_team(&team)?;
        inner.teams.insert(team.id.clone(), team.clone());
        self.audit(
            &mut inner,
            team_id,
            &actor,
            EVENT_CLOSE_TEAM,
            Some(team_id.to_owned()),
            Some(format!("closing → sealed sealed_at={now}")),
        )?;
        Ok(())
    }

    /// **永久删除**一个已关闭的团队（面板的「删除」入口）。
    ///
    /// # 为什么只允许 `closed`
    ///
    /// 删除是**不可逆**的：行没了，成员、任务、审计一起没了，`team_list` 再也看不到它。
    /// 而 `active` / `closing` 的队背后是**还在跑的进程**（`closing` 正是「还有成员关不掉」）
    /// —— 把那种队删掉，就是把「它还在跑」这件事从唯一能看见它的界面上抹掉，换成一个
    /// 更糟的结果：库里没有它了，可成员进程还活着，还能用旧 token 调工具（`principals_from`
    /// 从**库**组装身份表，行没了表就空了，门会把它们**全部**拒掉 —— 那不是一个可以撤销的
    /// 状态）。
    ///
    /// 所以判据只有一条，且与 `team_close` 同向：**先关闭，再删除**。拒绝信息要指出下一步
    /// （「先关闭」），而不是只说「不行」。
    ///
    /// # 幂等性
    ///
    /// 不幂等：已不存在 ⇒ `NotFound`。理由同上 —— 「删一个本来就没有的东西」和「它还在」
    /// 是两件不同的事实，合成 `Ok` 会让面板在竞态下（另一窗口已经删了）报一个假成功。
    ///
    /// # 锁与库的次序
    ///
    /// 库写成功才动内存镜像（与 `insert_team` / `archive_member` 同一纪律）：反过来的话，
    /// 库写失败时镜像里已经没有那一行，而库里还在 —— 那是第二个真相源。
    ///
    /// # 镜像清的理由是「无主键不可留」，不是「读不到了」
    ///
    /// 四个内存容器都以**队内 id**（`{name}@{team}` / `TaskRef`）为键，所以只清三个就会
    /// 留下不变量里没有的第四个（`verification`）：它当前不可达（读入口都先查 `members`），
    /// 但它是只增不减的。而 `Inner` 的契约是「与库在同一把锁内一起改」—— 留下无法回收的
    /// 残留键就是那条约定的反例，且下一个人加字段时会照着这个不完整的形状再漏一次。
    pub fn delete_team(&self, team_id: &str) -> Result<(), AppError> {
        let mut inner = self.lock_writing();
        let team = inner
            .teams
            .get(team_id)
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        if team.state != TeamState::Sealed {
            // 状态用 `{:?}`：本文件里「把枚举写进错误句」一律是这个口径（`task {key} is {:?}`）。
            // 另起一个 enum→文本投影就等于造第二份口径，而它只在「恰好这一句」上生效。
            let state = team.state;
            return Err(conflict(format!(
                "team `{team_id}` is {state:?} and still owns member processes; close it before \
                 deleting — removing the row while members are running hides those processes from \
                 the only surface that can still show them"
            )));
        }
        self.store.delete_team(team_id)?;
        // 级联在库里完成；镜像必须跟着同一步走，否则下一帧 `teams()` 还看得见一行
        // 库里已经没有的队（那正是 `team_list` 的数据源）。
        //
        // 四个容器各清一次，用同一形状写出来才看得出「漏了哪个」：键的类型不同
        // （`String` / `TaskRef`），判据是同一个（「行属于这个队」）。`verification` 的
        // 键是成员 id（没有 `team_id` 列），所以先把该队的成员 id 收下来。
        let member_ids: Vec<String> = inner
            .members
            .values()
            .filter(|member| member.team_id == team_id)
            .map(|member| member.id.clone())
            .collect();
        inner.teams.remove(team_id);
        inner.members.retain(|_, member| member.team_id != team_id);
        inner.tasks.retain(|key, _| key.team_id != team_id);
        inner.verification.retain(|id, _| !member_ids.contains(id));
        Ok(())
    }

    /// 改团队的**显示名**（面板列表行上的「重命名」）。
    ///
    /// # 为什么它是唯一「任何状态都允许」的团队级写
    ///
    /// 名字**不参与任何判据**：`team_close` 不看它、`team_resume` 不看它、授权矩阵也不看它
    /// （那是 `role` 与 `token_hash` 的事）。所以「已封存的队是只读快照」这条纪律在这里
    /// 不成立 —— 封存锁住的是**进程与恢复**，不是用户给这一行贴的标签；而列表里大多数行
    /// 正是封存的队，拒绝它们等于让「名字起错了」永远修不回来。
    ///
    /// 唯一的拒绝条件是**名字本身不合规**（[`crate::agent::team::name::validate_team_name`]：
    /// 空 / 控制字符 / 超长 ⇒ `InvalidInput`）：空串会渲染成一个点不中的空行，换行会打断
    /// 成员 preamble 的行结构，而超长名字能把 `team_list` 的单次载荷推过红线 4 的上界。
    /// 判据与**建队**是同一份（`name::resolve_name` → 同一个校验器）。
    /// 缺省名在**建队**那一步派生，本层不派生。
    ///
    /// # 幂等
    ///
    /// 改成同名 ⇒ `Ok` 且**不写审计**：面板的重复提交不该在事件流里刷出 N 条记录。
    /// （写锁仍在，所以代数照推、脉冲照发 —— 那是 [`Self::lock_writing`] 的结构事实，
    /// 一次 no-op 写不会让任何人看到错的状态。）
    pub fn rename_team(&self, team_id: &str, name: &str) -> Result<(), AppError> {
        // 校验在锁外：它是纯函数，没必要抱着写锁跑。
        let next = crate::agent::team::name::validate_team_name("team_rename", name)?;
        let mut inner = self.lock_writing();
        let mut team = inner
            .teams
            .get(team_id)
            .cloned()
            .ok_or_else(|| not_found(format!("team {team_id}")))?;
        if team.name == next {
            return Ok(());
        }
        let previous = std::mem::replace(&mut team.name, next.clone());
        // 库先写、镜像后改（与本文件其它写路径同一纪律）。
        self.store.upsert_team(&team)?;
        inner.teams.insert(team.id.clone(), team);
        self.audit(
            &mut inner,
            team_id,
            crate::agent::team::resume::LOCAL_ACTOR,
            EVENT_RENAME_TEAM,
            None,
            Some(format!("name: `{previous}` → `{next}`")),
        )
    }

    /// worktree 改名：把所有「工作区身份 == `from`」的团队改指 `to`。返回改了几行。
    ///
    /// 匹配判据是**逐字相等**（两侧都是 `CheckoutPath::identity()` 字符串：建队时用 `repo`
    /// 身份落库、工作树行也产出身份渲染），这里**不做**路径归一 —— 红线 12：归一只有一个
    /// 出口（`CheckoutPath::resolve`），第二份归一就是第二个身份。
    ///
    /// 纪律与 [`Self::rename_team`] 一致：库先写、镜像后改、再写审计；[`Self::lock_writing`]
    /// 的 `Drop` 照旧推代数并发一次脉冲（前端团队列表因此自动刷新）。
    ///
    /// 幂等：`from == to` / 无命中 ⇒ `0`（无命中仍会因写锁而推一次代数与脉冲 —— 那是
    /// [`Self::lock_writing`] 的结构事实，不是本方法的额外语义）。
    ///
    /// # 为什么不校验工作树归属
    ///
    /// 这里的地址是**旧**地址：调用时目录已经改名完成，旧路径已不存在，任何
    /// 「这个路径真是一棵树吗」的校验都会以「路径不存在」失败 —— 那会把一次已成功的
    /// 改名变成半途而废。归属校验在团队**创建**时做一次（`start_team_session` 的
    /// `resolve_workspace_target`），这里只做同一次重命名的后半段（由组合根编排）。
    pub fn retarget_workspace(&self, from: &Path, to: &Path) -> Result<usize, AppError> {
        if from == to {
            return Ok(0);
        }
        let mut inner = self.lock_writing();
        let team_ids: Vec<String> = inner
            .teams
            .values()
            .filter(|team| team.workspace_worktree.as_deref() == Some(from))
            .map(|team| team.id.clone())
            .collect();
        if team_ids.is_empty() {
            return Ok(0);
        }
        for team_id in &team_ids {
            let Some(mut team) = inner.teams.get(team_id).cloned() else {
                continue;
            };
            team.workspace_worktree = Some(to.to_path_buf());
            // 库先写、镜像后改（与本文件其它写路径同一纪律）。
            self.store.upsert_team(&team)?;
            inner.teams.insert(team.id.clone(), team.clone());
            self.audit(
                &mut inner,
                &team.id,
                crate::agent::team::resume::LOCAL_ACTOR,
                EVENT_RETARGET_WORKSPACE,
                None,
                Some(format!(
                    "workspace: `{}` → `{}`",
                    from.display(),
                    to.display()
                )),
            )?;
        }
        Ok(team_ids.len())
    }

    /// 归档一名成员（**调用方已持锁**）：`Offline` + `sealed_at` 落定 + 凭证作废 + 在飞任务回
    /// `pending`。
    ///
    /// 单成员关闭与整队关闭共用一个实现：两处各写一遍的话，「凭证到底清没清」这类问题的
    /// 答案会随入口而变（而它的症状只在成员用旧 token 调工具时才出现）。
    fn archive_member(
        &self,
        inner: &mut Inner,
        member_id: &str,
        actor: &str,
        reason: &str,
        now: i64,
    ) -> Result<Vec<TaskRef>, AppError> {
        let mut member = inner
            .members
            .get(member_id)
            .cloned()
            .ok_or_else(|| not_found(format!("member {member_id}")))?;
        let already_sealed = member.sealed_at.is_some();
        let had_credential = !member.token_hash.is_empty();

        let released = self.release_in_flight_tasks(inner, member_id, actor, now)?;

        // 两件事在**同一把锁的同一次写**里落地：用户意图（封存）+ 凭证作废。
        // 分成两次写就会有一个「已封存但仍能调工具」的窗口。
        //
        // 句柄**不在行上**：`terminal_id` 已随 v22 删列，活性一律问 `live_sessions`
        // （`view::MemberSessionLookup`）。所以这里不存在「清句柄」这一步，
        // 也不存在「已归档但还能点开」的窗口 —— 那个窗口是列存在时才有的事物。
        member.sealed_at = Some(member.sealed_at.unwrap_or(now));
        // 运行态归位：封存必然意味着「不再是可派活的成员」。这不是从进程推出来的
        // （进程早就不在了，见 `boot::reconcile`），而是封存这件事本身的定义。
        member.state = MemberState::Offline;
        // 凭证作废：`principals_from` 过滤空 hash ⇒ 旧 token 再也进不了门。
        // 端点要**重新组装**身份表才会看到这件事（`CredentialLedger::refresh`）。
        member.token_hash = String::new();
        if !already_sealed || had_credential {
            self.store.upsert_member(&member)?;
            inner.members.insert(member.id.clone(), member.clone());
        }

        if !already_sealed || had_credential || !released.is_empty() {
            self.audit(
                inner,
                &member.team_id,
                actor,
                EVENT_CLOSE_MEMBER,
                Some(member.id.clone()),
                Some(format!(
                    "{reason} released=[{}] at={now}",
                    released
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                )),
            )?;
        }
        Ok(released)
    }

    /// 把成员的**在飞任务**放回 `pending`（**调用方已持锁**）。
    ///
    /// `reclaim_count` **不变**：见 [`Self::finish_member_close`] 的「为什么不加」那一节。
    /// 每个被释放的任务各记一条审计（`subject = task_id`）—— 「t3 为什么回到 pending」
    /// 必须能按任务 id 查到，只写在成员行上就查不到。
    ///
    /// 审计行的 `subject` 只放队内 id 是安全的：同一行的 `team_id` 列就是另一半键，
    /// 所以「id 必须与 team_id 一起出现」在这张表上是**行级**满足的（不需要拼成 `tm/x`）。
    fn release_in_flight_tasks(
        &self,
        inner: &mut Inner,
        member_id: &str,
        actor: &str,
        now: i64,
    ) -> Result<Vec<TaskRef>, AppError> {
        let mut owned: Vec<TeamTask> = inner
            .tasks
            .values()
            .filter(|task| task.owner.as_deref() == Some(member_id) && is_active(task.state))
            .cloned()
            .collect();
        owned.sort_by(|a, b| a.id.cmp(&b.id));

        let mut released = Vec::with_capacity(owned.len());
        for mut task in owned {
            let previous = format!("{:?}", task.state);
            task.state = TeamTaskState::Pending;
            task.owner = None;
            task.claimed_at = None;
            self.store.upsert_task(&task)?;
            inner.tasks.insert(task.key(), task.clone());
            self.audit(
                inner,
                &task.team_id,
                actor,
                EVENT_CLOSE_MEMBER,
                Some(task.id.clone()),
                Some(format!(
                    "{previous} → pending (owner {member_id} closed) at={now}"
                )),
            )?;
            released.push(task.key());
        }
        Ok(released)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 内部
    // ═══════════════════════════════════════════════════════════════════

    /// 租约过期的 owner 落 `Stalled`；终态成员不动（`Offline` 不该被洗成 `Stalled`）。
    fn stall_member(&self, inner: &mut Inner, member_id: &str) -> Result<(), AppError> {
        let Some(mut member) = inner.members.get(member_id).cloned() else {
            return Ok(());
        };
        if is_terminal_member(member.state) || member.state == MemberState::Stalled {
            return Ok(());
        }
        member.state = MemberState::Stalled;
        self.store.upsert_member(&member)?;
        inner.members.insert(member.id.clone(), member);
        Ok(())
    }

    /// 追加一条审计记录，并刷新内存镜像里对应团队的 id 上限（无状态，仅写库）。
    ///
    /// 审计失败**必须**让整个迁移失败：一条没有审计的 `force_done` 等于一次不可追责的
    /// 判死，不如直接报错让调用方重试。
    fn audit(
        &self,
        _inner: &mut Inner,
        team_id: &str,
        actor: &str,
        kind: &str,
        subject: Option<String>,
        detail: Option<String>,
    ) -> Result<(), AppError> {
        self.store.append_event(&TeamEventRecord {
            id: None,
            team_id: team_id.to_owned(),
            at: now_millis(),
            actor: actor.to_owned(),
            kind: kind.to_owned(),
            subject,
            detail,
        })?;
        Ok(())
    }

    /// 启动归位：把上一个进程留下的运行态变回事实（成员 `offline`、凭证作废、
    /// `closing → open`）。见 [`BootReconcile`] 的字段文档与模块级说明。
    ///
    /// # 为什么收在这里，而不是散成「成员 / 团队」两个写接口
    ///
    /// 归位是**一次**批量写：同一件事在三张表上的一致性（成员、团队、审计）只有在一把锁
    /// 里才能成立。分开写就会有一个「成员都 offline 了、团队还是 closing」的中间态，
    /// 而那个中间态会让第一次 `team_close` 重试走到「没有活成员」的路径上。
    ///
    /// # 幂等
    ///
    /// 已经是目标形态的行不写、不审计 —— 第二次调用是空操作（返回空报告）。
    /// `sealed_at` 一律**不碰**：它是用户意图，重启既不能撤销也不能伪造。
    ///
    /// 时刻不外传：审计行自己盖时间戳（[`now_millis`]），归位**不写入任何时刻字段** ——
    /// 所以这个函数没有 `now` 参数（少一个可以传错的数）。
    pub fn reconcile_boot(&self) -> Result<BootReconcile, AppError> {
        let mut inner = self.lock_writing();
        let mut teams: Vec<Team> = inner.teams.values().cloned().collect();
        // 报告的顺序不该取决于 HashMap 迭代顺序（测试与日志都读它）。
        teams.sort_by(|a, b| a.id.cmp(&b.id));

        let mut report = BootReconcile::default();
        for mut team in teams {
            let mut outcome = TeamReconcile {
                team_id: team.id.clone(),
                ..TeamReconcile::default()
            };
            let member_ids: Vec<String> = inner
                .members
                .values()
                .filter(|member| member.team_id == team.id)
                .map(|member| member.id.clone())
                .collect();
            for member_id in member_ids {
                let Some(member) = inner.members.get_mut(&member_id) else {
                    continue;
                };
                let mut dirty = false;
                // 进程不可能跨重启存活：任何非终态都是假数据。
                if !is_terminal_member(member.state) {
                    member.state = MemberState::Offline;
                    outcome.members_offline += 1;
                    dirty = true;
                }
                // 空 hash ⇒ 身份表跳过它。**封存过的成员一样清**：这一列回答的是
                // 「这把钥匙现在有效吗」，而跨重启的答案恒为「无效」。
                if !member.token_hash.is_empty() {
                    member.token_hash = String::new();
                    outcome.credentials_revoked += 1;
                    dirty = true;
                }
                if dirty {
                    // 库先写、镜像后改（与本文件其它写路径同一纪律）。
                    self.store.upsert_member(member)?;
                }
            }

            // `closing` 的收尾者随进程一起没了 ⇒ 这个队永远关不完，必须回到可操作状态。
            // `sealed` **不碰**：那是用户意图，重启不是撤销它的理由。
            if team.state == TeamState::Closing {
                team.state = TeamState::Open;
                outcome.reopened = true;
                self.store.upsert_team(&team)?;
                let previous = inner.teams.insert(team.id.clone(), team.clone());
                debug_assert!(previous.is_some(), "镜像里本来就该有这一行");
            }

            if outcome.members_offline > 0 || outcome.credentials_revoked > 0 || outcome.reopened {
                let detail = serde_json::json!({
                    "membersOffline": outcome.members_offline,
                    "credentialsRevoked": outcome.credentials_revoked,
                    "reopened": outcome.reopened,
                })
                .to_string();
                self.audit(
                    &mut inner,
                    &team.id,
                    RECONCILE_ACTOR,
                    EVENT_BOOT_RECONCILE,
                    None,
                    Some(detail),
                )?;
                report.teams.push(outcome);
            }
        }
        Ok(report)
    }

    /// 重启后按任务板推导每个成员的取证（硬规则 3：板是 done 的唯一权威）。
    ///
    /// 判据与内存态一致：**有 done 任务且手上没有在干活的任务** → `Verified`。
    /// 只看「曾经有 done 任务」会把「完成 t1 后领了 t2 还没声明」误判为已验证。
    fn recompute_all_verification(&self) {
        let mut inner = self.inner.lock();
        for member_id in inner.members.keys().cloned().collect::<Vec<_>>() {
            let owned: Vec<&TeamTask> = inner
                .tasks
                .values()
                .filter(|t| t.owner.as_deref() == Some(member_id.as_str()))
                .collect();
            let has_active = owned.iter().any(|t| is_active(t.state));
            let has_done = owned.iter().any(|t| t.state == TeamTaskState::Done);
            let value = if has_done && !has_active {
                DoneVerification::Verified
            } else {
                DoneVerification::Unverified
            };
            inner.verification.insert(member_id, value);
        }
    }
}

/// 当前 epoch 毫秒。审计行的时间戳不由调用方传（否则两条相邻事件可能倒序）。
///
/// `pub(crate)`：团队观察者（`agent::team::observe`）也要给它观察到的信号盖时间戳，
/// 而**全仓只允许一个时钟实现**（多一套时钟 = 两条相邻事件可能倒序，且测试无法同时钉住）。
pub(crate) fn now_millis() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// 团队的队长行 id（`None` = 没有队长行，**数据缺陷**）。
///
/// 收 `&Inner`：两个调用方都在持锁处用它 —— 关闭路径的审计 `actor`（[`lead_of`]）与
/// 对外只读访问器 [`TeamManager::lead_member_id`]。共享这一份查找（不是两边各写一遍
/// `find(..)`）是因为“谁是队长”在审计与 UI 两处必须同源。
fn lead_id_in(inner: &Inner, team_id: &str) -> Option<String> {
    inner
        .members
        .values()
        .find(|member| member.team_id == team_id && member.role == MemberRole::Lead)
        .map(|member| member.id.clone())
}

/// 团队的队长 id（审计的 `actor`）。
///
/// 只有队长能触发关闭（授权矩阵），所以「谁关的」在关闭路径上恒等于队长；队长行缺失时
/// 退化为 `system`（数据缺陷，不 panic —— 审计失败不该让一次关闭卡住）。
fn lead_of(inner: &Inner, team_id: &str) -> String {
    lead_id_in(inner, team_id).unwrap_or_else(|| "system".to_owned())
}

const fn conflict(message: String) -> AppError {
    AppError::Conflict(message)
}

const fn not_found(message: String) -> AppError {
    AppError::NotFound(message)
}

const fn invalid(message: String) -> AppError {
    AppError::InvalidInput(message)
}

/// 角色预设的**保存期**校验（`save_role` 的唯一判据）。
///
/// persona 正文会进成员 argv（`identity::with_persona`），所以控制字符判据与
/// `model` / `name` 的同源（[`crate::agent::team::mcp::dispatch::reject_control_chars`]，
/// §2.1「只有一个实现」）；长度上限在**这里**拒绝而不是截断 —— 用户手写的文本被
/// 砍短比被拒绝更难排查。
fn validate_role(role: &RolePreset) -> Result<(), AppError> {
    const WIRE: &str = "team_role";
    if role.name.is_empty() {
        return Err(AppError::InvalidInput(
            "`name` for team_role must not be empty".to_owned(),
        ));
    }
    if role.name.chars().count() > 64 {
        return Err(AppError::InvalidInput(format!(
            "`name` for {WIRE} must be at most 64 characters; got `{}`",
            role.name
        )));
    }
    reject_control_chars(WIRE, "name", &role.name)?;
    if role.preamble.is_empty() {
        return Err(AppError::InvalidInput(
            "`preamble` for team_role must not be empty (omit the preset instead)".to_owned(),
        ));
    }
    let len = role.preamble.chars().count();
    if len > MAX_PERSONA_CHARS {
        return Err(AppError::InvalidInput(format!(
            "`preamble` for {WIRE} is {len} characters; the budget for a persona is \
             {MAX_PERSONA_CHARS} (the role preamble it is appended to already takes the rest)"
        )));
    }
    reject_control_chars(WIRE, "preamble", &role.preamble)?;
    if let Some(cli) = role.cli_preference.as_deref() {
        reject_control_chars(WIRE, "cli_preference", cli)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::team::fixtures::{fixture_member, fixture_team};
    use std::path::PathBuf;
    use std::sync::{Arc, Barrier};

    const TEAM: &str = "tm_1";
    const LEAD: &str = "lead@tm_1";
    const W1: &str = "w1@tm_1";
    const W2: &str = "w2@tm_1";

    /// 夹具路径一律由 `CARGO_MANIFEST_DIR` 推导（红线 13）。
    fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    }

    fn team(id: &str) -> Team {
        fixture_team(id)
    }

    fn member(id: &str, name: &str, role: MemberRole, team_id: &str) -> TeamMember {
        TeamMember {
            name: name.into(),
            role,
            ..fixture_member(id, team_id)
        }
    }

    /// 角色库：save → list（稳定序）→ resolve；同名校 = 编辑。
    #[test]
    fn roles_save_list_and_resolve_through_the_manager() {
        let manager = seeded();
        for (name, created_at) in [("实现者", 2i64), ("研究员", 1i64)] {
            manager
                .save_role(RolePreset {
                    name: name.into(),
                    preamble: format!("{name} preamble."),
                    cli_preference: None,
                    approval_policy: None,
                    default_workspace: None,
                    created_at,
                })
                .unwrap();
        }
        // 稳定序：created_at 再 name（面板两次读到两个顺序会让 diff 变成噪音）。
        let names: Vec<String> = manager
            .list_roles()
            .iter()
            .map(|r| r.name.clone())
            .collect();
        assert_eq!(names, vec!["研究员", "实现者"]);

        let resolved = manager.resolve_role("研究员").unwrap();
        assert_eq!(resolved.preamble, "研究员 preamble.");

        // 同名 = 编辑（列表长度不变）。
        manager
            .save_role(RolePreset {
                name: "研究员".into(),
                preamble: "Edited.".into(),
                cli_preference: None,
                approval_policy: None,
                default_workspace: None,
                created_at: 1,
            })
            .unwrap();
        assert_eq!(manager.list_roles().len(), 2);
        assert_eq!(manager.resolve_role("研究员").unwrap().preamble, "Edited.");
    }

    /// 校验在**保存时**拒绝：空名 / 空正文 / 超长正文 / 控制字符（persona 会进 argv）。
    #[test]
    fn a_role_that_fails_validation_is_refused_at_save() {
        let manager = seeded();
        let base = |name: &str, preamble: &str| RolePreset {
            name: name.into(),
            preamble: preamble.into(),
            cli_preference: None,
            approval_policy: None,
            default_workspace: None,
            created_at: 1,
        };
        for role in [
            base("", "p"),
            base(
                "研
究员",
                "p",
            ),
            base("研究员", ""),
            base(
                "研究员",
                &"x".repeat(crate::agent::team::identity::MAX_PERSONA_CHARS + 1),
            ),
            base(
                "研究员",
                "p
Q",
            ),
        ] {
            let err = manager.save_role(role).unwrap_err();
            assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
        }
        assert!(manager.list_roles().is_empty(), "被拒的保存不得落库");
    }

    /// 删除未知角色 ⇒ `NotFound`（不合成假成功）；删掉后 resolve 也 NotFound。
    #[test]
    fn deleting_an_unknown_role_is_not_found() {
        let manager = seeded();
        let err = manager.delete_role("研究员").unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");

        manager
            .save_role(RolePreset {
                name: "研究员".into(),
                preamble: "R".into(),
                cli_preference: None,
                approval_policy: None,
                default_workspace: None,
                created_at: 1,
            })
            .unwrap();
        manager.delete_role("研究员").unwrap();
        assert!(manager.resolve_role("研究员").is_err());
    }

    fn task(id: &str) -> TeamTask {
        TeamTask {
            id: id.into(),
            team_id: TEAM.into(),
            title: "do it".into(),
            body: "body".into(),
            state: TeamTaskState::Pending,
            owner: None,
            assignee: None,
            workspace: Workspace::Shared,
            depends_on: vec![],
            claimed_at: None,
            lease_ttl: 1800,
            summary: None,
            summary_truncated: false,
            artifacts: vec![],
            reclaim_count: 0,
        }
    }

    fn seeded() -> TeamManager {
        let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
        manager.create_team(team(TEAM)).unwrap();
        manager
            .add_member(member(LEAD, "lead", MemberRole::Lead, TEAM))
            .unwrap();
        manager
            .add_member(member(W1, "w1", MemberRole::Worker, TEAM))
            .unwrap();
        manager
            .add_member(member(W2, "w2", MemberRole::Worker, TEAM))
            .unwrap();
        manager
    }

    /// 不变量 1（AC）：两个线程同时抢同一个任务，**恰好一个**成功。
    ///
    /// 用真实线程 + `Barrier` 而不是顺序调用：顺序调用只能证明「第二次被拒」，
    /// 证明不了「读-判-写」不是两段（真正的竞态窗口在中间）。
    #[test]
    fn exactly_one_of_two_concurrent_claims_wins() {
        let manager = Arc::new(seeded());
        manager.create_task(task("t1")).unwrap();

        let barrier = Arc::new(Barrier::new(2));
        let handles: Vec<_> = [W1, W2]
            .into_iter()
            .map(|member_id| {
                let manager = Arc::clone(&manager);
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    manager
                        .claim_task(&TaskRef::new(TEAM, "t1"), member_id, 1_000)
                        .map(|task| task.owner.unwrap_or_default())
                })
            })
            .collect();

        let outcomes: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        let winners: Vec<&String> = outcomes.iter().filter_map(|o| o.as_ref().ok()).collect();

        assert_eq!(winners.len(), 1, "exactly one claim must win: {outcomes:?}");
        assert_eq!(outcomes.iter().filter(|o| o.is_err()).count(), 1);

        // 库里那一行的 owner 必须就是赢家（不变量 1：有且只有一个 owner）。
        let persisted = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
        assert_eq!(persisted.owner.as_deref(), Some(winners[0].as_str()));
        assert_eq!(persisted.state, TeamTaskState::Claimed);
    }

    /// 唤醒契约：**写路径**抬代数并唤醒等待者，**读路径**什么都不动。
    ///
    /// 保护的不变量（`team_wait` 的正确性全押在这三条上）：
    ///
    /// 1. 读路径不置位 —— 否则什么都没变也会惊动所有等待者（长轮次等待里的空转）；
    /// 2. 写路径在**释放锁之后**才唤醒 —— 持锁 notify 会让被唤醒者立刻去抢同一把锁；
    /// 3. 顺序是「先置位、后 notify」—— 唤醒者读到的代数因此保证是**新**的，不会被
    ///    `wait::wait` 的二次比对误判成「没变过」而重新进入 await（唤醒被吞）。
    ///
    /// `enable()` 是同步注册：只创建 `notified()` 而不 poll 不算注册，那一刻的
    /// `notify_waiters()` 会被丢弃（同 `pi_rpc::annotate` 的坑）。
    #[tokio::test]
    async fn write_paths_bump_the_epoch_and_read_paths_do_not() {
        let manager = Arc::new(seeded());
        let wake = manager.wake_handle();
        let before = manager.epoch();

        let notified = wake.notifier().notified();
        tokio::pin!(notified);
        let _ = notified.as_mut().enable();

        // 读路径：代数必须纹丝不动。
        assert_eq!(manager.team(TEAM).unwrap().id, TEAM);
        let _ = manager.tasks(TEAM);
        let _ = manager.member(W1);
        assert_eq!(manager.epoch(), before, "读路径不得改动代数");

        // 写路径：另一个线程改状态，等待者必须被叫醒。
        let writer = {
            let manager = Arc::clone(&manager);
            std::thread::spawn(move || manager.create_task(task("t1")).unwrap())
        };
        tokio::time::timeout(std::time::Duration::from_secs(2), notified.as_mut())
            .await
            .expect("写路径必须唤醒等待者");
        writer.join().unwrap();

        assert!(
            manager.epoch() > before,
            "写路径必须抬高代数（否则 wait 的二次比对会误判「没变过」）"
        );
        // 又一次写：认领也要抬。
        let after_create = manager.epoch();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        assert!(manager.epoch() > after_create, "认领也是写路径");
    }

    /// 失效脉冲：**一次写 → 恰好一次脉冲**，且 `rev` 严格递增。
    ///
    /// 「恰好一次」与「递增」是两个独立的失败模式：
    /// - 少了 → 前端面板停在旧快照上（用户看到的是没有变化的旧数据，比崩溃更难发现）；
    /// - 多了 → 每次写都白拉一次全量快照（脉冲退化成轮询）；
    /// - 不递增 → 去重逻辑把新变化当旧事件丢掉。
    ///
    /// 这条测试保护的是**守卫挂钩的结构事实**（`WriteGuard::drop`）：任何写路径都发脉冲，
    /// 包括 `?` 早退的失败路径。
    #[test]
    fn a_write_emits_exactly_one_pulse_with_a_strictly_increasing_revision() {
        use crate::agent::team::fixtures::RecordingNotifier;

        let manager = seeded();
        let recorder = Arc::new(RecordingNotifier::new());
        manager.set_notifier(recorder.clone());
        assert!(recorder.pulses().is_empty(), "设置端口本身不是写路径");

        manager.create_task(task("t1")).unwrap();
        assert_eq!(recorder.pulses().len(), 1, "一次写恰好一次脉冲");
        let after_create = manager.epoch();
        assert_eq!(recorder.pulses()[0], after_create, "rev = 写之后的代数");

        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        assert_eq!(recorder.pulses().len(), 2, "认领也是一次写");
        assert!(
            recorder.pulses()[1] > recorder.pulses()[0],
            "rev 必须严格递增（否则前端去重会把新变化当旧事件丢掉）: {:?}",
            recorder.pulses()
        );
        assert_eq!(recorder.pulses()[1], manager.epoch());
    }

    /// 读路径**零脉冲**：`team_snapshot` / `team_status` 会被前端反复调用，任何一次多余的
    /// 脉冲都会立刻引发下一轮全量拉取 —— 自我维持的拉取风暴。
    #[test]
    fn read_paths_emit_no_pulses_and_leave_the_revision_alone() {
        use crate::agent::team::fixtures::RecordingNotifier;

        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        let recorder = Arc::new(RecordingNotifier::new());
        manager.set_notifier(recorder.clone());
        let before = manager.epoch();

        assert_eq!(manager.team(TEAM).unwrap().id, TEAM);
        let _ = manager.tasks(TEAM);
        let _ = manager.task(&TaskRef::new(TEAM, "t1"));
        let _ = manager.member(W1);
        let _ = manager.member_with_verification(W1);
        let _ = manager.verification(W1);

        assert!(recorder.pulses().is_empty(), "读路径不得发脉冲");
        assert_eq!(manager.epoch(), before, "读路径不得改动代数");
    }

    /// 未设置端口时写路径照常工作（静默不发）：启动期 hydrate 与无前端的测试态都走这条路。
    ///
    /// 反向断言同样重要：**设置端口之后**同一条写路径必须开始发脉冲 —— 否则「晚绑定」
    /// 会退化成「永不绑定」（`RwLock<Option<..>>` 写进去了却没人读）。
    #[test]
    fn writes_without_a_notifier_are_silent_and_never_panic() {
        use crate::agent::team::fixtures::RecordingNotifier;

        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let recorder = Arc::new(RecordingNotifier::new());
        manager.set_notifier(recorder.clone());
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::InProgress,
                None,
                None,
                2_000,
            )
            .unwrap();
        assert_eq!(recorder.pulses().len(), 1, "晚绑定必须立刻生效");
    }

    /// 不变量 1：顺序第二次认领必须被拒（任务已有 owner）。
    #[test]
    fn second_sequential_claim_is_rejected() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let err = manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_001)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(
            manager
                .task(&TaskRef::new(TEAM, "t1"))
                .unwrap()
                .owner
                .as_deref(),
            Some(W1)
        );
    }

    /// 指派闸门（R3 / AC4）：**有 assignee 时只有被指派者能认领**。
    ///
    /// 两条断言分别锁住两半：别人抢 ⇒ `Conflict`（且文案点名被指派者 + 下一步动作），
    /// 被指派者自己抢 ⇒ 成功且 `owner` 落成它。
    ///
    /// 闸门的地位是「缩小候选集」，不是「自动认领」：认领仍要真调用 `claim_task`，
    /// 所以才会写下 `owner` / `claimed_at` 并开始算租约。
    #[test]
    fn an_assigned_task_can_only_be_claimed_by_its_assignee() {
        let manager = seeded();
        let mut assigned = task("t1");
        assigned.assignee = Some(W1.into());
        manager.create_task(assigned).unwrap();

        // ① 别人抢 → Conflict（等一等/换个人就好，与 target_blocked 同一类判据）。
        let err = manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_000)
            .unwrap_err();
        let AppError::Conflict(message) = &err else {
            panic!("被指派给别人的任务必须 Conflict，实际 {err:?}");
        };
        assert!(message.contains(W1), "必须点名被指派者：{message}");
        assert!(
            message.contains("assignee"),
            "必须指出下一步（让队长改派），否则模型只能反复试探：{message}"
        );
        // 被拒的认领不得留下任何执行痕迹。
        let after = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
        assert_eq!(after.owner, None);
        assert_eq!(after.state, TeamTaskState::Pending);
        assert_eq!(after.claimed_at, None);

        // ② 被指派者自己抢 → 成功，owner / state / claimed_at 一并落位。
        let claimed = manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        assert_eq!(claimed.owner.as_deref(), Some(W1));
        assert_eq!(claimed.state, TeamTaskState::Claimed);
        assert_eq!(claimed.claimed_at, Some(1_000));
        assert_eq!(
            claimed.assignee.as_deref(),
            Some(W1),
            "指派是历史事实，认领不改它"
        );
    }

    /// 回归（R3 / AC4）：**未指派**任务保持「谁先到谁得」。
    ///
    /// 这条不是闸门的正面用例，而是「闸门没有把 `None` 当成拒绝理由」的反证：
    /// 漏了 `Some`/`None` 的区分会让老任务（v24 之前全是 `None`）再也没人能认领。
    #[test]
    fn an_unassigned_task_can_still_be_claimed_by_any_member() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();

        let claimed = manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_000)
            .unwrap();
        assert_eq!(claimed.owner.as_deref(), Some(W2));
        assert_eq!(claimed.state, TeamTaskState::Claimed);
    }

    /// 不变量 3：依赖未 `done` 时不可认领。
    #[test]
    fn claim_rejected_when_dependency_is_not_done() {
        let manager = seeded();
        let mut blocked = task("t2");
        blocked.depends_on = vec!["t1".into()];
        manager.create_task(task("t1")).unwrap();
        manager.create_task(blocked).unwrap();

        let err = manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t2")).unwrap().state,
            TeamTaskState::Pending
        );
    }

    /// 不变量 3（正例）：依赖 `done` 之后可以认领。
    #[test]
    fn claim_allowed_once_dependency_is_done() {
        let manager = seeded();
        let mut blocked = task("t2");
        blocked.depends_on = vec!["t1".into()];
        manager.create_task(task("t1")).unwrap();
        manager.create_task(blocked).unwrap();

        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W2, 1_200)
            .unwrap();

        assert_eq!(
            manager
                .task(&TaskRef::new(TEAM, "t2"))
                .unwrap()
                .owner
                .as_deref(),
            Some(W2)
        );
    }

    /// 不变量 3：依赖指向不存在的任务时必须拒绝，而不是「当作已完成」。
    #[test]
    fn claim_rejected_when_dependency_is_missing() {
        let manager = seeded();
        let mut blocked = task("t2");
        blocked.depends_on = vec!["nope".into()];
        manager.create_task(blocked).unwrap();

        let err = manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
            .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    }

    /// 跨队认领必须被拒：任务与成员不同队时 owner 关系毫无意义。
    #[test]
    fn cross_team_claim_is_rejected() {
        let manager = seeded();
        manager.create_team(team("tm_2")).unwrap();
        manager
            .add_member(member("w9@tm_2", "w9", MemberRole::Worker, "tm_2"))
            .unwrap();
        manager.create_task(task("t1")).unwrap();

        let err = manager
            .claim_task(&TaskRef::new(TEAM, "t1"), "w9@tm_2", 1_000)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    }

    /// 不变量 2：`done` 只能由 owner 触达 —— 别人（哪怕同队的另一个成员）不行。
    #[test]
    fn done_is_reachable_only_by_the_owner() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let err = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W2,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_ne!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Done
        );

        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                Some("ok"),
                None,
                1_200,
            )
            .unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Done
        );
    }

    /// 不变量 2：队长 `force_done` 是**唯一**的越权路径，且必须留审计。
    #[test]
    fn force_done_by_lead_records_an_audit_row() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let done = manager
            .force_done(&TaskRef::new(TEAM, "t1"), LEAD, "stuck", 1_100)
            .unwrap();
        assert_eq!(done.state, TeamTaskState::Done);

        let events = manager.events(TEAM).unwrap();
        let audit = events
            .iter()
            .find(|e| e.kind == EVENT_FORCE_DONE)
            .expect("force_done must leave an audit row");
        assert_eq!(audit.actor, LEAD);
        assert_eq!(audit.subject.as_deref(), Some("t1"));
        assert!(audit
            .detail
            .as_deref()
            .unwrap_or_default()
            .contains("reason=stuck"));
    }

    /// 不变量 2 / 授权矩阵（design §3.2）：成员不得冒用队长的 `force_done`。
    #[test]
    fn force_done_by_a_worker_is_rejected() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let err = manager
            .force_done(&TaskRef::new(TEAM, "t1"), W2, "mine now", 1_100)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Claimed
        );
    }

    /// `done` / `failed` / `blocked` 是吸收态：不能被重新打开（否则「完成」可被撤销）。
    #[test]
    fn terminal_tasks_cannot_be_reopened() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .unwrap();

        let err = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::InProgress,
                None,
                None,
                1_200,
            )
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Done
        );
    }

    /// 不变量 5：`state != pending` 后 `workspace` 不可变（改指向会让产物落在错的地方）。
    #[test]
    fn workspace_is_immutable_once_claimed() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let err = manager
            .set_task_workspace(
                &TaskRef::new(TEAM, "t1"),
                Workspace::Worktree {
                    path: root().join("wt"),
                },
                W1,
            )
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().workspace,
            Workspace::Shared
        );
    }

    /// 不变量 5（正例）：`pending` 时可以指定工作区。
    #[test]
    fn workspace_is_mutable_while_pending() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        let target = Workspace::Worktree {
            path: root().join("wt"),
        };
        manager
            .set_task_workspace(&TaskRef::new(TEAM, "t1"), target.clone(), LEAD)
            .unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().workspace,
            target
        );
    }

    /// 不变量 4：回收 3 次之后第 4 次过期必须冻结成 `blocked`，
    /// 且**不再**被任何后续回收触碰（防无限重试）。
    #[test]
    fn reclaim_over_limit_blocks_the_task_for_good() {
        let manager = seeded();
        let mut t = task("t1");
        t.reclaim_count = 3;
        manager.create_task(t).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let reclaimed = manager.reclaim_expired(1_000 + 1_800_000).unwrap();
        assert_eq!(reclaimed, vec![TaskRef::new(TEAM, "t1")]);

        let frozen = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
        assert_eq!(frozen.state, TeamTaskState::Blocked);
        assert_eq!(frozen.owner, None);
        assert_eq!(frozen.reclaim_count, 4);

        // 再等一万年也不回收（不是 active 态）。
        assert!(manager
            .reclaim_expired(1_000 + 10_000_000_000)
            .unwrap()
            .is_empty());
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Blocked
        );
        assert!(manager
            .events(TEAM)
            .unwrap()
            .iter()
            .any(|e| e.kind == EVENT_BLOCKED));
    }

    // ═══════════════════════════════════════════════════════════════════
    // retry_task（任务动作 R1-R3，2026-11-13 用户裁决）
    // ═══════════════════════════════════════════════════════════════════

    /// R1 / AC2：`failed → pending` 是一次**人工重试 = 新预算** —— owner / claimed_at
    /// 清空、`reclaim_count` 归零，而 `summary` 与 `body`（交接内容）**保留**：
    /// 重试的全部价值就是让下一个接手的人读到上一轮留下了什么。
    #[test]
    fn retry_puts_a_failed_task_back_to_pending_with_a_fresh_budget() {
        let manager = seeded();
        let mut t = task("t1");
        t.assignee = Some(W1.into());
        manager.create_task(t).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Failed,
                Some("blocked on X"),
                None,
                1_100,
            )
            .unwrap();

        let retried = manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
            .unwrap();

        assert_eq!(retried.state, TeamTaskState::Pending);
        assert_eq!(retried.owner, None);
        assert_eq!(retried.claimed_at, None);
        assert_eq!(retried.reclaim_count, 0);
        // 计划事实与交接内容都保留：assignee 不动、summary 不洗掉。
        assert_eq!(retried.assignee.as_deref(), Some(W1));
        assert_eq!(retried.summary.as_deref(), Some("blocked on X"));
        assert_eq!(retried.body, "body");
    }

    /// R1：`blocked`（回收超限的冻结态）也能被人工重试拉回 —— 那是它唯一的出路
    /// （自动回收对它已永久关闭）。
    #[test]
    fn retry_also_frees_a_blocked_task() {
        let manager = seeded();
        let mut t = task("t1");
        t.reclaim_count = 3;
        manager.create_task(t).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager.reclaim_expired(1_000 + 1_800_000).unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Blocked
        );

        let retried = manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 2_800_000)
            .unwrap();
        assert_eq!(retried.state, TeamTaskState::Pending);
        assert_eq!(retried.reclaim_count, 0);
    }

    /// R1：`done` 是终态 —— 重开它等于撤销「完成」这一声明。正确动作是
    /// **建新任务并声明依赖**，拒绝信息必须把这条路指出来。
    #[test]
    fn a_done_task_cannot_be_retried() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .unwrap();

        let err = manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        let message = format!("{err}");
        assert!(
            message.contains("task_create"),
            "done 的拒绝要给出可行动下一步（建新任务）：{message}"
        );
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Done
        );
    }

    /// R1：其余五个状态一律拒绝（穷尽；谁被重试成功说明状态门漏了）。
    #[test]
    fn retry_rejects_every_state_other_than_failed_and_blocked() {
        let mut seq = 0;
        for state in [
            TeamTaskState::Pending,
            TeamTaskState::Claimed,
            TeamTaskState::InProgress,
            TeamTaskState::AwaitingApproval,
            TeamTaskState::Proposed,
        ] {
            seq += 1;
            let id = format!("t{seq}");
            let manager = seeded();
            // 只有 pending / proposed 能作为初态落库（`create_task` 的判据）；
            // claimed / in_progress / awaiting_approval 走真实迁移到达。
            let mut t = task(&id);
            t.state = match state {
                TeamTaskState::Pending | TeamTaskState::Proposed => state,
                _ => TeamTaskState::Pending,
            };
            manager.create_task(t).unwrap();
            if matches!(
                state,
                TeamTaskState::Claimed
                    | TeamTaskState::InProgress
                    | TeamTaskState::AwaitingApproval
            ) {
                manager
                    .claim_task(&TaskRef::new(TEAM, &id), W1, 1_000)
                    .unwrap();
            }
            if matches!(
                state,
                TeamTaskState::InProgress | TeamTaskState::AwaitingApproval
            ) {
                manager
                    .update_task(&TaskRef::new(TEAM, &id), W1, state, None, None, 1_100)
                    .unwrap();
            }

            let err = manager
                .retry_task(&TaskRef::new(TEAM, &id), LEAD, None, 1_200)
                .unwrap_err();
            assert!(matches!(err, AppError::Conflict(_)), "{state:?}: {err:?}");
        }
    }

    /// 授权（design §3.2）：重试是**队长**的动作 —— 成员不得重试，状态原地不动。
    #[test]
    fn retry_by_a_worker_is_rejected() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Failed,
                None,
                None,
                1_100,
            )
            .unwrap();

        let err = manager
            .retry_task(&TaskRef::new(TEAM, "t1"), W2, None, 1_200)
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Failed
        );
    }

    /// AC3：审计行 `kind = retry`、actor、subject = 队内 task id、detail 带**原状态**
    /// （面板的步骤轨迹靠它回答「这次重试是从哪来的」）。
    #[test]
    fn retry_records_an_audit_row_with_the_previous_state() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Failed,
                None,
                None,
                1_100,
            )
            .unwrap();

        manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
            .unwrap();

        let audit = manager
            .events(TEAM)
            .unwrap()
            .into_iter()
            .find(|e| e.kind == EVENT_RETRY)
            .expect("retry must leave an audit row");
        assert_eq!(audit.actor, LEAD);
        assert_eq!(audit.subject.as_deref(), Some("t1"));
        assert!(audit
            .detail
            .as_deref()
            .unwrap_or_default()
            .contains("Failed"));
    }

    /// R3：改派走 `task_retry` 的可选 `assignee` —— 校验与 `task_create` 同一条规则
    /// （本队成员；尚未 spawn 的**计划成员** `name@{team}` 也合法）。别队 / 乱写 ⇒ 拒绝
    /// 并列出花名册。
    #[test]
    fn retry_can_reassign_and_validates_the_assignee() {
        let manager = seeded();
        let mut t = task("t1");
        t.assignee = Some(W1.into());
        manager.create_task(t).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Failed,
                None,
                None,
                1_100,
            )
            .unwrap();

        let retried = manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, Some(W2), 1_200)
            .unwrap();
        assert_eq!(retried.assignee.as_deref(), Some(W2));

        // 重新失败（改派后的认领闸门要求 W2 来认领），再试「计划成员」分支。
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W2, 2_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W2,
                TeamTaskState::Failed,
                None,
                None,
                2_100,
            )
            .unwrap();
        let replanned = manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, Some("planned@tm_1"), 2_200)
            .unwrap();
        assert_eq!(replanned.assignee.as_deref(), Some("planned@tm_1"));

        // 别队成员 / 乱写 ⇒ 拒绝并列出本队花名册。用第二个失败任务承载：
        // 上面的 t1 已被合法改派回 `pending`，状态门会先拒绝（那是它自己的判据）。
        manager.create_task(task("t2")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W1, 3_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t2"),
                W1,
                TeamTaskState::Failed,
                None,
                None,
                3_100,
            )
            .unwrap();

        let err = manager
            .retry_task(&TaskRef::new(TEAM, "t2"), LEAD, Some("w1@other"), 3_200)
            .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
        assert!(
            format!("{err}").contains("w1@tm_1"),
            "拒绝信息应列出本队花名册：{err}"
        );

        // 连 `@` 都没有：InvalidInput（同一份判据的另一条腿）。
        let err = manager
            .retry_task(&TaskRef::new(TEAM, "t2"), LEAD, Some("nope"), 3_300)
            .unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    }

    // ═══════════════════════════════════════════════════════════════════
    // 交接改引用制（R2-R3：summary 入口拒绝 / artifacts 可写 + 路径校验）
    // ═══════════════════════════════════════════════════════════════════

    /// 交接用例的夹具：团队根 = `team_root`，共享区根 = `share_root`（都在 tempdir 里，
    /// 不碰真实 `~/.neeko`）。判据与生产同一份：`update_task` 的校验路径。
    fn handoff_seeded(team_root: &Path, share_root: &Path) -> TeamManager {
        let manager = TeamManager::with_share_root(
            TeamStore::open_in_memory().unwrap(),
            share_root.to_path_buf(),
        );
        let mut team = fixture_team(TEAM);
        team.project_path = team_root.to_path_buf();
        manager.create_team(team).unwrap();
        manager
            .add_member(member(LEAD, "lead", MemberRole::Lead, TEAM))
            .unwrap();
        manager
            .add_member(member(W1, "w1", MemberRole::Worker, TEAM))
            .unwrap();
        manager
    }

    /// AC3：超长 `summary` ⇒ `InvalidInput`（**不是**静默截断），文案含共享区变量名
    /// 与 artifacts 指引；被拒的请求不在板上留下半个状态。
    #[test]
    fn an_oversized_summary_is_rejected_with_an_actionable_message() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        // 中文 3 字节/字：4096 个字远超 4096 字节上限。
        let long = "长".repeat(crate::agent::team::store::SUMMARY_MAX_BYTES);
        let err = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                Some(&long),
                None,
                1_100,
            )
            .unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
        let message = format!("{err}");
        assert!(
            message.contains(crate::agent::team::identity::TEAM_SHARE_DIR_ENV),
            "文案必须指向共享区 env：{message}"
        );
        assert!(
            message.contains("artifacts"),
            "文案必须给出 artifacts 指引：{message}"
        );
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Claimed
        );
    }

    /// AC3：恰好等于上限 ⇒ 通过（闭区间），且新写入不再产生 `summary_truncated`。
    #[test]
    fn a_summary_of_exactly_the_cap_is_accepted() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let exact = "x".repeat(crate::agent::team::store::SUMMARY_MAX_BYTES);
        let updated = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                Some(&exact),
                None,
                1_100,
            )
            .unwrap();
        assert_eq!(updated.summary.as_deref(), Some(exact.as_str()));
        assert!(!updated.summary_truncated);
        assert!(
            !manager
                .task(&TaskRef::new(TEAM, "t1"))
                .unwrap()
                .summary_truncated
        );
    }

    /// R3：重试 / 无 summary 的更新都**不得**洗掉老行的截断标记 ——
    /// 「摘要已截断」的可见提示要活到有人真的写入新 summary 为止。
    #[test]
    fn retry_and_flagless_updates_preserve_a_legacy_truncation_flag() {
        let manager = seeded();
        let mut t = task("t1");
        t.summary = Some("旧的被截摘要".to_owned());
        t.summary_truncated = true;
        manager.create_task(t).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        // 无 summary 的状态更新：标记不动。
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Failed,
                None,
                None,
                1_100,
            )
            .unwrap();
        assert!(
            manager
                .task(&TaskRef::new(TEAM, "t1"))
                .unwrap()
                .summary_truncated
        );

        // 重试：summary 一并原样保留。
        manager
            .retry_task(&TaskRef::new(TEAM, "t1"), LEAD, None, 1_200)
            .unwrap();
        let after = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
        assert!(after.summary_truncated, "重试不得洗掉老标记");
        assert_eq!(after.summary.as_deref(), Some("旧的被截摘要"));
    }

    /// R2 / AC2：`artifacts` 落库并可读回；按 (kind, value) 去重；`None` 不动既有产物。
    /// 团队根内与共享区内的文件都是合法引用。
    #[test]
    fn task_update_accepts_artifacts_and_dedupes() {
        let team_root = tempfile::tempdir().unwrap();
        let share_base = tempfile::tempdir().unwrap();
        let manager = handoff_seeded(team_root.path(), share_base.path());
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        let in_root = team_root.path().join("out.md");
        std::fs::write(&in_root, b"hi").unwrap();
        let in_share =
            crate::common::paths::team_share_dir_under(share_base.path(), TEAM).join("a.md");
        std::fs::create_dir_all(in_share.parent().unwrap()).unwrap();
        std::fs::write(&in_share, b"hi").unwrap();

        let first = vec![
            Artifact {
                kind: ArtifactKind::Path,
                value: in_root.display().to_string(),
            },
            Artifact {
                kind: ArtifactKind::Commit,
                value: "abc123".to_owned(),
            },
        ];
        let updated = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::InProgress,
                None,
                Some(&first),
                1_100,
            )
            .unwrap();
        assert_eq!(updated.artifacts.len(), 2);

        // 再带一条共享区路径 + 重复的 commit ⇒ 只增 1（去重）。
        let share_ref = Artifact {
            kind: ArtifactKind::Path,
            value: in_share.display().to_string(),
        };
        let more = vec![
            Artifact {
                kind: ArtifactKind::Commit,
                value: "abc123".to_owned(),
            },
            share_ref.clone(),
        ];
        let updated = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::InProgress,
                None,
                Some(&more),
                1_200,
            )
            .unwrap();
        assert_eq!(updated.artifacts.len(), 3);
        assert!(updated.artifacts.contains(&share_ref));

        // `None` = 本轮不动既有产物。
        let untouched = manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_300,
            )
            .unwrap();
        assert_eq!(untouched.artifacts.len(), 3);
        assert_eq!(
            manager
                .task(&TaskRef::new(TEAM, "t1"))
                .unwrap()
                .artifacts
                .len(),
            3
        );
    }

    /// R2 / 红线 8：相对路径 / 不存在的路径 / 存在但在允许根之外的路径都被拒。
    #[test]
    fn task_update_rejects_relative_missing_and_out_of_root_artifacts() {
        let team_root = tempfile::tempdir().unwrap();
        let share_base = tempfile::tempdir().unwrap();
        let manager = handoff_seeded(team_root.path(), share_base.path());
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        let key = TaskRef::new(TEAM, "t1");

        // 相对路径：明确拒绝（不按 cwd 猜）。
        let relative = vec![Artifact {
            kind: ArtifactKind::Path,
            value: "out.md".to_owned(),
        }];
        let err = manager
            .update_task(
                &key,
                W1,
                TeamTaskState::InProgress,
                None,
                Some(&relative),
                1_100,
            )
            .unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
        assert!(format!("{err}").contains("must be absolute"), "{err}");

        // 路径不存在：拒绝（引用一个真的写出来的文件）。
        let missing = vec![Artifact {
            kind: ArtifactKind::Path,
            value: team_root.path().join("nope.md").display().to_string(),
        }];
        let err = manager
            .update_task(
                &key,
                W1,
                TeamTaskState::InProgress,
                None,
                Some(&missing),
                1_150,
            )
            .unwrap_err();
        assert!(format!("{err}").contains("does not exist"), "{err}");

        // 存在但越界（允许根 = 团队根 ∪ 共享区）。
        let outside_dir = tempfile::tempdir().unwrap();
        let outside_file = outside_dir.path().join("x.md");
        std::fs::write(&outside_file, b"hi").unwrap();
        let outside = vec![Artifact {
            kind: ArtifactKind::Path,
            value: outside_file.display().to_string(),
        }];
        let err = manager
            .update_task(
                &key,
                W1,
                TeamTaskState::InProgress,
                None,
                Some(&outside),
                1_200,
            )
            .unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
        assert!(
            format!("{err}").contains("outside the allowed roots"),
            "{err}"
        );

        // 板上没有留下任何产物。
        assert!(manager.task(&key).unwrap().artifacts.is_empty());
    }

    /// AC3：成员被杀 → 租约到期 → 任务回 `pending`、owner 清空、成员落 `Stalled`，
    /// 依赖它的任务因此不会被永久堵死。
    #[test]
    fn expired_lease_returns_task_to_pending_and_stalls_owner() {
        let manager = seeded();
        let mut dependent = task("t2");
        dependent.depends_on = vec!["t1".into()];
        manager.create_task(task("t1")).unwrap();
        manager.create_task(dependent).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        // 未到期：什么都不发生。
        assert!(manager
            .reclaim_expired(1_000 + 1_799_999)
            .unwrap()
            .is_empty());
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Claimed
        );

        let reclaimed = manager.reclaim_expired(1_000 + 1_800_000).unwrap();
        assert_eq!(reclaimed, vec![TaskRef::new(TEAM, "t1")]);

        let task = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
        assert_eq!(task.state, TeamTaskState::Pending);
        assert_eq!(task.owner, None);
        assert_eq!(task.claimed_at, None);
        assert_eq!(task.reclaim_count, 1);
        assert_eq!(manager.member(W1).unwrap().state, MemberState::Stalled);

        // 回收后任务可被重新认领（依赖链不会永久堵死）。
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W2, 1_000 + 1_800_001)
            .unwrap();
    }

    /// AC2：`turn_completed` 后成员落 `Idle` + `Unverified`，**任务仍在进行中**。
    #[test]
    fn turn_completed_leaves_the_task_in_progress_and_the_member_unverified() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::InProgress,
                None,
                None,
                1_050,
            )
            .unwrap();

        let state = manager
            .observe_signal(W1, MemberSignal::TurnCompleted, 1_100)
            .unwrap();
        assert_eq!(state, MemberState::Idle);
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::InProgress
        );
        assert_eq!(
            manager.verification(W1),
            Some(DoneVerification::Unverified),
            "无 L2 必须标记为未声明"
        );
    }

    /// design §6 硬规则 2/3：显式 `task_update(done)` 之后取证为 `verified`，
    /// 且随后迟到的 `TurnCompleted` 不得把它降级。
    #[test]
    fn explicit_done_is_verified_and_survives_late_signals() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .unwrap();
        assert_eq!(manager.verification(W1), Some(DoneVerification::Verified));

        manager
            .observe_signal(W1, MemberSignal::TurnCompleted, 1_200)
            .unwrap();
        assert_eq!(manager.verification(W1), Some(DoneVerification::Verified));
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Done
        );
    }

    /// 建队 + 队长**一次写入**：两步之间没有「没有队长」的中间态。
    #[test]
    fn a_team_and_its_lead_are_created_in_one_step() {
        let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
        let new_team = team("tm_2");
        let lead = TeamMember {
            team_id: "tm_2".into(),
            role: MemberRole::Lead,
            ..fixture_member("lead@tm_2", "tm_2")
        };
        manager
            .create_team_with_lead(new_team, lead)
            .expect("一次写入");

        assert!(manager.team("tm_2").is_some());
        assert_eq!(
            manager.member("lead@tm_2").map(|m| m.role),
            Some(MemberRole::Lead)
        );
        // 库与镜像同源（第二次启动靠库重建）。
        assert_eq!(manager.store().list_teams().expect("teams").len(), 1);
        assert_eq!(
            manager.store().list_members("tm_2").expect("members").len(),
            1
        );
    }

    /// 拒绝条件与两个单步方法同源：跨队的队长、非队长角色、已存在的团队 id。
    #[test]
    fn creating_a_team_with_a_mismatched_lead_is_refused() {
        let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());

        // ① 队长的 team_id 与团队不符 —— 否则会写出一个孤儿成员。
        let err = manager
            .create_team_with_lead(
                team("tm_2"),
                TeamMember {
                    team_id: "tm_other".into(),
                    role: MemberRole::Lead,
                    ..fixture_member("lead@tm_other", "tm_other")
                },
            )
            .expect_err("跨队");
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");

        // ② 角色不是 Lead：这个方法存在的理由就是「同时建队长」。
        let err = manager
            .create_team_with_lead(
                team("tm_2"),
                TeamMember {
                    role: MemberRole::Worker,
                    ..fixture_member("w@tm_2", "tm_2")
                },
            )
            .expect_err("非队长");
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");

        // ③ 团队 id 已存在（覆盖写会静默丢掉整队状态）。
        manager.create_team(team("tm_2")).unwrap();
        let err = manager
            .create_team_with_lead(
                team("tm_2"),
                TeamMember {
                    role: MemberRole::Lead,
                    ..fixture_member("lead@tm_2", "tm_2")
                },
            )
            .expect_err("重名");
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        // 拒绝时**没有**留下成员行。
        assert!(manager.member("lead@tm_2").is_none());
    }

    /// 归档成员 = **封存**（用户意图）+ 撤凭证；不写任何进程句柄。
    ///
    /// v22 起成员行没有 `terminal_id` 列，`Team` 也没有 `lead_session_id` —— 句柄是
    /// 进程期资源，「关掉它」这件事只剩 `sealed_at` 与空 `token_hash` 两个可持久事实。
    #[test]
    fn archiving_a_member_seals_it_and_revokes_its_credential() {
        let manager = seeded();
        assert_eq!(manager.member(W1).expect("member").sealed_at, None);

        manager.finish_member_close(W1, 1_000).expect("archive");

        let member = manager.member(W1).expect("member");
        assert_eq!(member.state, MemberState::Offline);
        assert_eq!(member.sealed_at, Some(1_000), "封存时刻必须落库");
        assert!(member.token_hash.is_empty(), "凭证必须立即作废");

        let stored = manager
            .store()
            .list_members(TEAM)
            .expect("members")
            .into_iter()
            .find(|row| row.id == W1)
            .expect("row");
        assert_eq!(stored.sealed_at, Some(1_000), "库与镜像同源");

        // 幂等：再封一次不报错，且时刻不被覆盖（第一次封存的时刻才是用户意图）。
        manager.finish_member_close(W1, 2_000).expect("re-archive");
        assert_eq!(manager.member(W1).expect("member").sealed_at, Some(1_000));
    }

    /// 签发会**轮换**：旧凭证立即失效。
    ///
    /// 保护的不变量：执行层重试 `issue_token` 时不会留下两把能用的钥匙
    /// （旧 hash 被覆盖，旧明文立刻解析不到主体）。
    #[test]
    fn issuing_twice_rotates_the_credential() {
        let manager = seeded();
        let first = manager.issue_token(W1, 1_000).expect("first");
        let second = manager.issue_token(W1, 2_000).expect("second");
        assert_ne!(first, second, "两次签发必须得到不同明文");

        let stored = manager.member(W1).expect("member").token_hash;
        assert_eq!(
            stored,
            crate::agent::team::identity::hash_token(&second),
            "库里必须是最近一次的 hash"
        );
        assert_ne!(
            stored,
            crate::agent::team::identity::hash_token(&first),
            "旧明文必须失效"
        );
    }

    /// 硬规则：取证按任务重置 —— 上一件任务的 `Verified` 不得延续到新任务。
    ///
    /// 这条是 `recompute_all_verification` 与 `claim_task` 的共同判据：
    /// 「成员完成过 t1」不等于「t2 也已被声明完成」。
    #[test]
    fn claim_resets_verification_for_the_new_task() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager.create_task(task("t2")).unwrap();

        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                1_100,
            )
            .unwrap();
        assert_eq!(manager.verification(W1), Some(DoneVerification::Verified));

        manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_200)
            .unwrap();
        assert_eq!(
            manager.verification(W1),
            Some(DoneVerification::Unverified),
            "领新任务即回到未声明"
        );

        // 新任务回合结束但未声明：仍为 Unverified，不得借用上一件的 Verified。
        manager
            .observe_signal(W1, MemberSignal::TurnCompleted, 1_300)
            .unwrap();
        assert_eq!(manager.verification(W1), Some(DoneVerification::Unverified));
    }

    /// design §6.1：审批请求把成员摆到 `Awaiting`、任务摆到 `awaiting_approval`。
    #[test]
    fn approval_request_moves_both_member_and_task() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        manager
            .observe_signal(W1, MemberSignal::ApprovalRequested, 1_100)
            .unwrap();
        assert_eq!(manager.member(W1).unwrap().state, MemberState::Awaiting);
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::AwaitingApproval
        );
    }

    /// 杀进程（`Exited`）→ 成员 `Offline`，任务仍 `InProgress` 等租约回收
    /// （`advance` 不替成员判死任务，design §2.1）。
    #[test]
    fn exited_marks_member_offline_and_leaves_reclaim_to_the_lease() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        manager
            .observe_signal(W1, MemberSignal::Exited, 1_100)
            .unwrap();
        assert_eq!(manager.member(W1).unwrap().state, MemberState::Offline);
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Claimed
        );

        manager.reclaim_expired(1_000 + 1_800_000).unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Pending
        );
        // 终态成员不得被洗成 Stalled。
        assert_eq!(manager.member(W1).unwrap().state, MemberState::Offline);
    }

    /// 重启恢复：板从库里读回，取证按任务板推导（硬规则 3），不需要第二份持久化状态。
    #[test]
    fn reload_restores_the_board_and_derives_verification() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("neeko.db");

        {
            let manager = TeamManager::new(TeamStore::open(&db).unwrap());
            manager.create_team(team(TEAM)).unwrap();
            manager
                .add_member(member(W1, "w1", MemberRole::Worker, TEAM))
                .unwrap();
            manager
                .add_member(member(W2, "w2", MemberRole::Worker, TEAM))
                .unwrap();
            manager.create_task(task("t1")).unwrap();
            manager
                .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
                .unwrap();
            manager
                .update_task(
                    &TaskRef::new(TEAM, "t1"),
                    W1,
                    TeamTaskState::Done,
                    Some("done"),
                    None,
                    1_100,
                )
                .unwrap();
        }

        let reloaded = TeamManager::load(
            TeamStore::open(&db).unwrap(),
            crate::common::paths::app_dir(),
        )
        .unwrap();
        assert_eq!(
            reloaded.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Done
        );
        assert_eq!(reloaded.team(TEAM).unwrap().name, "T");
        assert_eq!(reloaded.verification(W1), Some(DoneVerification::Verified));
        assert_eq!(
            reloaded.verification(W2),
            Some(DoneVerification::Unverified)
        );
        assert!(
            !reloaded.events(TEAM).unwrap().is_empty(),
            "audit survives reload"
        );
    }

    /// 一个团队只能有一个队长：第二个 `Lead` 被拒（否则两个主体都能 `team_close`）。
    #[test]
    fn second_lead_in_the_same_team_is_rejected() {
        let manager = seeded();
        let err = manager
            .add_member(member("lead2@tm_1", "lead2", MemberRole::Lead, TEAM))
            .unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    }

    /// 非正租约是配置错误：一认领就到期会让任务在板上「反复消失」。
    #[test]
    fn non_positive_lease_ttl_is_rejected_at_creation() {
        let manager = seeded();
        let mut t = task("t1");
        t.lease_ttl = 0;
        let err = manager.create_task(t).unwrap_err();
        assert!(matches!(err, AppError::InvalidInput(_)), "{err:?}");
    }

    /// **租约是活性信号，不是时长上限**：owner 一有动静就续期。
    ///
    /// 没有这条，回收器一上线就会去抢健康成员手里的活（一个跑 40 分钟的任务在
    /// `lease_ttl=1800s` 处被回收，成员还在写代码，而 `reclaim_count` 却往上加）。
    #[test]
    fn an_owner_update_renews_the_lease() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
            Some(1_000)
        );

        // 1_700s 后报进度：起租时间前移。
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::InProgress,
                Some("half"),
                None,
                1_000 + 1_700_000,
            )
            .unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
            Some(1_000 + 1_700_000),
            "owner 的活动必须续期"
        );

        // 于是按**最初**的起租时间判也不到期了。
        assert!(
            manager
                .reclaim_expired(1_000 + 1_800_000 + 1)
                .unwrap()
                .is_empty(),
            "续期后的任务不该被回收"
        );
    }

    /// hook 上报同样是活性证据（`turn_completed` 说明这个成员刚刚干完一轮）。
    #[test]
    fn a_hook_signal_from_the_owner_renews_the_lease() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        manager
            .observe_signal(W1, MemberSignal::TurnCompleted, 1_000 + 1_700_000)
            .unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
            Some(1_000 + 1_700_000)
        );
        assert!(manager
            .reclaim_expired(1_000 + 1_800_000 + 1)
            .unwrap()
            .is_empty());
    }

    /// 死亡信号**不**续期：`Exited` 之后按原起租时间就该回收，不能因为「它说它退出了」
    /// 又宽限一个 ttl（AC3 要的是尽快放手）。
    #[test]
    fn a_death_signal_does_not_renew_the_lease() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        manager
            .observe_signal(W1, MemberSignal::Exited, 1_000 + 1_700_000)
            .unwrap();
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().claimed_at,
            Some(1_000),
            "死亡信号不是活性证据"
        );
        assert_eq!(
            manager.reclaim_expired(1_000 + 1_800_000 + 1).unwrap(),
            vec![TaskRef::new(TEAM, "t1")]
        );
    }

    /// 没有活动的任务**仍然会**过期 —— 续期不能把 AC3 一起续掉。
    #[test]
    fn a_silent_task_still_expires() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();

        assert_eq!(
            manager.reclaim_expired(1_000 + 1_800_000 + 1).unwrap(),
            vec![TaskRef::new(TEAM, "t1")]
        );
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t1")).unwrap().state,
            TeamTaskState::Pending
        );
    }

    // ───────────────────────────────────────────────────────────────
    // 关闭（两相位的「归档」那一半，design §7.1）
    // ───────────────────────────────────────────────────────────────

    /// 单成员归档：`Offline` + 凭证作废 + 在飞任务回 `pending`，且 `reclaim_count` **不变**。
    ///
    /// 变异验证：把 `reclaim_count + 1` 加回来时本用例变红 —— 手动关队不是任务失败，
    /// 让它背锅会让「反复失败」这个指标失去意义（四轮之后任务会被冻结成 `blocked`）。
    #[test]
    fn finish_member_close_archives_and_releases_without_touching_reclaim_count() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager.create_task(task("t2")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W2, 1_000)
            .unwrap();

        let released = manager.finish_member_close(W1, 5_000).unwrap();
        assert_eq!(released, vec![TaskRef::new(TEAM, "t1")]);

        let member = manager.member(W1).unwrap();
        assert_eq!(member.state, MemberState::Offline);
        assert!(member.token_hash.is_empty(), "凭证必须立即作废");

        let task = manager.task(&TaskRef::new(TEAM, "t1")).unwrap();
        assert_eq!(task.state, TeamTaskState::Pending);
        assert_eq!(task.owner, None);
        assert_eq!(task.claimed_at, None);
        assert_eq!(task.reclaim_count, 0, "手动关队不是失败");

        // 别人的任务不受影响（释放是 per-member 的）。
        assert_eq!(
            manager.task(&TaskRef::new(TEAM, "t2")).unwrap().state,
            TeamTaskState::Claimed
        );
        assert_eq!(
            manager.member(W2).unwrap().state,
            MemberState::Spawned,
            "关一个成员不得波及其它人"
        );
    }

    /// **一条断言钉住三个事实**：归档之后 `state == Dead`、`terminal_id` 为空、`token_hash` 为空。
    ///
    /// # 为什么三条必须在同一个用例里
    ///
    /// 它们共同定义「这个成员不存在了」，而且**任缺一条都会让面板撒谎**：
    ///
    /// | 缺哪条 | 症状 |
    /// | --- | --- |
    /// | `state` | 花名册上还显示该成员可派活 |
    /// | `sealed_at` | 面板分不清「跑到一半退了」与「用户关掉了它」（两者的恢复动作相反）|
    /// | `token_hash` | 旧 token 还能调工具（直到门重建）|
    ///
    /// 变异验证：从 `archive_member` 里删掉 `member.sealed_at = ...` 时**只有**这里会红
    /// —— 其它关闭用例只看状态与凭证，封存时刻漏写是静默的。
    #[test]
    fn a_closed_member_is_sealed_and_has_no_credential() {
        let manager = seeded();
        // 反证：归档之前三项都不是终态（否则「已清空」不成判据）。
        let before = manager.member(W1).unwrap();
        assert_eq!(before.sealed_at, None, "夹具必须是一个未封存的成员");
        assert!(!before.token_hash.is_empty(), "夹具必须带一个已签发的凭证");
        assert_ne!(before.state, MemberState::Offline);

        manager.finish_member_close(W1, 5_000).unwrap();

        let member = manager.member(W1).unwrap();
        assert_eq!(member.state, MemberState::Offline);
        assert_eq!(
            member.sealed_at,
            Some(5_000),
            "归档必须写下封存时刻 —— 否则面板无法区分「可恢复」与「用户关掉了」"
        );
        assert!(member.token_hash.is_empty(), "凭证必须立即作废");
    }

    /// 整队关闭时队长的三列也要一起落地（队长行由 `finish_team_close` 归档）。
    #[test]
    fn sealing_a_team_also_seals_the_lead_and_revokes_its_credential() {
        let manager = seeded();
        manager
            .begin_team_close(TEAM, crate::agent::team::manager::now_millis())
            .unwrap();
        for id in [W1, W2] {
            manager.finish_member_close(id, 5_000).unwrap();
        }
        manager.finish_team_close(TEAM, 6_000).unwrap();

        let lead = manager.member(LEAD).unwrap();
        assert_eq!(lead.state, MemberState::Offline);
        assert_eq!(lead.sealed_at, Some(6_000), "队长的封存时刻同样要落");
        assert!(lead.token_hash.is_empty(), "队长的凭证同样要作废");
    }

    /// 记一次关闭请求**是一次写路径**：恰好一次脉冲。
    ///
    /// 反例（本用例挡的正是它）：用 `inner.lock()` 写审计 —— 库变了、面板却收不到任何信号，
    /// 抽屉里的事件流停在旧列表上（「我点了关闭，什么都没发生」）。而这类遗漏在所有行为
    /// 断言里都是静默的：审计行确实写进去了。
    #[test]
    fn recording_a_close_request_emits_exactly_one_pulse() {
        use crate::agent::team::fixtures::RecordingNotifier;

        let manager = seeded();
        let recorder = Arc::new(RecordingNotifier::new());
        manager.set_notifier(recorder.clone());
        let before = manager.epoch();

        manager
            .record_close_request(TEAM, Some(W1), true, 5_000)
            .unwrap();

        assert_eq!(recorder.pulses().len(), 1, "写路径恰好一次脉冲");
        assert!(manager.epoch() > before, "代数必须被推过");
        assert_eq!(recorder.pulses()[0], manager.epoch());
    }

    /// 改名：落库 + 镜像 + **恰好一次**脉冲 + 一条 `rename_team` 审计。
    ///
    /// 三条一起断言，因为少了任何一条都是一种真实的静默缺陷：
    /// - 只改镜像 ⇒ 重启后名字回去；
    /// - 只写库不改镜像 ⇒ 面板（与 `team_list`）继续显示旧名，直到重启；
    /// - 忘发脉冲 ⇒ 列表不重取，用户看到的是「点了改名，名字没变」。
    #[test]
    fn rename_team_updates_the_row_and_emits_exactly_one_pulse() {
        use crate::agent::team::fixtures::RecordingNotifier;

        let manager = seeded();
        let recorder = Arc::new(RecordingNotifier::new());
        manager.set_notifier(recorder.clone());
        let before = manager.epoch();
        let old_name = manager.team(TEAM).unwrap().name;

        manager.rename_team(TEAM, "  求和小队  ").unwrap();

        // 两端空白被裁掉（否则列表里会多出一对看不见的空格）
        assert_eq!(manager.team(TEAM).unwrap().name, "求和小队");
        assert_eq!(recorder.pulses().len(), 1, "写路径恰好一次脉冲");
        assert!(manager.epoch() > before, "代数必须被推过");

        let events = manager.events(TEAM).unwrap();
        let renamed = events
            .iter()
            .find(|event| event.kind == EVENT_RENAME_TEAM)
            .expect("改名要留一条审计（谁把旧名改成了什么）");
        assert_eq!(renamed.actor, crate::agent::team::resume::LOCAL_ACTOR);
        assert!(
            renamed
                .detail
                .as_deref()
                .is_some_and(|detail| detail.contains(&old_name) && detail.contains("求和小队")),
            "审计要点名旧名与新名：{:?}",
            renamed.detail,
        );
    }

    /// 名字不合规（空 / 控制字符 / 超预算）与未知团队都拒，两条都不写库。
    #[test]
    fn rename_team_rejects_invalid_names_and_unknown_teams() {
        let manager = seeded();
        let before = manager.team(TEAM).unwrap().name;

        // 判据只有一份（`name::validate_team_name`）：空、控制字符、超预算都是 `InvalidInput`。
        let too_long = "队".repeat(crate::agent::team::name::MAX_TEAM_NAME_CHARS + 1);
        for bad in [
            "",
            "   ",
            "\t\n",
            "前半\n后半",
            "零字节\u{0}",
            too_long.as_str(),
        ] {
            let err = manager.rename_team(TEAM, bad).unwrap_err();
            assert!(matches!(err, AppError::InvalidInput(_)), "{bad:?}: {err:?}");
        }
        assert_eq!(manager.team(TEAM).unwrap().name, before, "被拒的改名不写库");

        let err = manager.rename_team("tm_missing", "任意名字").unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    }

    /// 改成同名 ⇒ `Ok` 且**不写审计**（重复提交不该在事件流里刷出 N 条记录）。
    #[test]
    fn rename_team_to_the_same_name_is_a_noop() {
        let manager = seeded();
        let name = manager.team(TEAM).unwrap().name.clone();
        let events_before = manager.events(TEAM).unwrap().len();

        manager.rename_team(TEAM, &name).unwrap();

        assert_eq!(manager.events(TEAM).unwrap().len(), events_before);
    }

    /// worktree 改名：只有**注册在那一棵树**的团队改指新地址，别的单元一行不动。
    ///
    /// 匹配判据是逐字相等（两侧都是 `CheckoutPath::identity()` 字符串）：这里**不做**路径归一
    /// —— 归一只有一个出口（红线 12），而两侧本来就都是身份渲染。
    #[test]
    fn retarget_workspace_moves_only_the_teams_in_that_worktree() {
        let from = root().join("wt-a");
        let sibling = root().join("wt-b");
        let to = root().join("wt-renamed");
        let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
        manager
            .create_team(Team {
                workspace_worktree: Some(from.clone()),
                ..team(TEAM)
            })
            .unwrap();
        manager
            .create_team(Team {
                workspace_worktree: Some(sibling.clone()),
                ..team("tm_2")
            })
            .unwrap();

        let moved = manager.retarget_workspace(&from, &to).unwrap();

        assert_eq!(moved, 1, "只有 `from` 那一个团队命中");
        assert_eq!(
            manager.team(TEAM).unwrap().workspace_worktree,
            Some(to),
            "命中的团队改指新地址"
        );
        assert_eq!(
            manager.team("tm_2").unwrap().workspace_worktree,
            Some(sibling),
            "兄弟单元的团队一行不动"
        );
    }

    /// 一行改动 = 恰好一次脉冲 + 一条 `retarget_workspace` 审计。
    ///
    /// 两条一起断言：只改镜像 ⇒ 重启后地址回去；忘发脉冲 ⇒ 前端团队列表停在一个指向
    /// 旧路径的地址上（而面板看不出任何异常）。
    #[test]
    fn retarget_workspace_emits_exactly_one_pulse_and_an_audit_row() {
        use crate::agent::team::fixtures::RecordingNotifier;

        let from = root().join("wt-a");
        let to = root().join("wt-renamed");
        let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
        manager
            .create_team(Team {
                workspace_worktree: Some(from.clone()),
                ..team(TEAM)
            })
            .unwrap();
        let recorder = Arc::new(RecordingNotifier::new());
        manager.set_notifier(recorder.clone());
        let before = manager.epoch();

        manager.retarget_workspace(&from, &to).unwrap();

        assert_eq!(recorder.pulses().len(), 1, "写路径恰好一次脉冲");
        assert!(manager.epoch() > before, "代数必须被推过");

        let events = manager.events(TEAM).unwrap();
        let retargeted = events
            .iter()
            .find(|event| event.kind == EVENT_RETARGET_WORKSPACE)
            .expect("改地址要留一条审计（旧的注册地址 → 新的）");
        assert_eq!(retargeted.actor, crate::agent::team::resume::LOCAL_ACTOR);
        assert!(
            retargeted.detail.as_deref().is_some_and(|detail| {
                detail.contains(&from.display().to_string())
                    && detail.contains(&to.display().to_string())
            }),
            "审计要点名旧路径与新路径：{:?}",
            retargeted.detail,
        );
    }

    /// 幂等 + 落库：同参再调一次返回 0；重启（同一份库）读回来**就是**新地址。
    ///
    /// 只改内存镜像的实现会在这里绿着返回 0 —— 所以「读回来」这一步不可省。
    #[test]
    fn retarget_workspace_is_idempotent_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("neeko.db");
        let from = root().join("wt-a");
        let to = root().join("wt-renamed");

        {
            let manager = TeamManager::new(TeamStore::open(&db).unwrap());
            manager
                .create_team(Team {
                    workspace_worktree: Some(from.clone()),
                    ..team(TEAM)
                })
                .unwrap();
            assert_eq!(manager.retarget_workspace(&from, &to).unwrap(), 1);
            assert_eq!(
                manager.retarget_workspace(&from, &to).unwrap(),
                0,
                "第二次已经没有人停在旧地址上"
            );
            assert_eq!(
                manager.retarget_workspace(&to, &to).unwrap(),
                0,
                "同参（`from == to`）也是 0"
            );
        }

        let reloaded = TeamManager::load(
            TeamStore::open(&db).unwrap(),
            crate::common::paths::app_dir(),
        )
        .unwrap();
        assert_eq!(
            reloaded.team(TEAM).unwrap().workspace_worktree,
            Some(to),
            "持久化行必须跟着改（否则重启后又指回不存在的目录）"
        );
    }

    /// 没有团队停在 `from` 上 ⇒ 0，且不写审计（团队列表只是白推一次代数）。
    #[test]
    fn retarget_workspace_without_a_match_moves_nothing() {
        let home = root().join("wt-a");
        let manager = TeamManager::new(TeamStore::open_in_memory().unwrap());
        manager
            .create_team(Team {
                workspace_worktree: Some(home.clone()),
                ..team(TEAM)
            })
            .unwrap();
        let events_before = manager.events(TEAM).unwrap().len();

        let moved = manager
            .retarget_workspace(&root().join("wt-other"), &root().join("wt-renamed"))
            .unwrap();

        assert_eq!(moved, 0);
        assert_eq!(
            manager.team(TEAM).unwrap().workspace_worktree,
            Some(home),
            "没命中的团队一行不动"
        );
        assert_eq!(
            manager.events(TEAM).unwrap().len(),
            events_before,
            "没有改动就没有审计"
        );
    }

    /// 三个计数与板上的行一致，且**不改**代数（读路径）。
    #[test]
    fn task_counts_reports_total_open_and_done() {
        let manager = seeded();
        for id in ["t1", "t2", "t3", "t4"] {
            manager.create_task(task(id)).unwrap();
        }
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t1"),
                W1,
                TeamTaskState::Done,
                None,
                None,
                2_000,
            )
            .unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t2"), W1, 1_000)
            .unwrap();
        manager
            .update_task(
                &TaskRef::new(TEAM, "t2"),
                W1,
                TeamTaskState::Failed,
                None,
                None,
                2_000,
            )
            .unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t3"), W2, 1_000)
            .unwrap();

        let before = manager.epoch();
        let counts = manager.task_counts(TEAM);
        assert_eq!(
            counts,
            TaskCounts {
                total: 4,
                open: 2,
                done: 1
            }
        );
        assert_eq!(manager.epoch(), before, "读路径不得改代数");
        // 另一个队互不影响（键是 `TaskRef`，不是裸 id）。
        assert_eq!(manager.task_counts("tm_other"), TaskCounts::default());
    }

    /// 队长不能走「单成员关闭」：关队长 = 关队。
    #[test]
    fn the_lead_cannot_be_closed_as_a_member() {
        let manager = seeded();
        let err = manager.finish_member_close(LEAD, 5_000).unwrap_err();
        let AppError::InvalidInput(message) = err else {
            panic!("关队长必须是 InvalidInput，实际 {err:?}");
        };
        assert!(message.contains(LEAD), "{message}");
        assert!(message.contains("without `member_id`"), "{message}");
        assert_eq!(manager.member(LEAD).unwrap().state, MemberState::Spawned);
    }

    /// 幂等：对已归档的成员再关一次是**空操作**（不报错、不重复审计）。
    ///
    /// 这条是整队关闭可重试的前提：重试会把同样的目标集再走一遍。
    #[test]
    fn finishing_a_member_close_twice_is_a_no_op() {
        let manager = seeded();
        assert!(manager.finish_member_close(W1, 5_000).unwrap().is_empty());
        let before = manager.events(TEAM).unwrap().len();

        assert!(
            manager.finish_member_close(W1, 6_000).unwrap().is_empty(),
            "重复关闭不得再释放任务"
        );
        assert_eq!(
            manager.events(TEAM).unwrap().len(),
            before,
            "重复关闭不得重复记审计"
        );
    }

    /// 整队关闭：`open → closing → sealed`，`sealed_at` 写入，全员 `Offline`。
    #[test]
    fn a_team_close_walks_open_closing_sealed() {
        let manager = seeded();
        let targets = manager.begin_team_close(TEAM, 1_000).unwrap();
        assert_eq!(targets, vec![W1.to_owned(), W2.to_owned()]);
        assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Closing);

        for member_id in [W1, W2] {
            manager.finish_member_close(member_id, 1_000).unwrap();
        }
        manager.finish_team_close(TEAM, 2_000).unwrap();

        let team = manager.team(TEAM).unwrap();
        assert_eq!(team.state, TeamState::Sealed);
        assert_eq!(team.sealed_at, Some(2_000));
        for member_id in [LEAD, W1, W2] {
            let member = manager.member(member_id).unwrap();
            assert_eq!(member.state, MemberState::Offline, "{member_id} 必须归档");
            assert!(member.token_hash.is_empty(), "{member_id} 凭证必须作废");
        }
    }

    /// 幂等：已 `Sealed` 的队再关一次 = `Ok`，且 `sealed_at` **不被重写**。
    #[test]
    fn closing_a_sealed_team_keeps_the_first_sealed_at() {
        let manager = seeded();
        manager.begin_team_close(TEAM, 1_000).unwrap();
        for member_id in [W1, W2] {
            manager.finish_member_close(member_id, 1_000).unwrap();
        }
        manager.finish_team_close(TEAM, 2_000).unwrap();

        assert!(
            manager.begin_team_close(TEAM, 9_000).unwrap().is_empty(),
            "已关闭的队没有进程可关"
        );
        manager.finish_team_close(TEAM, 9_000).unwrap();
        assert_eq!(
            manager.team(TEAM).unwrap().sealed_at,
            Some(2_000),
            "第一次关闭的时间是事实，不得被重试改写"
        );
    }

    // ───────────────────────────────────────────────────────────────
    // 启动归位（`reconcile_boot`）
    // ───────────────────────────────────────────────────────────────

    /// 归位把「上一个进程的运行态」变回事实：成员 `offline` + 凭证作废，意图不动。
    ///
    /// 反证：三个前提在归位前都成立（非终态 / 有凭证 / 未封存），否则「改过了」不成判据。
    #[test]
    fn boot_reconcile_resets_runtime_and_revokes_credentials() {
        let manager = seeded();
        let before = manager.member(W1).expect("w1");
        assert!(!before.token_hash.is_empty(), "前提：夹具成员带已签发凭证");
        assert_ne!(before.state, MemberState::Offline, "前提：夹具是运行态");
        assert_eq!(before.sealed_at, None, "前提：未封存");

        let report = manager.reconcile_boot().expect("reconcile");

        let w1 = manager.member(W1).expect("w1");
        assert_eq!(w1.state, MemberState::Offline, "进程不可能跨重启存活");
        assert!(w1.token_hash.is_empty(), "幽灵授权必须撤销");
        assert_eq!(
            w1.sealed_at, None,
            "归位**不得**写封存时刻：那是用户意图，重启不是关掉它的理由"
        );
        // 报告只记事实，且按 id 排序（不随 HashMap 迭代顺序摆动）。
        let ids: Vec<&str> = report
            .teams
            .iter()
            .map(|row| row.team_id.as_str())
            .collect();
        assert_eq!(ids, vec![TEAM]);
        assert_eq!(report.teams[0].members_offline, 3, "队长 + 两名成员");
        assert_eq!(report.teams[0].credentials_revoked, 3);
        assert!(!report.teams[0].reopened, "open 的队不需要重开");

        // 审计：一个队一条，且类别是归位（不是 close_* —— 重启不是用户动作）。
        let events = manager.store().list_events(TEAM).expect("events");
        let reconcile_events: Vec<_> = events
            .iter()
            .filter(|event| event.kind == EVENT_BOOT_RECONCILE)
            .collect();
        assert_eq!(reconcile_events.len(), 1, "一个队一条归位审计");
        assert_eq!(reconcile_events[0].actor, RECONCILE_ACTOR);
    }

    /// `closing` 的收尾者随进程一起没了 ⇒ 这个队永远关不完，必须回到 `open`。
    ///
    /// 反例（本用例挡的正是它）：重启后团队停在 `closing`，此后每次 `team_close` 都走
    /// 「没有活成员可关」的分支却落不了终态 —— 用户看到「关了但没关掉」，且**无法恢复**。
    #[test]
    fn boot_reconcile_reopens_a_closing_team() {
        let manager = seeded();
        manager.begin_team_close(TEAM, 1_000).expect("begin close");
        assert_eq!(manager.team(TEAM).expect("team").state, TeamState::Closing);

        let report = manager.reconcile_boot().expect("reconcile");

        let team = manager.team(TEAM).expect("team");
        assert_eq!(team.state, TeamState::Open, "收尾者不在 ⇒ 回到可操作状态");
        assert_eq!(team.sealed_at, None, "没有关完就没有封存时刻");
        assert!(report.teams[0].reopened);
    }

    /// 已经封存的队**不得**被归位复活：封存是用户意图，跨重启同样有效。
    ///
    /// 归位只改运行态（成员 `offline` + 撤凭证），一个字节都不碰意图。
    #[test]
    fn boot_reconcile_never_unseals_a_sealed_team() {
        let manager = seeded();
        manager.begin_team_close(TEAM, 1_000).expect("begin");
        for id in [W1, W2] {
            manager
                .finish_member_close(id, 1_000)
                .expect("close member");
        }
        manager.finish_team_close(TEAM, 2_000).expect("seal");
        // 人为造一个「封存了但运行态还在跑」的行（真实形态：封存与进程收尾之间有窗口，
        // 而那个窗口被重启截断）。
        {
            let mut inner = manager.inner.lock();
            let member = inner.members.get_mut(W1).expect("w1");
            member.state = MemberState::Running;
            member.token_hash = "sha256:ghost".into();
            let snapshot = member.clone();
            manager.store().upsert_member(&snapshot).expect("persist");
        }

        manager.reconcile_boot().expect("reconcile");

        let team = manager.team(TEAM).expect("team");
        assert_eq!(team.state, TeamState::Sealed, "封存跨重启有效");
        assert_eq!(team.sealed_at, Some(2_000), "封存时刻不得被改写");
        let w1 = manager.member(W1).expect("w1");
        assert_eq!(w1.state, MemberState::Offline, "运行态照样归位");
        assert!(w1.token_hash.is_empty(), "幽灵授权照样撤销");
        assert_eq!(w1.sealed_at, Some(1_000), "成员封存时刻同样不得被改写");
    }

    /// 归位是幂等的：第二次调用是空操作，也不再产生审计行。
    #[test]
    fn boot_reconcile_is_idempotent() {
        let manager = seeded();
        let first = manager.reconcile_boot().expect("first");
        assert!(!first.is_empty());

        let second = manager.reconcile_boot().expect("second");
        assert!(second.is_empty(), "第二次不得报告任何变化");
        let events = manager.store().list_events(TEAM).expect("events");
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind == EVENT_BOOT_RECONCILE)
                .count(),
            1,
            "干净的重启不该在审计里制造噪音"
        );
    }

    // ───────────────────────────────────────────────────────────────
    // 恢复（`mark_member_resumed` / `members_of`）
    // ───────────────────────────────────────────────────────────────

    /// 恢复把一行**终态**成员写回 `spawned`：新进程不是「离线」，否则关队时会被当成
    /// 已经死了（团队提前 seal，而进程还在跑）。
    #[test]
    fn resuming_moves_an_offline_member_back_to_spawned() {
        let manager = seeded();
        manager.reconcile_boot().expect("reconcile");
        assert_eq!(manager.member(W1).unwrap().state, MemberState::Offline);

        manager.mark_member_resumed(W1, 5_000).expect("resume");

        assert_eq!(manager.member(W1).unwrap().state, MemberState::Spawned);
        let events = manager
            .store()
            .list_events(TEAM)
            .expect("events")
            .into_iter()
            .filter(|event| event.kind == crate::agent::team::resume::EVENT_RESUME_MEMBER)
            .collect::<Vec<_>>();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].subject.as_deref(), Some(W1));
        assert_eq!(events[0].actor, crate::agent::team::resume::LOCAL_ACTOR);
        let detail = events[0].detail.as_deref().expect("detail");
        assert!(
            detail.contains("native=native-w1"),
            "审计必须带上原生 id（「接着哪个对话」是恢复唯一的事实）：{detail}"
        );
    }

    /// 已经是运行态的成员：`mark_member_resumed` 是 **no-op**（不写库、不审计）。
    ///
    /// 这是幂等的另一半：`team_resume` 会跳过 live 成员，但竞态窗口里状态可能已经被
    /// 别的路径写成运行态 —— 那时再敲一次不该制造一条假审计。
    #[test]
    fn marking_a_running_member_resumed_is_a_no_op() {
        let manager = seeded();
        let before = manager.member(W1).unwrap();
        assert_eq!(before.state, MemberState::Spawned, "前提：夹具是运行态");

        manager.mark_member_resumed(W1, 5_000).expect("resume");

        assert_eq!(manager.member(W1).unwrap().state, MemberState::Spawned);
        assert!(
            !manager
                .store()
                .list_events(TEAM)
                .expect("events")
                .iter()
                .any(|event| event.kind == crate::agent::team::resume::EVENT_RESUME_MEMBER),
            "重复恢复不得写审计"
        );
    }

    /// `stalled` 是**活性裁决**，不是运行态：恢复起的是新进程，旧裁决必须被清掉。
    ///
    /// 反证：把 `is_reporting_member_state` 写成「非终态即运行态」（即把 `Stalled` 也当
    /// 运行态）→ 本用例红，而花名册会在一个刚恢复的成员上显示「停滞」。
    #[test]
    fn resuming_a_stalled_member_clears_the_stall() {
        let manager = seeded();
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        manager.reclaim_expired(1_000 + 1_800_000).unwrap();
        assert_eq!(
            manager.member(W1).unwrap().state,
            MemberState::Stalled,
            "前提：租约到期把 owner 落成 stalled"
        );

        manager.mark_member_resumed(W1, 2_000).expect("resume");

        assert_eq!(
            manager.member(W1).unwrap().state,
            MemberState::Spawned,
            "新进程不是「停滞」的那一个"
        );
    }

    /// 封存是用户意图：恢复**不得**清掉 `sealed_at`，也不得把行翻回运行态。
    #[test]
    fn resume_never_clears_the_seal() {
        let manager = seeded();
        manager.finish_member_close(W1, 1_000).unwrap();
        let sealed = manager.member(W1).unwrap();
        assert!(sealed.sealed_at.is_some(), "前提：归档写了封存时刻");

        manager.mark_member_resumed(W1, 2_000).expect("resume");

        let after = manager.member(W1).unwrap();
        assert_eq!(
            after.sealed_at, sealed.sealed_at,
            "封存时刻不得被恢复改写（那是用户关掉它的那一次）"
        );
        assert_eq!(
            after.state,
            MemberState::Offline,
            "封存成员不得被翻回运行态（否则关队会把它当成活成员）"
        );
    }

    /// `members_of` 是**排序后**的团队花名册：`HashMap` 的迭代顺序不稳定，而恢复报告
    /// 与审计的顺序必须是确定的。
    #[test]
    fn members_of_returns_one_team_sorted_by_id() {
        let manager = seeded();
        let mut other = manager.member(LEAD).unwrap();
        other.id = "lead@tm_other".into();
        other.team_id = "tm_other".into();
        manager.create_team(team("tm_other")).unwrap();
        manager.add_member(other).unwrap();

        let ids: Vec<String> = manager
            .members_of(TEAM)
            .into_iter()
            .map(|member| member.id)
            .collect();
        assert_eq!(ids, vec![LEAD, W1, W2], "只含本队、按 id 排序");
        assert_eq!(manager.members_of("tm_missing").len(), 0);
    }

    /// 成员还没关完就落终态 → `Conflict` 并点名还活着的成员。
    #[test]
    fn sealing_a_team_with_open_members_is_refused() {
        let manager = seeded();
        manager.begin_team_close(TEAM, 1_000).unwrap();
        manager.finish_member_close(W1, 1_000).unwrap();

        let err = manager.finish_team_close(TEAM, 2_000).unwrap_err();
        let AppError::Conflict(message) = err else {
            panic!("还有成员没关必须 Conflict，实际 {err:?}");
        };
        assert!(message.contains(W2), "必须点名还活着的成员：{message}");
        assert!(!message.contains(W1), "已关掉的成员不该被点名：{message}");
        assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Closing);
        assert_eq!(manager.team(TEAM).unwrap().sealed_at, None);
    }

    /// 跳过 `begin_team_close` 直接落终态 → `Conflict`（先关进程、再落终态的顺序）。
    #[test]
    fn sealing_an_active_team_is_refused() {
        let manager = seeded();
        let err = manager.finish_team_close(TEAM, 2_000).unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
        assert_eq!(manager.team(TEAM).unwrap().state, TeamState::Open);
    }

    /// 已 `Offline` 的 worker **也**在待关列表里：那是「terminal 里可能还挂着一个会话」的
    /// 唯一可重试路径（`close` 幂等，重复确认无害）。
    #[test]
    fn offline_members_are_still_handed_to_the_executor_for_a_retry() {
        let manager = seeded();
        manager
            .observe_signal(W2, MemberSignal::Exited, 1_000)
            .unwrap();

        let targets = manager.begin_team_close(TEAM, 2_000).unwrap();
        assert_eq!(
            targets,
            vec![W1.to_owned(), W2.to_owned()],
            "已 Dead 的成员也要再确认一次（否则那条会话永远没人收）"
        );
    }

    /// 关闭是**写路径**：它会唤醒等待者并给面板发一次脉冲（且恰好一次）。
    #[test]
    fn closing_seals_emit_exactly_one_pulse_per_write() {
        let manager = seeded();
        let notifier = std::sync::Arc::new(crate::agent::team::fixtures::RecordingNotifier::new());
        manager.set_notifier(notifier.clone());

        manager.begin_team_close(TEAM, 1_000).unwrap();
        assert_eq!(notifier.pulses().len(), 1, "一次写恰好一次脉冲");
    }

    /// 删队是**破坏性**写路径：只允许删 `closed`。
    ///
    /// 三条判据（缺一条都会变成「进程还在跑但界面上看不见了」）：
    /// 1. `active` / `closing` 一律 `Conflict`，且错误里点名当前状态与下一步；
    /// 2. `closed` 删得掉，且**镜像与库同步**（`team()` / `member()` / `task()` 全部消失）；
    /// 3. 已不存在 ⇒ `NotFound`（不是静默 `Ok`：面板在竞态下不该报假成功）。
    #[test]
    fn only_a_closed_team_can_be_deleted() {
        let manager = seeded();
        // 板上放一张活任务并让它被认领：认领会往 `verification` 里写一条水位线，
        // 于是「删队有没有把它清掉」才有物可查（不建任务的话那条断言是空转的）。
        manager.create_task(task("t1")).unwrap();
        manager
            .claim_task(&TaskRef::new(TEAM, "t1"), W1, 1_000)
            .unwrap();
        assert!(
            manager.inner.lock().verification.contains_key(W1),
            "夹具前提：认领后应当有一条取证水位线"
        );

        // ① 还活着（`active`）：拒绝，并指出下一步。
        let err = manager.delete_team(TEAM).expect_err("active 不可删");
        let AppError::Conflict(message) = err else {
            panic!("active 删队必须 Conflict，实际 {err:?}");
        };
        // 状态用本文件既有的 Debug 口径（`Active` / `Closing`），不另造 enum→文本投影。
        assert!(message.contains("Open"), "必须点名当前状态：{message}");
        assert!(
            message.contains("close it before deleting"),
            "必须指出下一步：{message}"
        );
        assert!(manager.team(TEAM).is_some(), "拒绝时不得删任何东西");

        // ② 关到一半（`closing`）：同样拒绝 —— 那正是「还有成员关不掉」的状态。
        manager.begin_team_close(TEAM, 1_000).unwrap();
        let err = manager.delete_team(TEAM).expect_err("closing 不可删");
        let AppError::Conflict(message) = err else {
            panic!("closing 删队必须 Conflict，实际 {err:?}");
        };
        assert!(message.contains("Closing"), "必须点名当前状态：{message}");

        // ③ 关完之后才能删。
        for member_id in [W1, W2] {
            manager.finish_member_close(member_id, 1_000).unwrap();
        }
        manager.finish_team_close(TEAM, 2_000).unwrap();
        manager.delete_team(TEAM).expect("closed 可删");

        // 镜像与库必须同一步：只删库会让 `team_list`（读镜像）继续列出一个不存在的队。
        assert!(manager.team(TEAM).is_none());
        assert!(manager.member(LEAD).is_none(), "成员镜像必须一并清掉");
        assert!(
            manager.task(&TaskRef::new(TEAM, "t1")).is_none(),
            "任务镜像必须一并清掉"
        );
        assert!(
            manager.store().list_teams().expect("teams").is_empty(),
            "库里的行必须一并删掉（成员 / 任务 / 审计走级联）"
        );
        // 第四个内存容器：`verification` 以成员 id 为键，没有 team_id 可过滤。
        // 不清的话它**当前**读不到（四个读入口都先查 `members`），但它是只增不减的，
        // 而 `Inner` 的契约是与库在同一把锁内一起改。
        assert!(
            manager.inner.lock().verification.is_empty(),
            "取证水位线必须随成员一起清掉（否则残留键永不回收）"
        );

        // ④ 已经不存在了 ⇒ `NotFound`（不假装成功）。
        let err = manager.delete_team(TEAM).expect_err("再删一次");
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    }

    /// 删队是写路径：恰好一次脉冲（面板据此重取清单，行才会真的消失）。
    #[test]
    fn deleting_a_team_emits_exactly_one_pulse() {
        let manager = seeded();
        manager.begin_team_close(TEAM, 1_000).unwrap();
        for member_id in [W1, W2] {
            manager.finish_member_close(member_id, 1_000).unwrap();
        }
        manager.finish_team_close(TEAM, 2_000).unwrap();

        let notifier = std::sync::Arc::new(crate::agent::team::fixtures::RecordingNotifier::new());
        manager.set_notifier(notifier.clone());

        manager.delete_team(TEAM).unwrap();
        assert_eq!(notifier.pulses().len(), 1, "一次删队恰好一次脉冲");

        // 反证：拒绝路径**不改数据**。这里刻意**不断言脉冲数** —— `lock_writing` 的守卫在
        // `?` 早退路径上也会置位 + notify，那是刻意的（漏唤醒不可恢复，多余唤醒只是让等待者
        // 重查一次）；把「拒绝也发脉冲」钉进测试等于把一个可优化掉的实现细节变成契约。
        // 要钉的是「拒绝不改数据」，那是本用例后半段在做的事。
        manager.create_team(team("tm_2")).unwrap();
        assert!(manager.delete_team("tm_2").is_err());
        assert!(manager.team("tm_2").is_some(), "拒绝时不得删任何东西");
        assert_eq!(
            manager.store().list_teams().expect("teams").len(),
            1,
            "库里仍然只有那一个未删除的队"
        );
    }

    // ── note_agent_session_id（成员原生会话 id）────────────────────────
    //
    // 它是「已退出成员仍能打开历史 transcript」的唯一依据（`archive_member` 清
    // terminalId，但会话文件还在磁盘上）。四条分支各钉一条：
    // 首见写库 / 空串跳过 / 同值跳过 / 未知成员 NotFound。

    /// 首见写入：镜像与库同时落地（返回 `true`）。
    #[test]
    fn note_agent_session_id_records_the_first_value_in_mirror_and_store() {
        let manager = seeded();
        assert!(manager.note_agent_session_id(W1, "native-new").unwrap());

        let member = manager.member(W1).expect("member");
        assert_eq!(member.agent_session_id.as_deref(), Some("native-new"));
        // 库也要有（不是只改镜像 —— 重启后要能读回来）
        let stored = manager
            .store()
            .list_members(TEAM)
            .expect("members")
            .into_iter()
            .find(|m| m.id == W1)
            .expect("w1 in store");
        assert_eq!(stored.agent_session_id.as_deref(), Some("native-new"));
    }

    /// 空串 / 纯空白：跳过（返回 `false`，不写、不报错）。
    ///
    /// 夹具成员自带 `native-w1`（`fixtures.rs`），所以这里断言的是「值**保持不变**」——
    /// 空白上报既不能写入也不得清空已有的值。
    #[test]
    fn note_agent_session_id_ignores_blank_values() {
        let manager = seeded();
        assert!(!manager.note_agent_session_id(W1, "").unwrap());
        assert!(!manager.note_agent_session_id(W1, "   \n\t ").unwrap());
        assert_eq!(
            manager
                .member(W1)
                .expect("member")
                .agent_session_id
                .as_deref(),
            Some("native-w1")
        );
    }

    /// 同值重复上报：不重写（返回 `false`），值不变。
    ///
    /// 夹具成员的 native id 就是 `native-w1`，所以「同值」= 再报一次 `native-w1`。
    #[test]
    fn note_agent_session_id_is_idempotent_for_the_same_value() {
        let manager = seeded();
        assert!(!manager.note_agent_session_id(W1, "native-w1").unwrap());
        assert_eq!(
            manager
                .member(W1)
                .expect("member")
                .agent_session_id
                .as_deref(),
            Some("native-w1")
        );
    }

    /// 未知成员 ⇒ `NotFound`（不静默忽略：调用链上游是观察者，它要知道信号对不上）。
    #[test]
    fn note_agent_session_id_on_an_unknown_member_is_not_found() {
        let manager = seeded();
        let err = manager
            .note_agent_session_id("ghost@tm_1", "native-1")
            .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)), "{err:?}");
    }
}
