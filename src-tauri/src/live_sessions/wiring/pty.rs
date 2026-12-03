//! terminal 生产者：PTY / WSL / SSH 会话的注册、活动与退出。
//!
//! 状态只经注册表改变，本模块提供三件事：
//!
//! 1. **登记**（[`LiveTerminal::register`]）：进程创建后立即登记，早于退出信号生产者；
//! 2. **活动**（[`OutputActivity`]）：输出流动 = 在跑，静默 = 回到就绪（唯一的「推断」，见下）；
//!    该推断经 [`Registry::apply_activity`]，rank 最低，同一轮里自动输给 CLI 的自报；
//! 3. **退出 / 关闭**（[`exit_and_notify`]；关闭与注销的唯一入口在
//!    [`crate::live_sessions::lifecycle`]）。
//!
//! 本模块只负责**把原生事实变成信号**；「转移 + 通知」的收尾在注册表域，不在生产者里。
//!
//! 会话的**标题与 has_user_input** 不在这里产生：用户输入只有前端分得清「人敲的」与「我们自动
//! 启动 agent 的那一行」，故由前端经 `report_live_session_activity` 上报活动 + 行文本；
//! **行文本能否当标题由 [`Registry::report_terminal_input`] 按 `agent_id` 裁决** —— 纯 shell
//! 可以，agent 终端不行（TUI 面板过滤词就在那条通道里）。标题其余来源：CLI hook /
//! conversation 缓存 / 用户改名（[`super::hooks`]）。
//!
//! # 顺序不变量（登记早于信号）
//!
//! 登记必须发生在**信号生产者启动之前**：先 exit 后 register 会让 [`Registry::apply`] 丢弃
//! 一条未知会话的退出信号（它绝不为未知会话建条目，见
//! `on_exit_for_unknown_session_is_a_no_op`），随后登记出来的条目永远停在 `Running`
//! —— 没有任何后续信号能清理它，用户看到一条点不动的幽灵行。
//!
//! # 活动判据：先看 CLI 说什么，再猜
//!
//! **第一级事实 —— CLI 自报**（`agent::cli_status`）：Codex 会在输出流里发
//! `ESC ] 7501 ; state=working|idle:app=codex ST`。这是逐次状态转换的明确宣告，
//! 一旦出现，本模块**立刻停止**用字节静默推断该会话（[`OutputActivity::observe`] 记下
//! 「已自报」，[`OutputActivity::poll`] 之后只应用它）。
//!
//! 为什么必须停掉推断：Codex 完成后仍会周期性重绘（光标 / 状态行），静默永远达不到
//! [`RUNNING_WINDOW`]，于是「任务已结束」一直显示绿色运行中（2026-11-02 真机反馈）。用
//! 更弱的事实覆盖更强的事实，正是这条 bug 的形态。
//!
//! **第二级（退路）—— 字节静默推断**（**只对纯 shell 生效**）：没有自报通道的 shell
//! 只有一种可观测事实（**有没有字节出来**）。进程存活不区分「在算」与「在等你」：
//!
//! - 有输出 ⇒ `TurnStarted`（`Running`）；
//! - 静默超过 [`RUNNING_WINDOW`] ⇒ 撤诉（没有别的证据 ⇒ `Unverified`，不是「就绪」）。
//!
//! 自报通道是**机会性升级**：CLI 版本不再发那个 OSC 时不会锁死状态（推断仍在跑）。
//!
//! # 字节活动不是 agent TUI 的证据
//!
//! agent TUI 空闲时照样有字节：光标闪烁（`ESC[1G ESC[?25l`，实测约 900ms 一次、约 10B）
//! ⇒ 2s 的静默窗口**永远攒不满** ⇒ `Activity`(rank 1) 永久声称 `Running`，而没有更高 rank
//! 的来源时无人能推翻它（2026-12 真机：agent 答完一轮仍显示运行中）。
//!
//! **任何窗口值都治不了「闪烁 ≠ 工作」**：调大 ⇒ 每 3 秒掉一次未知再被闪回来；调小 ⇒
//! 真在跑的长静默命令掉未知。所以判据不是窗口而是**会话形态** ——
//! [`OutputActivity::new`] 的 `bytes_carry_evidence` 来自 `LiveTerminal::is_plain_shell()`，
//! `false` 时整段字节推断**不执行**。这与「前台探测只对纯 shell」是同一条原则：
//! **一个来源只允许在它真的携带信息的地方发言。**
//!
//! **代价（必须诚实标注）**：纯 shell 里 `sleep 30` 这类无输出命令在窗口到期后会被撤回成
//! 「未知」（不是「就绪」）—— 我们确实不知道它还在不在跑。这是本仓在「完全没有信号」与
//! 「宁可粗略也要有反馈」之间的取舍，不是精确状态机。agent 会话不吃这条代价：它们有
//! hook / CLI 自报，两者都没有就诚实显示未知，而不是拿闪烁光标编一个运行中。
//!
//! # 通知只此一份
//!
//! 「改状态 + 只有真变了才 `emit_changed`」的判据收在本模块的入口里
//! （[`LiveTerminal::register`] / [`OutputActivity::poll`] / [`exit_and_notify`]），
//! 关闭与注销则统一走 [`crate::live_sessions::lifecycle`]：分散到各调用点的话，第 N 个
//! 生产者忘写通知的表现是「侧栏不刷新、无报错、无日志」。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::agent::cli_status::{CliStatus, StatusChannel};
use crate::common::git::WorkspaceSession;
use crate::live_sessions::emit_changed;
use crate::live_sessions::entry::{SessionEntry, SessionKind, SessionState};
use crate::live_sessions::registry::Registry;
use crate::live_sessions::state::Signal;
use crate::live_sessions::wiring::status_mailbox::StatusMailbox;

/// **一条活动证据最多还能支撑多久的「在动」声明。**
///
/// # 它不是「多久算完成」
///
/// 旧常量 `IDLE_AFTER = 1500ms` 的语义是"安静这么久 ⇒ 这一轮结束了"，于是 agent 想两秒
/// 就被判完成、随后再输出又跳回运行中。现在的语义完全不同：输出只敢证明"刚刚在动"，
/// 窗口到期只是**撤回这个声明**（状态交还仲裁，没有别的证据 ⇒ `Unverified`）。
///
/// # 为什么是 2 秒（而不是更大的"保守值"）
///
/// 窗口到期**不会**把谁的活判成做完，所以"保守"在这里没有意义 —— 唯一的问题是：
/// 我们愿意凭多旧的证据继续声称它在动？
///
/// 拿一条 10 秒前的证据继续显示「运行中」，与"从静默推出完成"是同一类错误：都是把陈旧
/// 证据当事实。而 2 秒足够跨过命令内部正常的输出间隙（在跑的命令通常每秒都有输出），
/// 又短到让空闲的 shell 立刻落到「未知」。
///
/// 调大的唯一后果是"更久地谎称在跑"；调小的唯一后果是"更早承认不知道"。两个方向都不是
/// 危险动作，所以这个数字是**体感参数**，不是安全阈值。
pub(crate) const RUNNING_WINDOW: Duration = Duration::from_secs(2);

