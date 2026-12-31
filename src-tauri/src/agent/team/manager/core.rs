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

use crate::common::utils::time::now_millis;
use parking_lot::{Mutex, MutexGuard, RwLock};
use std::collections::HashMap;
use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::Arc;

use super::wake::TeamWake;
use crate::agent::team::events::TeamNotifier;
use crate::agent::team::store::{TeamEventRecord, TeamStore};
use crate::agent::team::types::{
    DoneVerification, MemberRole, MemberState, RolePreset, TaskRef, Team, TeamMember, TeamTask,
    TeamTaskState,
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
pub(super) const fn renew_lease(task: &mut TeamTask, now: i64) {
    // 终态不续期：`done` / `failed` 的任务已经离开 active 集，`reclaim_expired` 不会再看它。
    if task.state.is_active() {
        task.claimed_at = Some(now);
    }
}

pub(super) const fn is_terminal_member(state: MemberState) -> bool {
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
pub(super) const fn is_reporting_member_state(state: MemberState) -> bool {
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
    pub(super) store: TeamStore,
    /// 团队共享区的**根**（`team/<team_id>/share` 的 base）。组合根传 storage 根 ——
    /// 与成员隔离配置目录、成员 env 里的 `NEEKO_TEAM_SHARE_DIR` 同一个来源；管理器对
    /// artifacts 的路径校验用它（红线 8）。默认根 = `paths::app_dir()`（生产装配）。
    pub(super) share_root: PathBuf,
    pub(super) inner: Mutex<Inner>,
    /// 变更唤醒句柄（`team_wait` 的等待者挂在它上面，design §4.3）。
    pub(super) wake: TeamWake,
    /// 前端事件端口（**晚绑定**：启动期 hydrate 时还没有窗口，见
    /// [`TeamManager::set_notifier`]）。`None` = 还没有前端在听，静默不发。
    pub(super) notifier: RwLock<Option<Arc<dyn TeamNotifier>>>,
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
pub(super) struct WriteGuard<'a> {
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
pub(super) struct Inner {
    pub(super) teams: HashMap<String, Team>,
    pub(super) members: HashMap<String, TeamMember>,
    /// 任务镜像，键是 [`TaskRef`]（`team_id` + `id`），**不是** `id`。
    ///
    /// `t1` 在每个队都存在，所以 `HashMap<String, TeamTask>` 会让两个队的 `t1` 互相覆盖
    /// —— 症状是「改 A 队的任务，B 队的同名任务跟着变了」，而任何单队测试都发现不了。
    pub(super) tasks: HashMap<TaskRef, TeamTask>,
    /// 每个成员的取证水位线（`verified` 只能由显式 `task_update(done)` / `force_done` 抬高）。
    ///
    /// 不进库：design §6 硬规则 3 说 done 的权威是任务板，所以重启后由
    /// 「该成员是否有 `done` 任务」重新推导（[`TeamManager::derive_verification`]），
    /// 不需要第二份会漂移的持久化状态。
    pub(super) verification: HashMap<String, DoneVerification>,
    /// 角色库镜像（键 = 名字；真相源是 `team_role` 表，启动 hydrate，见 [`Self::load`]）。
    pub(super) roles: HashMap<String, RolePreset>,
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
    pub(super) fn lock_writing(&self) -> WriteGuard<'_> {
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
    /// 共享库（供测试与组合根）。
    #[must_use]
    pub const fn store(&self) -> &TeamStore {
        &self.store
    }

    // ═══════════════════════════════════════════════════════════════════
    // 读（不迁移状态）
    // ═══════════════════════════════════════════════════════════════════
    /// 追加一条审计记录，并刷新内存镜像里对应团队的 id 上限（无状态，仅写库）。
    ///
    /// 审计失败**必须**让整个迁移失败：一条没有审计的 `force_done` 等于一次不可追责的
    /// 判死，不如直接报错让调用方重试。
    pub(super) fn audit(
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
            let has_active = owned.iter().any(|t| t.state.is_active());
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

/// 团队的队长行 id（`None` = 没有队长行，**数据缺陷**）。
///
/// 收 `&Inner`：两个调用方都在持锁处用它 —— 关闭路径的审计 `actor`（[`lead_of`]）与
/// 对外只读访问器 [`TeamManager::lead_member_id`]。共享这一份查找（不是两边各写一遍
/// `find(..)`）是因为“谁是队长”在审计与 UI 两处必须同源。
pub(super) fn lead_id_in(inner: &Inner, team_id: &str) -> Option<String> {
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
pub(super) fn lead_of(inner: &Inner, team_id: &str) -> String {
    lead_id_in(inner, team_id).unwrap_or_else(|| "system".to_owned())
}

pub(super) const fn conflict(message: String) -> AppError {
    AppError::Conflict(message)
}

pub(super) const fn not_found(message: String) -> AppError {
    AppError::NotFound(message)
}

pub(super) const fn invalid(message: String) -> AppError {
    AppError::InvalidInput(message)
}
