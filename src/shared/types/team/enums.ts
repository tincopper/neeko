/**
 * Agent Team 域的**词汇表**：状态机与标量联合（无依赖的叶子）。
 *
 * 从 `team.ts` 分出，因为这里的值域被全组共享（成员 / 任务 / 快照 / 恢复报告都引用），
 * 改动理由是「后端状态机增删一个态」。消费者仍从 `@/shared/types/team` 导入。
 */

/**
 * 团队状态机：`Open → Closing → Sealed`（单向，不可回退）。
 *
 * 三个词各自只说一件事，**不要**读成进程状态：
 *
 * | 值 | 含义 | 进程 |
 * | --- | --- | --- |
 * | `open` | 可派活、可恢复 | 可能有、可能一个都没有（进程跨不过重启）|
 * | `closing` | 用户要求关，收尾进行中 | 正在逐个关 |
 * | `sealed` | 用户封存（只读，不可恢复）| 一个都不在 |
 *
 * 旧名 `active` / `closed` 把「有没有进程」混进了团队意图里：`closed` 同时被读成
 * 「进程都关了」（可重启）与「用户关掉了」（不可重启）—— 这两件事在恢复动作上相反。
 */
export type TeamState = 'open' | 'closing' | 'sealed';

/** 成员角色。决定授权矩阵（队长可 spawn / close / create / force_done）。 */
export type MemberRole = 'lead' | 'worker';

/**
 * 成员状态（六态徽标契约，`prototype-agent-team.html` 视图 ②）—— **一个都不能合并**。
 *
 * 注意 `idle` 只说「它这一轮说完了」，**不等于**「它做完了」（design §6 硬规则 1）：
 * 要区分「空闲但没声明」必须再看 [`MemberStatusView.verification`]。
 *
 * `offline` 是**纯运行态**（进程不在：从未起过 / 已退出 / 重启后归位）。它**不**说明
 * 用户关掉了这个成员 —— 那是 [`MemberStatusView.sealed`]，两者维度不同、可同时为真。
 */
export type MemberState =
  | 'spawned'
  | 'running'
  | 'awaiting'
  | 'idle'
  | 'done'
  | 'failed'
  | 'offline'
  | 'stalled';

/**
 * 取证水位线（AC2 的判据）：
 * - `verified`：有 L2 显式声明（`task_update(state=done)`）背书；
 * - `unverified`：只有 L1 回合信号，任务仍是进行中 ⇒ 徽标必须是「空闲 ⚠ 未声明」。
 */
export type DoneVerification = 'verified' | 'unverified';

/**
 * 任务状态。**`done` 的唯一权威是这张板**，不是成员状态（design §6 硬规则 3）。
 *
 * 与 [`MemberState`] 的差异是有意的：`in_progress` 只存在于任务侧（成员侧叫 `running`），
 * `blocked` / `proposed` 亦然。
 */
export type TeamTaskState =
  | 'pending'
  | 'claimed'
  | 'in_progress'
  | 'awaiting_approval'
  | 'done'
  | 'failed'
  | 'blocked'
  | 'proposed';

/**
 * 工作区。Rust 侧是带数据的枚举（externally tagged）：
 * - 单元变体 → 字符串 `'shared'` / `'read_only'`；
 * - `Worktree { path }` → `{ worktree: { path } }`。
 */
export type Workspace = 'shared' | 'read_only' | { worktree: { path: string } };

/**
 * 成员的审批策略（`types.rs::ApprovalPolicy`）。
 *
 * - `queue`：审批请求进待批队列（**默认**，不冒泡进队长对话 —— design §6.1）；
 * - `bypass`：旁路审批（显式放弃确认，红线 15 的开关）。
 */
export type ApprovalPolicy = 'interactive' | 'queue' | 'bypass';

/**
 * 怎么**发**消息给一个成员（`types.rs::WorkerChannel`）。
 *
 * CLI 成员恒为 `pty`（design §4.4）：MCP over HTTP 是客户端发起的，我们**没有**反向推送
 * 通道，所以「能调 MCP 工具」≠「能往它嘴里推消息」。`none` = 只能一次性派活。
 */
export type WorkerChannel = 'mcp' | 'pty' | 'none';

/**
 * 准入档位（`types.rs::AdmissionTier`）—— 能力缺口的唯一出处（红线 14）。
 *
 * | 档 | 有 hook | 有 MCP | 卡住可见 | UI 必须写 |
 * | --- | --- | --- | --- | --- |
 * | `a` | ✅ | ✅ | ✅ | 无额外约束 |
 * | `b` | ✅ | ❌ | ✅ | 结果靠 sentinel 补 |
 * | `c` | ❌ | ❌ | ❌ | 「sentinel only」+「可能等待输入」|
 */
export type AdmissionTier = 'a' | 'b' | 'c';