/// 注册 PTY 会话所需的**原生事实**（地址 + 运行根 + agent）。
///
/// 由命令层在解析 Workspace 时一次成型，随后沿 `router → manager → pipeline` 单向传递，
/// 中途不重组、不从命令行字符串反推 agent（`ChatLaunch::inprocess` 的教训）。
#[derive(Debug, Clone)]
pub(crate) struct TerminalRegistration {
    /// 执行地址。
    pub workspace: WorkspaceSession,
    /// 已解析的运行根（进程 cwd）。
    pub cwd: String,
    /// 该终端跑的是哪个 agent（纯 shell 为 `None`）—— **只用于图标**，不进标题。
    pub agent_id: Option<String>,
    /// 这条会话是谁开的（团队成员的 PTY 由执行层写 `TeamMember`）。
    ///
    /// 与 `workspace` / `agent_id` 同一个写入时刻：登记就在进程创建处，
    /// 所以归属不需要任何登后修复或反推。
    pub attribution: super::super::entry::SessionAttribution,
}

/// 「注册表 + 本次登记的原生事实」的绑定：登记的**唯一**入口。
///
/// 两个 `Option` 一起给：注册表未注入（测试 / 无 GUI）或调用方没带原生事实时整体为
/// `None` —— 终端照常工作，只是侧栏看不到会话。
#[derive(Clone, Copy)]
pub(crate) struct LiveTerminal<'a> {
    registry: &'a Arc<Registry>,
    registration: &'a TerminalRegistration,
}

impl<'a> LiveTerminal<'a> {
    /// 组合两个可选依赖；任一缺失即视为「未接线」。
    pub(crate) fn new(
        registry: Option<&'a Arc<Registry>>,
        registration: Option<&'a TerminalRegistration>,
    ) -> Option<Self> {
        Some(Self {
            registry: registry?,
            registration: registration?,
        })
    }

    /// 登记本会话并通知前端。
    ///
    /// 无条件通知（而不是只在「新增」时）：重复 id 的覆盖同样改变了快照内容，
    /// 而这条路径本就只在 `register` 已经打过 `log::warn!` 的缺陷场景下出现。
    pub(crate) fn register(&self, app: &AppHandle, session_id: &str) {
        register_terminal(self.registry, session_id, self.registration);
        emit_changed(app, self.registry.version());
    }

    /// 本会话的 CLI 是否在输出流里自报状态（`agent::cli_status` 的数据表）。
    ///
    /// 只凭 `agent_id` 查表 —— 调用点（reader / io 线程）不需要认识任何具体 CLI。
    pub(crate) fn status_channel(&self) -> Option<&'static StatusChannel> {
        crate::agent::cli_status::channel_for(self.registration.agent_id.as_deref())
    }

    /// 是否是纯 shell 终端（没绑 agent CLI）。
    ///
    /// 只有这类会话的输出是可回放的：agent TUI 的输出几乎全是全屏重绘帧。
    /// 判据就是登记事实里的 `agent_id`，不另造一份。
    #[must_use]
    pub(crate) fn is_plain_shell(&self) -> bool {
        self.registration
            .agent_id
            .as_deref()
            .is_none_or(|id| id.trim().is_empty())
    }

    /// 供 watcher / io 线程持有的注册表句柄（跨线程需要 `'static`）。
    pub(crate) fn shared_registry(&self) -> Arc<Registry> {
        Arc::clone(self.registry)
    }
}

/// 登记终端会话（进程创建成功后**立即**登记，早于退出信号生产者）。
///
/// **占位标题是空串**（`SessionEntry::new` 的固有形态，不给参数）：终端在 CLI 自己发
/// OSC 0/2 之前没有名字，而任何我们替它编的名字（agent 名 / 项目名 / `Terminal`）都是噪声 ——
/// 行已经在单元下面，项目名冗余；agent 由品牌图标表达。空标题由视图解释：侧栏只画图标，
/// tab 兜底到自己的 `title`（`resolveTabTitle`）。
///
/// 返回 `Registry::register` 的「是否新增」—— 只有测试用它区分「首登 / 覆盖」。
fn register_terminal(registry: &Registry, session_id: &str, input: &TerminalRegistration) -> bool {
    let agent_id = input.agent_id.as_deref().filter(|id| !id.trim().is_empty());
    registry.register(
        SessionEntry::new(
            session_id,
            SessionKind::Terminal,
            agent_id.map(str::to_string),
            input.workspace.clone(),
            input.cwd.as_str(),
        )
        // **不预设状态**：进程活着不等于在干活（旧注释"进程已存活 ⇒ Running"正是
        // 静默推断的另一半）。第一条输出由 `OutputActivity` 认领成 Running，
        // 一直没输出就诚实停在 Unknown。
        .with_attribution(input.attribution.clone()),
    )
}

/// 终端输出活动探针：跨线程共享的「最后一次输出」时间戳 + 可选的 CLI 自报信箱。
///
/// 由 reader / SSH io 线程 `observe()`，由 watcher / io 循环 `poll()` —— 两条共享边都是
/// 原子量（`AtomicU64` 存「相对 start 的毫秒数」，单调时钟不受系统时间调整影响；
/// 自报信箱见 [`StatusMailbox`] 的读侧无锁设计）。
#[derive(Clone)]
pub(crate) struct OutputActivity {
    start: Instant,
    last_ms: Arc<AtomicU64>,
    /// 该 agent 的自报通道；`None` = 没有自报（是否还有字节推断由
    /// `bytes_carry_evidence` 决定）。
    cli: Option<Arc<StatusMailbox>>,
    /// 字节活动是否构成「在动」的证据（`false` = 这条会话的字节不携带状态信息）。
    ///
    /// 构造期定死，与登记事实同源（`LiveTerminal::is_plain_shell()`）：纯 shell 的输出停了
    /// 就是空闲；agent TUI 的光标闪烁会让静默窗口永远攒不满 —— 见模块文档。
    bytes_carry_evidence: bool,
}

impl OutputActivity {
    /// 新建探针（时间原点 = 现在）。
    ///
    /// 两个参数互相独立：
    ///
    /// - `channel = None`（该 agent 没有状态播报通道）⇒ 没有自报腿，只剩字节推断；
    /// - `bytes_carry_evidence = false`（agent 终端）⇒ 字节推断整段停用，状态只由结构化
    ///   通道（hook / CLI 自报）决定；两者都没有就诚实停在 `Unverified`。
    ///
    /// codex 即使关掉字节推断，OSC 7501 那条腿照样工作 —— 它是事件，不是采样。
    pub(crate) fn new(channel: Option<&'static StatusChannel>, bytes_carry_evidence: bool) -> Self {
        Self {
            start: Instant::now(),
            last_ms: Arc::new(AtomicU64::new(0)),
            cli: channel.map(|channel| Arc::new(StatusMailbox::new(channel))),
            bytes_carry_evidence,
        }
    }

    /// 时间原点在过去的探针（仅测试：等价于「已经静默很久」，不 sleep 墙钟）。
    #[cfg(test)]
    fn started_at(start: Instant, bytes_carry_evidence: bool) -> Self {
        Self::started_at_with(start, None, bytes_carry_evidence)
    }

    /// 忘掉"最后一次输出"的时间戳（仅测试：等价于「输出已经停了很久」，不 sleep 墙钟）。
    ///
    /// 配合 `started_at(now - 2×window)` 使用：`elapsed` 约为 2 个窗口，而 `last_ms = 0`
    /// 让 `quiet` 也约为 2 个窗口 —— 于是无需等待即可模拟"刚刚安静下来"。
    #[cfg(test)]
    fn forget_last_output(&self) {
        self.last_ms.store(0, Ordering::Relaxed);
    }

    /// 同上，但带一个自报通道（测试用）。
    #[cfg(test)]
    fn started_at_with(
        start: Instant,
        channel: Option<&'static StatusChannel>,
        bytes_carry_evidence: bool,
    ) -> Self {
        let mut activity = Self::new(channel, bytes_carry_evidence);
        activity.start = start;
        activity
    }

    /// 记录一次输出（每个字节块调用一次）：打点 + 喂给自报扫描器。
    pub(crate) fn observe(&self, bytes: &[u8]) {
        self.last_ms.store(self.elapsed_ms(), Ordering::Relaxed);
        if let Some(cli) = &self.cli {
            cli.feed(bytes);
        }
    }

    /// 按当前活动状态推进注册表；返回「状态是否真的变了」。
    ///
    /// 幂等：状态没变时 `apply` 返回 `false`，不 bump 版本、不发事件 —— 于是调用方
    /// （100ms / 250ms 的 tick）不会变成 IPC 风暴。`app` 为 `None` 时只改内存（测试）。
    pub(crate) fn poll(
        &self,
        registry: &Registry,
        app: Option<&AppHandle>,
        session_id: &str,
    ) -> bool {
        let mut changed = self.apply_cli_status(registry, session_id);
        // 两道独立判据，缺一条都会造出「永久运行中」：
        // ① 字节真的携带信息（纯 shell）—— agent TUI 空闲时的光标闪烁会让窗口永远攒不满；
        // ② CLI 还没在自报 —— 否则 Codex 完成后的周期性重绘会把 `Ready` 推回 `Running`。
        let infer_from_bytes =
            self.bytes_carry_evidence && self.cli.as_ref().is_none_or(|cli| !cli.has_reported());
        if infer_from_bytes {
            let quiet = self
                .elapsed_ms()
                .saturating_sub(self.last_ms.load(Ordering::Relaxed));
            if quiet >= u64::try_from(RUNNING_WINDOW.as_millis()).unwrap_or(u64::MAX) {
                // 撤诉，而不是宣告完成。安静不能证明任何事，只能证明"我们没有证据了"。
                changed |= registry.revoke_activity(session_id);
            } else {
                changed |= registry.apply_activity(session_id);
            }
        }
        crate::live_sessions::notify_if_changed(app, registry.version(), changed)
    }

    /// 应用 CLI 自报的最后一档状态（没有待应用项 ⇒ `false`）。
    ///
    /// 走 `Registry::apply`（直接信号）而不是 `apply_activity`：自报是 **CLI 自己**说的
    /// 事实，不是我们对字节流的推断，因此不受「权威 hook 门」约束（门存在的目的是挡住推断）。
    fn apply_cli_status(&self, registry: &Registry, session_id: &str) -> bool {
        let Some(status) = self.cli.as_ref().and_then(|cli| cli.take_pending()) else {
            return false;
        };
        let signal = match status {
            CliStatus::Working => Signal::TurnStarted,
            CliStatus::Idle => Signal::TurnFinished,
        };
        registry.apply(session_id, signal)
    }

    fn elapsed_ms(&self) -> u64 {
        u64::try_from(self.start.elapsed().as_millis()).unwrap_or(u64::MAX)
    }
}

/// 前台进程组探测 → 状态信号（纯函数，`None` = 问不到 ⇒ **不发信号**）。
///
/// # 为什么这不是"又一个推断"
///
/// `shell_is_in_foreground` 读的是终端驱动里的前台进程组字段 —— OS 的进程表就是事实。
/// 它不依赖 shell 配合、不依赖版本、不依赖有没有输出，因此纯 shell 第一次有了
/// **能宣告"没有命令在跑"** 的来源（此前只能靠 2s 静默窗口猜）。
///
/// # `None` 必须映射成 `None`
///
/// 把"问不到"折叠成 [`Signal::TurnFinished`]（空闲）或 [`Signal::TurnStarted`]（在跑）
/// 都会造出一条没有证据的结论 —— 那正是本域历史上两个 bug 的同一形状：
/// 「静默 ⇒ 完成」与「进程活着 ⇒ 在干活」。问不到就闭嘴，让静默窗口兜底。
#[must_use]
pub(crate) const fn foreground_signal(probe: Option<bool>) -> Option<Signal> {
    match probe {
        // 前台是 shell 自己 ⇒ prompt 在等输入，没有命令在跑。
        Some(true) => Some(Signal::TurnFinished),
        // 前台是别的进程组 ⇒ 有命令在跑。
        Some(false) => Some(Signal::TurnStarted),
        // 问不到 ⇒ 不发信号（退回静默窗口，行为等于接入本判据之前）。
        None => None,
    }
}

/// 一拍前台探测的结论：**电平 → 边沿**。
///
/// `Unchanged` 是绝大多数拍的答案（100ms tick 里答案几乎总是不变），它意味着「什么都不写」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ForegroundReading {
    /// 这一拍没有新事实（不参与探测，或答案与上一拍相同）。
    Unchanged,
    /// 答案变了 —— 这是电平的上升 / 下降沿，等价于一条边沿事件。
    Changed(Option<bool>),
}

/// 前台进程组探测的**边沿检测器**（电平 → 边沿）。
///
/// # 为什么必须有它
///
/// `shell_is_in_foreground` 回答的是**电平**（「现在前台是谁」），而
/// [`crate::live_sessions::Registry::apply`] 接的是**边沿**（「刚刚发生了一次转变」）。
/// 把电平每 100ms 喂进边沿接口，`turn_after` 就每 100ms 翻一轮，`record` 的
/// `retain(turn >= new)` 随之把 hook 刚写下的高 rank 结论每 100ms 抹掉一次 ——
/// 那正是「agent 答完一轮仍显示运行中」的成因（见 `.trellis/spec/backend/live-sessions-state.md`）。
///
/// 答案相同（含连续 `None`）时返回 [`ForegroundReading::Unchanged`]：**零注册表写入**，
/// 也不打日志（日志只记答案变化，不刷屏）。
///
/// # 为什么 `enabled` 是**每拍传入**的入参
///
/// 作用域（只纯 shell）与边沿检测是同一件事的两半：不参与的会话不该被探测，也不该产生边沿。
/// `false` ⇒ [`Self::tick`] **不调用**探测函数 —— 判据是「不调用」，不是「调用了但忽略」。
///
/// 它不能是构造期字段：身份可以在**运行期**变（纯 shell 里手敲 `claude` ⇒ 身份升级），
/// 而构造那一刻的快照会永远说「这是纯 shell」⇒ 升级后的行每 100ms 继续付一次 syscall，
/// 并把 agent TUI 的「CLI 永远占着前台」当成 `Running`。
pub(crate) struct ForegroundEdge {
    /// 上一拍的答案（外层 `None` = 还没探测过）。
    ///
    /// 首次探测一定算边沿：会话刚建，没有任何既有结论可冲掉。
    last: Option<Option<bool>>,
}

impl ForegroundEdge {
    /// 还没探测过（首拍一定算边沿）。是否参与探测由 [`Self::tick`] 的 `enabled` 决定。
    pub(crate) const fn new() -> Self {
        Self { last: None }
    }

    /// 跑一拍：`probe` 只在 `enabled` 时被调用，且只在答案变化时产出一条 `Changed`。
    pub(crate) fn tick(
        &mut self,
        enabled: bool,
        probe: impl FnOnce() -> Option<bool>,
    ) -> ForegroundReading {
        if !enabled {
            return ForegroundReading::Unchanged;
        }
        let answer = probe();
        if self.last == Some(answer) {
            return ForegroundReading::Unchanged;
        }
        self.last = Some(answer);
        ForegroundReading::Changed(answer)
    }
}

/// 退出码 → 终止信号（`None` = 拿不到退出码，按正常结束处理）。
#[must_use]
pub(crate) const fn exit_signal(exit_code: Option<i32>) -> Signal {
    match exit_code {
        Some(0) | None => Signal::Exited,
        Some(_) => Signal::Failed,
    }
}

/// child 退出：先落终止态，再注销条目（纯注册表操作，不发事件）。
///
/// 注销是必须的（tab 已随进程消失），终止态仍要在注销前落一次：写入面只有
/// `apply(signal)`，跳过它会让「退出原因」在未来接入持久化 / 统计时丢失。
fn on_exit(registry: &Registry, session_id: &str, exit_code: Option<i32>) -> bool {
    // 已被**主动关闭**（[`crate::live_sessions::lifecycle::close_and_notify`] 先标了 `Stopped`）⇒
    // 这次退出是那次关闭的尾巴。
    // 条目要留着：侧栏那一行是「点回来」的入口，关 tab 不该让它消失。
    if registry
        .entry(session_id)
        .is_some_and(|entry| entry.state == SessionState::Stopped)
    {
        return false;
    }
    let signal = exit_signal(exit_code);
    let changed = registry.apply(session_id, signal);
    let removed = registry.unregister(session_id);
    changed || removed
}

/// 进程退出：落终止态 + 注销 + 通知（唯一退出入口）。
pub(crate) fn exit_and_notify(
    registry: &Registry,
    app: &AppHandle,
    session_id: &str,
    exit_code: Option<i32>,
) -> bool {
    let changed = on_exit(registry, session_id, exit_code);
    crate::live_sessions::notify_if_changed(Some(app), registry.version(), changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::chat::session_store::{SessionStore, SqliteSessionStore};
    use crate::live_sessions::evidence;
    use crate::live_sessions::lifecycle::close_and_notify;

    fn fresh_registry() -> Registry {
        Registry::new(Arc::new(
            SqliteSessionStore::open_in_memory().expect("in-memory session store"),
        ))
    }

    fn registration(agent_id: Option<&str>) -> TerminalRegistration {
        TerminalRegistration {
            workspace: WorkspaceSession::of("p1", Some("/proj-wt".into())),
            cwd: "/proj-wt/src".into(),
            agent_id: agent_id.map(str::to_string),
            attribution: crate::live_sessions::SessionAttribution::User,
        }
    }

    /// 注册必须带上 workspace / agent_id / cwd（侧栏分组与图标都靠它）。
    #[test]
    fn register_terminal_carries_the_address_and_agent() {
        let registry = fresh_registry();
        assert!(register_terminal(
            &registry,
            "t1",
            &registration(Some("claude-code"))
        ));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.kind, SessionKind::Terminal);
        assert_eq!(entry.agent_id.as_deref(), Some("claude-code"));
        assert_eq!(entry.workspace, registration(None).workspace);
        assert_eq!(entry.cwd, "/proj-wt/src");
        assert_eq!(
            entry.state,
            SessionState::Unverified,
            "登记不预设状态：进程活着不等于在干活"
        );
    }

    /// 占位标题是**空串**：终端在 CLI 自报 OSC 标题前没有名字。
    ///
    /// 任何替它编的名字都是噪声：agent 名（`pi`）不可读，项目名与单元行重复。
    /// 空标题由视图解释成「只画图标」（侧栏）/「兜底 tab.title」（tab）。
    #[test]
    fn placeholder_title_is_empty_until_the_cli_names_itself() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(Some("claude-code")));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.title, "", "不替会话编名字");
        assert_eq!(
            entry.title_source,
            crate::live_sessions::entry::TitleSource::Placeholder
        );
        assert_eq!(
            entry.agent_id.as_deref(),
            Some("claude-code"),
            "agent 只留给图标"
        );
    }

    /// 纯 shell 与带 agent 的终端一样：没有真实标题就是空串（不回落 `Terminal`）。
    #[test]
    fn plain_shell_terminal_also_has_no_placeholder_name() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        let entry = &registry.snapshot()[0];
        assert_eq!(entry.agent_id, None);
        assert_eq!(entry.title, "");
    }

    #[test]
    fn blank_agent_id_counts_as_no_agent() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(Some("   ")));
        assert_eq!(registry.snapshot()[0].agent_id, None);
    }

    /// **不可用即退回**：探测问不到时，状态完全由静默窗口决定（行为等于接入之前）。
    ///
    /// 这条钉的是 PRD R3 —— 平台不支持 / 查询失败时不得出现任何新行为，
    /// 尤其不能因为"没有前台答案"就冻结或清空状态。
    #[test]
    fn an_unavailable_probe_leaves_the_silence_window_in_charge() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));

        // 探测问不到 ⇒ 没有信号可发（连调用都不该发生，这里直接验语义）。
        assert_eq!(foreground_signal(None), None);

        // 于是窗口是唯一来源：有输出 ⇒ Running，安静 ⇒ 撤诉回 Unverified。
        assert!(registry.apply_activity("t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);
        assert!(registry.revoke_activity("t1"));
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Unverified,
            "没有前台判据时，安静只能得出「不知道」"
        );
    }

    /// 前台探测 → 信号的**三档**映射，`None` 一档是承重的。
    ///
    /// 把"问不到"映射成"空闲"或"在跑"就是本域两个历史 bug 的同一形状
    /// （静默 ⇒ 完成 / 进程活着 ⇒ 在干活）。这条用例守的是"不知道就说不知道"。
    #[test]
    fn foreground_probe_maps_to_signals_without_inventing_an_answer() {
        assert_eq!(
            foreground_signal(Some(true)),
            Some(Signal::TurnFinished),
            "前台是 shell ⇒ 空闲"
        );
        assert_eq!(
            foreground_signal(Some(false)),
            Some(Signal::TurnStarted),
            "前台是别的进程组 ⇒ 在跑"
        );
        assert_eq!(
            foreground_signal(None),
            None,
            "问不到 ⇒ 不发信号（退回静默窗口）"
        );
    }

    /// 探测到的 `Ready` 会**压过**静默窗口的 `Running`：这是"纯 shell 不再靠猜"的机器形式。
    ///
    /// 两条判据并存时靠 rank 分流（`Cli` 3 > `Activity` 1），不需要任何开关判断。
    #[test]
    fn a_foreground_idle_verdict_beats_the_silence_window() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));

        // 窗口先说"在动"（有输出）。
        assert!(registry.apply_activity("t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);

        // 前台探测说"没有命令在跑" —— rank 更高，应当立刻生效。
        let signal = foreground_signal(Some(true)).expect("Some(true) 一定给信号");
        assert!(registry.apply("t1", signal));
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Ready,
            "OS 说前台是 shell ⇒ 就是空闲，窗口的 Running 赢不了"
        );
    }

    /// **电平只在变化时产出一条边沿**（R1）。
    ///
    /// `version()` 是现成的可观测面（长轮询的比较基准）：拿它断言「零写入」比数日志可靠。
    /// 但光看 `version()` 不够 —— R2 的幂等不变量会掩掉「每拍都发信号」的差异（重复的
    /// 相同结论本来就不写版本）。所以这里同时钉**机制**：重复采样的返回值必须是
    /// `Unchanged`，而不是「发了但被吞掉」。
    #[test]
    fn a_level_answer_is_applied_only_when_it_changes() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        let before = registry.version();
        let mut edge = ForegroundEdge::new();

        // 5 拍同一个答案 —— 这就是电平的形态（每 100ms 一次采样）。
        for _ in 0..5 {
            if let ForegroundReading::Changed(probe) = edge.tick(true, || Some(false)) {
                if let Some(signal) = foreground_signal(probe) {
                    registry.apply("t1", signal);
                }
            }
        }

        assert_eq!(registry.snapshot()[0].state, SessionState::Running);
        assert_eq!(
            registry.version(),
            before + 1,
            "答案不变 ⇒ 零注册表写入（只有第一拍的边沿写了一次）"
        );
        // 机制断言（变异验证：去掉 `last` 判定后这条变红）。
        assert_eq!(
            edge.tick(true, || Some(false)),
            ForegroundReading::Unchanged,
            "电平的重复采样不是边沿 —— 信号根本不该发出去"
        );
    }

    /// **agent 终端不探测**（R3）：判据是「不调用」，不是「调用了但忽略」。
    ///
    /// `enabled` 每拍由 `is_plain_shell() && !session_has_agent()` 算出（与
    /// `terminal/services.rs` 同一个表达式）—— 这条用例把「登记事实 → 不付系统调用」
    /// 整条链钉在一起：agent 终端不得为一个不参与判定的判据每 100ms 付一次 syscall。
    #[test]
    fn an_agent_terminal_never_probes_the_foreground() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let registry = Arc::new(fresh_registry());
        let agent = registration(Some("claude-code"));
        let live = LiveTerminal::new(Some(&registry), Some(&agent)).expect("wired");
        assert!(!live.is_plain_shell(), "夹具：agent 终端");

        let mut edge = ForegroundEdge::new();
        let calls = AtomicUsize::new(0);
        for _ in 0..5 {
            let enabled = live.is_plain_shell() && !registry.session_has_agent("t1");
            let reading = edge.tick(enabled, || {
                calls.fetch_add(1, Ordering::Relaxed);
                Some(true)
            });
            assert_eq!(reading, ForegroundReading::Unchanged);
        }
        assert_eq!(
            calls.load(Ordering::Relaxed),
            0,
            "agent 终端的终端形态零参与：探测函数一次都不该被调用"
        );
    }

    /// 纯 shell 里手动起的 agent CLI（R4 第四条）：**hook 的结论赢过探测**，
    /// 而探测的下一个边沿把旧 hook 结论作废。
    ///
    /// 这条把三件事钉在一起：rank 分流（4 > 3）、电平重发零写入、边沿翻轮。
    #[test]
    fn a_plain_shell_hosting_an_agent_cli_lets_the_hook_win() {
        fn tick(registry: &Registry, edge: &mut ForegroundEdge, answer: Option<bool>) -> bool {
            let ForegroundReading::Changed(probe) = edge.tick(true, || answer) else {
                return false;
            };
            foreground_signal(probe).is_some_and(|signal| registry.apply("t1", signal))
        }

        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        let mut edge = ForegroundEdge::new();

        // ① 手动起的 agent CLI 占着前台 ⇒ 探测说「命令在跑」。
        assert!(tick(&registry, &mut edge, Some(false)));
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);

        // ② 它答完一轮：hook 的 `TurnFinished`（rank 4）压过探测的 `Running`（rank 3）。
        assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        // ③ 电平重发同一答案 ⇒ 零写入（否则 `Ready` 会被每 100ms 抹一次）。
        assert!(!tick(&registry, &mut edge, Some(false)));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        // ④ CLI 退出、前台回到 shell：那是空闲，不是新的命令。
        tick(&registry, &mut edge, Some(true));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        // ⑤ 再跑一条命令：边沿翻轮，上一轮的 hook 结论随轮次作废。
        assert!(tick(&registry, &mut edge, Some(false)));
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Running,
            "新命令 = 新一轮，旧 hook 结论作废"
        );
    }

    /// **身份升级后，字节活动这条腿必须停嘴**（R5）。
    ///
    /// 纯 shell 升级成 agent 之后，它的字节流不再携带状态信息（agent TUI 空闲时光标闪烁
    /// 持续输出）。守卫在注册表：生产者（reader / watcher）不知道身份什么时候变，
    /// 而「一个来源只在它真的携带信息的地方发言」本来就是仲裁层的规则
    /// （`live-sessions-state.md` §12）。
    #[test]
    fn a_row_promoted_to_an_agent_ignores_byte_activity() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        // 纯 shell 的探针：字节携带证据。
        let activity = OutputActivity::new(None, true);

        assert!(activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);

        assert!(registry.promote_agent_identity("t1", "claude-code"));
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Unverified,
            "升级瞬间的陈旧 Activity 必须作废"
        );

        // 没有 hook 的 agent：升级后的连续重绘不得把它推回 Running。
        // 变异验证：摘掉 `apply_signal` 的 `from_activity` 守卫 ⇒ 首拍就变 Running，本用例转红。
        let version = registry.version();
        for _ in 0..5 {
            assert!(
                !activity.poll(&registry, None, "t1"),
                "agent 行的字节活动零写入"
            );
        }
        assert_eq!(registry.version(), version, "版本号不得抖动");
        assert_eq!(registry.snapshot()[0].state, SessionState::Unverified);
        assert!(
            registry.snapshot()[0].observations.is_empty(),
            "字节活动连观察都不该留（否则它就是一条没人能推翻的 Running）"
        );

        // 有 hook 时同理：完成态不得被后续重绘推翻。
        assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
        let version = registry.version();
        for _ in 0..5 {
            assert!(!activity.poll(&registry, None, "t1"));
        }
        assert_eq!(registry.version(), version);
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
    }

    /// **升级后的行不探测前台**（R5）：判据是「不调用」，不是「调用了但忽略」。
    ///
    /// `enabled` 是**每拍**算的（`live_plain_shell && !session_has_agent`）：身份可以在
    /// 运行期变，而 `ForegroundEdge` 构造期的那份快照会永远说「这是纯 shell」。
    /// 变异验证：把 `tick` 的 `enabled` 判据摘掉 ⇒ 探测闭包被调用，本用例转红。
    #[test]
    fn a_promoted_row_never_probes_the_foreground() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let registry = Arc::new(fresh_registry());
        let plain = registration(None);
        register_terminal(&registry, "t1", &plain);
        let live = LiveTerminal::new(Some(&registry), Some(&plain)).expect("wired");
        assert!(live.is_plain_shell(), "夹具：纯 shell");

        let mut edge = ForegroundEdge::new();
        // 升级前：它参与探测（首拍一定算边沿）。
        assert_eq!(
            edge.tick(live.is_plain_shell(), || Some(true)),
            ForegroundReading::Changed(Some(true))
        );

        assert!(registry.promote_agent_identity("t1", "claude-code"));
        let calls = AtomicUsize::new(0);
        for _ in 0..5 {
            // 与 `terminal/services.rs` 每拍算的是同一个表达式。
            let enabled = live.is_plain_shell() && !registry.session_has_agent("t1");
            assert!(!enabled, "升级后不再参与探测");
            assert_eq!(
                edge.tick(enabled, || {
                    calls.fetch_add(1, Ordering::Relaxed);
                    Some(false)
                }),
                ForegroundReading::Unchanged
            );
        }
        assert_eq!(
            calls.load(Ordering::Relaxed),
            0,
            "升级后的行不得为一个不参与判定的判据付 syscall"
        );
    }

    /// 退出码两态：0 / 无 → `Stopped`，非 0 → `Failed`。
    #[test]
    fn exit_code_maps_to_the_terminal_state() {
        assert_eq!(exit_signal(Some(0)), Signal::Exited);
        assert_eq!(exit_signal(None), Signal::Exited);
        assert_eq!(exit_signal(Some(1)), Signal::Failed);
        assert_eq!(exit_signal(Some(127)), Signal::Failed);

        // 信号到最终状态的映射（无需起进程）。
        assert_eq!(
            evidence::state_of(exit_signal(Some(0))),
            Some(SessionState::Stopped)
        );
        assert_eq!(
            evidence::state_of(exit_signal(None)),
            Some(SessionState::Stopped)
        );
        assert_eq!(
            evidence::state_of(exit_signal(Some(1))),
            Some(SessionState::Failed)
        );
    }

    /// 退出后条目注销（视图里不再出现），且注销本身是一次可见变更。
    #[test]
    fn on_exit_unregisters_the_session() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        let before = registry.version();
        assert!(on_exit(&registry, "t1", Some(0)));
        assert!(registry.snapshot().is_empty());
        assert!(registry.version() > before);
        // 幂等：重复退出（watcher 与 close 双路径）不 panic、不再变化。
        assert!(!on_exit(&registry, "t1", Some(0)));
    }

    /// 主动关闭之后 PTY 的退出是**那次关闭的尾巴**：不得把条目注销掉。
    ///
    /// 回归钉子：`close_and_notify` 只标状态，随后的 `exit_and_notify` 若照常注销，
    /// 关 tab 仍会让侧栏少一行 —— 用户看到的就是「关了 tab 会话就没了」。
    #[test]
    fn exit_after_an_explicit_close_does_not_unregister() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        assert!(close_and_notify(&registry, None, "t1"));

        assert!(!on_exit(&registry, "t1", None), "尾巴不该产生变更");
        assert!(
            registry.entry("t1").is_some(),
            "关 tab 之后的退出不得摘条目"
        );
    }

    /// **持久化契约（故意相反）**：同一个物理事实「终端进程结束」有两条入口，行去留不同：
    ///
    /// - 用户点 X（[`close_and_notify`]）⇒ 行**保留**（`Stopped`，是「点回来」的入口）；
    /// - 进程自己结束（[`on_exit`]）⇒ 行**删除**（会话真的结束了）。
    ///
    /// 钉在库上而不是只钉内存：状态列没有读者（`into_entry` 恒投影 `Stopped`），真正决定
    /// 「重启后还看不看得见这一行」的是行是否存在。产品若要把两条入口统一，改这里会红 ——
    /// 那正是本用例存在的意义（保留策略见 `prd.md` §12.6.1）。
    #[test]
    fn natural_exit_deletes_the_row_while_an_explicit_close_keeps_it() {
        let store = Arc::new(SqliteSessionStore::open_in_memory().expect("in-memory store"));
        let registry = Registry::new(store.clone());
        let base = registration(Some("claude-code"));

        for id in ["natural", "closed"] {
            let mut entry = SessionEntry::new(
                id,
                SessionKind::Terminal,
                base.agent_id.clone(),
                base.workspace.clone(),
                base.cwd.as_str(),
            )
            .with_state(SessionState::Running)
            // 列出的会话才落盘（写门 = `has_user_input`）。
            .with_user_input(true);
            entry.title = format!("会话-{id}");
            entry.title_source = crate::live_sessions::entry::TitleSource::Prompt;
            registry.register(entry);
        }
        assert!(store.load_cursor("natural").is_some(), "夹具：两行都在库里");
        assert!(store.load_cursor("closed").is_some());

        // 路径 A：进程自己结束 ⇒ 行随会话一起消失。
        assert!(on_exit(&registry, "natural", Some(0)));
        assert!(store.load_cursor("natural").is_none(), "自然结束必须删行");

        // 路径 B：关 tab ⇒ 随后的退出是那次关闭的尾巴，行留着跨重启。
        assert!(close_and_notify(&registry, None, "closed"));
        assert!(!on_exit(&registry, "closed", None));
        let kept = store
            .load_cursor("closed")
            .expect("关 tab 的行必须留在库里");
        assert_eq!(kept.title, "会话-closed");
    }

    /// 未知会话的退出信号被丢弃（不会凭空建条目）。
    ///
    /// 这条也是「登记必须早于信号」的判据：若登记晚于退出，这里丢弃的那条信号
    /// 就再也不会重放，登记出来的条目会永远停在 `Running`。
    #[test]
    fn on_exit_for_unknown_session_is_a_no_op() {
        let registry = fresh_registry();
        assert!(!on_exit(&registry, "ghost", Some(1)));
        assert!(registry.snapshot().is_empty());
    }

    /// 未接线（注册表或原生事实缺失）⇒ 整体 `None`，终端照常工作。
    #[test]
    fn live_terminal_requires_both_halves() {
        let registry = Arc::new(fresh_registry());
        let registration = registration(None);
        assert!(LiveTerminal::new(None, Some(&registration)).is_none());
        assert!(LiveTerminal::new(Some(&registry), None).is_none());
        let live = LiveTerminal::new(Some(&registry), Some(&registration)).expect("wired");
        // 共享句柄指向同一个注册表（watcher 线程用它发退出信号）。
        assert_eq!(live.shared_registry().version(), registry.version());
    }

    /// 输出推断**只**声称一件事：在动。它永远说不出"结束了"。
    ///
    /// 这条不是靠自觉：`Registry::apply_activity` 没有 `Signal` 参数，`TurnFinished`
    /// 根本上不了这条路。改回去（加参数 + 静默判完成）之前先想想 2026-11 的三条真机反馈。
    #[test]
    fn output_activity_only_ever_claims_running() {
        assert_eq!(
            evidence::state_of(Signal::TurnStarted),
            Some(SessionState::Running)
        );
        // 窗口只决定"多久之后承认不知道"，不决定任何完成判定。它的量级应当接近人的
        // 「现在」感（秒级），而不是「多久能确认一件事」（十秒级）—— 后者会让界面在
        // 证据早已陈旧时仍声称在跑。
        assert!(RUNNING_WINDOW <= Duration::from_secs(5));
        assert!(RUNNING_WINDOW >= Duration::from_secs(1));
    }

    /// 真实序列：有输出 ⇒ 运行中；**安静下来** ⇒ 未知（不是"一直运行中"）。
    ///
    /// 这是 2026-11-30 用户实测反馈的回归用例：「任务跑完还是一直显示运行中」。
    /// 撤诉必须真的把状态改回去，否则纯 shell 永远停在绿点。
    #[test]
    fn activity_withdraws_to_unverified_when_the_output_stops() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        // 时间原点前移 2×窗口：`forget_last_output()` 之后 `quiet` 立刻超过窗口。
        let activity = OutputActivity::started_at(Instant::now() - RUNNING_WINDOW * 2, true);

        activity.observe(b"$ ls\n");
        assert!(activity.poll(&registry, None, "t1"), "有输出 ⇒ 运行中");
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);

        activity.forget_last_output();
        assert!(activity.poll(&registry, None, "t1"), "安静下来 ⇒ 撤诉");
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Unverified,
            "安静不能证明完成，也不能继续声称在跑"
        );
    }

    /// 探针幂等：同一活动状态反复 `poll` 只有第一次 bump（100ms tick 不得变成 IPC 风暴）。
    #[test]
    fn polling_a_stable_state_bumps_once() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        let activity = OutputActivity::new(None, true);
        // 刚注册 = 未知；第一次 poll 说明"刚有输出" ⇒ Running（一次真实变化）。
        assert!(activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);
        let before = registry.version();
        assert!(!activity.poll(&registry, None, "t1"), "状态稳定 ⇒ 不 bump");
        assert_eq!(registry.version(), before);
    }

    /// 未知 → 有输出 → Running（一个探针、一个时间原点）。
    ///
    /// 反向那条（安静下来）**不再回到 `Ready`**：它撤诉，然后因为没有证据而停在未知。
    #[test]
    fn activity_flows_from_unverified_to_running() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        // 原点前移 2×窗口 = 「从没出过字节」的等价形态（不 sleep 墙钟）。
        let activity = OutputActivity::started_at(Instant::now() - RUNNING_WINDOW * 2, true);

        assert!(
            !activity.poll(&registry, None, "t1"),
            "没有证据 ⇒ 什么都不改"
        );
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Unverified,
            "安静不是就绪：没人告诉过我们它空闲"
        );

        activity.observe(b"x");
        assert!(activity.poll(&registry, None, "t1"), "有新输出 ⇒ 在动");
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);
    }

    /// 生产探针不得越过 hook 的结论（rank 差）：完成后重新进入 CLI 产生的输出只更新
    /// `last_ms`，`poll` 仍应保持 Ready；用户提交后同一探针才恢复 Running。
    #[test]
    fn output_poll_respects_authoritative_completion_until_user_input() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(None));
        assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        let activity = OutputActivity::new(None, true);
        activity.observe(b"x");
        assert!(
            !activity.poll(&registry, None, "t1"),
            "CLI 完成后的 TUI 重绘不得把 Ready 推回 Running"
        );
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        // 用户输入开新一轮，上一轮的 hook 结论作废；**新的输出**重新算数。
        // 返回值是 `true`：可见状态从「就绪」变成「未知」。
        assert!(registry.report_terminal_input("t1", ""));
        activity.observe(b"y");
        assert!(activity.poll(&registry, None, "t1"), "用户输入后推断恢复");
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);
        assert!(!activity.poll(&registry, None, "t1"), "Running 已稳定");
    }

    /// **字节活动不是 agent TUI 的证据**（D3）：重绘 / 光标闪烁**零注册表写入**。
    ///
    /// 实测（2026-12，真实 pi TUI 空闲 25s）：250 字节 / 27 次读取 / 最大间隔 1003ms /
    /// 超过 2s 的静默间隔 0 次 —— 那 250 字节是光标闪烁（`ESC[1G ESC[?25l`）。窗口永远
    /// 攒不满 ⇒ `Activity`(rank 1) 永久声称 `Running`，没有更高 rank 的来源时无人能推翻。
    ///
    /// 判据不是窗口而是会话形态：agent 终端的字节不参与推断（`bytes_carry_evidence = false`，
    /// 来自 `is_plain_shell()`）。状态只由 hook / CLI 自报决定，两者都没有就是诚实的未知。
    ///
    /// 反证（变异验证）：把 `poll` 的 `bytes_carry_evidence` 判据拆掉，本用例第一条与
    /// `version()` 断言同时变红。
    #[test]
    fn an_agent_terminal_ignores_byte_activity() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(Some("claude-code")));
        let activity = OutputActivity::started_at(Instant::now() - RUNNING_WINDOW * 2, false);
        let before = registry.version();

        // 光标闪烁：每拍都有字节，间隔远小于窗口 ⇒ 旧的字节推断会永久声称 Running。
        for _ in 0..5 {
            activity.observe(b"\x1b[1G\x1b[?25l");
            assert!(
                !activity.poll(&registry, None, "t1"),
                "agent 终端的字节不得写注册表"
            );
        }
        assert_eq!(registry.version(), before, "版本不因 TUI 重绘增长");
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Unverified,
            "没有结构化证据 ⇒ 诚实未知，不是拿闪烁光标编出来的运行中"
        );

        // 一轮跑完：hook 说了算；之后的每一次重绘都不得把它推回去。
        assert!(registry.report_authoritative("t1", None, Signal::TurnFinished));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
        let completed = registry.version();
        for _ in 0..5 {
            activity.observe(b"\x1b[1G\x1b[?25l");
            assert!(!activity.poll(&registry, None, "t1"));
        }
        assert_eq!(registry.version(), completed, "完成后的重绘零写入");
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Ready,
            "闪烁不得推翻 hook 的完成"
        );
    }

    /// **纯 shell 的字节推断逐字不变**（S5 的反向判据）。
    ///
    /// 差分夹具：两个会话唯一的区别是 `bytes_carry_evidence` —— 同样的字节，纯 shell
    /// ⇒ `Running`，agent 终端 ⇒ 什么也不写。安静下来时纯 shell 撤诉，agent 依旧不动。
    #[test]
    fn a_plain_shell_still_infers_from_bytes() {
        let registry = fresh_registry();
        register_terminal(&registry, "shell", &registration(None));
        register_terminal(&registry, "agent", &registration(Some("claude-code")));
        let origin = Instant::now() - RUNNING_WINDOW * 2;
        let shell = OutputActivity::started_at(origin, true);
        let agent = OutputActivity::started_at(origin, false);

        let before = registry.version();
        shell.observe(b"$ ls\n");
        assert!(
            shell.poll(&registry, None, "shell"),
            "纯 shell 有输出 ⇒ 在动"
        );
        agent.observe(b"\x1b[1G\x1b[?25l");
        assert!(!agent.poll(&registry, None, "agent"));
        assert_eq!(
            registry.entry("shell").expect("shell").state,
            SessionState::Running
        );
        assert_eq!(
            registry.entry("agent").expect("agent").state,
            SessionState::Unverified
        );
        assert_eq!(
            registry.version(),
            before + 1,
            "两拍同样的字节，只有纯 shell 那一拍写了注册表"
        );

        // 安静下来：纯 shell 撤诉（回未知），agent 本来就什么都不做。
        shell.forget_last_output();
        assert!(shell.poll(&registry, None, "shell"), "安静 ⇒ 撤诉");
        assert!(!agent.poll(&registry, None, "agent"));
        assert_eq!(
            registry.entry("shell").expect("shell").state,
            SessionState::Unverified,
            "安静不能证明完成，只能撤回「在动」"
        );
    }

    /// 有自报通道时：CLI 说 idle ⇒ Ready，且之后的字节重绘**不再**改动状态。
    #[test]
    fn cli_reported_state_wins_over_byte_silence_inference() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(Some("codex")));
        let channel = crate::agent::cli_status::channel_for(Some("codex"));
        let activity =
            OutputActivity::started_at_with(Instant::now() - RUNNING_WINDOW * 2, channel, false); // 还没出现自报之前：未知。
        assert!(!activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Unverified);

        // 一轮开始 → working。
        activity.observe(b"\x1b]7501;state=working:app=codex\x1b\\");
        assert!(activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Running);

        // 一轮结束（hook 没装 / 归因失败也不要紧，CLI 自己说了算）。
        activity.observe(b"\x1b]7501;state=idle:app=codex\x1b\\");
        assert!(activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);

        // 进入 tab 触发的 TUI 重绘：有字节，但状态不许再变（绿点必须灭着）。
        activity.observe(b"\x1b[2K\x1b[1;1H repaint");
        assert!(
            !activity.poll(&registry, None, "t1"),
            "CLI 已经在自报状态，字节静默推断必须停用"
        );
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
    }

    /// 没有新字节也必须把「已收到的自报」应用一次（reader 写、watcher 取，两者解耦）。
    #[test]
    fn cli_status_is_applied_on_the_next_poll() {
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(Some("codex")));
        let channel = crate::agent::cli_status::channel_for(Some("codex"));
        let activity = OutputActivity::new(channel, false);

        activity.observe(b"\x1b]7501;state=idle:app=codex\x1b\\");
        assert!(activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Ready);
        // 幂等：同一档状态不重复 bump。
        assert!(!activity.poll(&registry, None, "t1"));
    }

    /// 数据表之外的 agent 拿不到通道：既不解析、也不推断（字节不携带证据）。
    ///
    /// 这条用例同时钉住「机会性升级」的边界：解析器只认声明过的 agent，不会把别的
    /// CLI 输出里偶然出现的同样字节当成状态。而 agent 终端没有字节推断这条退路，
    /// 所以结果是**诚实的未知**，不是拿字节编出来的运行中（S5 之前这里会变成 Running）。
    #[test]
    fn an_agent_without_a_channel_stays_unverified() {
        assert!(crate::agent::cli_status::channel_for(Some("claude-code")).is_none());
        let registry = fresh_registry();
        register_terminal(&registry, "t1", &registration(Some("claude-code")));
        let activity = OutputActivity::started_at(Instant::now() - RUNNING_WINDOW * 2, false);
        assert!(!activity.poll(&registry, None, "t1"));
        assert_eq!(registry.snapshot()[0].state, SessionState::Unverified);

        // 同样的字节，在没有通道的会话里连「有输出」都算不上（没有推断腿）。
        activity.observe(b"\x1b]7501;state=idle:app=codex\x1b\\");
        assert!(!activity.poll(&registry, None, "t1"));
        assert_eq!(
            registry.snapshot()[0].state,
            SessionState::Unverified,
            "没有通道 + 字节不携带证据 ⇒ 什么也不声称"
        );
    }
}
