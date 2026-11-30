# 会话状态：证据与仲裁（技术设计）

> 状态：**规划中**。本文只定义模型与迁移路径，不含实现。

## 1. 现状：优先级被编码在四个可变的地方

| 位置 | 编码了什么 | 问题 |
| --- | --- | --- |
| `state.rs::reduce` 转移表 | 状态机 | 假设输入已经是「可信事实」 |
| `wiring/pty.rs:237` | 静默 ≥ 1500ms ⇒ `TurnFinished` | 把「没有证据」当证据 |
| `registry.rs:253` `apply_activity` | 权威门：hook 之后挡住推断 | 需要门，是因为不知道观察属于哪一轮 |
| `registry.rs:288` `awaiting_user_activity` | 一次性布尔 | 置位后永不复位；hook 失效即冻结 |

四处各自都对，合起来没有一个地方能回答「现在到底该信谁」。

## 2. 根因

> **观察缺少「这是哪一轮的」这个坐标。**

因为没有轮次，`turn_completed` 一旦写入就必须永久压制后续推断（否则下一轮开始前就被改回去），
于是只能做成单向门；也因为没有轮次，推断无法判断自己手里的事实是否仍然新鲜，
只能靠时间阈值勉强调节 —— 而时间阈值与「事实」无关。

**推论**：补上轮次之后，单向门与静默推断都失去存在理由，可以被删除而不是被调参。

## 3. 模型

### 3.1 观察

```rust
pub struct Observation {
    pub state: SessionState,
    pub source: Source,   // Hook | Osc | Screen | Activity
    pub turn: u32,        // 这条观察说的是第几轮
    pub at: i64,
}
```

`Source` 是**封闭枚举**且带序（rank）。新增一种来源 = 加一个 variant + 一处 rank，
**不改仲裁**。

### 3.2 仲裁（纯函数）

```rust
pub fn arbitrate(observations: &[Observation], turn: u32) -> SessionState {
    observations.iter()
        .filter(|o| o.turn == turn)                 // 只看当前轮
        .max_by_key(|o| (o.source.rank(), o.at))    // rank 优先，同 rank 取更新
        .map_or(SessionState::Unverified, |o| o.state)
}
```

两条硬约束：

1. **没有时间阈值**。`at` 只用于同 rank 内的「谁更新」，不用于「是否过期」。
2. **空集 ⇒ `Unverified`**，不是 `Ready`。这是整个改动的核心。

### 3.3 轮次

| 事件 | 效果 |
| --- | --- |
| 任何来源的 `TurnStarted` | `turn += 1`，开启新一轮 |
| `TurnFinished` / `ApprovalRequested` / `Failed` | 只写当前轮的观察 |
| 会话注册（Created） | `turn = 0`，**无观察** ⇒ `unverified` |

`AwaitingApproval` 属于当前轮内的状态（`approval_requested` 写 rank 3 的观察），
不需要单独计数。审批解决后同轮内由 `TurnStarted`（继续跑）或下一轮覆盖。

**为什么这就删掉了单向门**：hook 写的是 `turn = N` 的观察。下一轮 `turn = N+1` 开始后，
那条观察自动不参与仲裁，推断重新获得发言权 —— 不需要「门」，也不需要复位。

### 3.4 词表

| 状态 | 新语义 | 谁能产生 |
| --- | --- | --- |
| `ready` | 来源**宣告**空闲 | Hook `turn_completed` / Osc `state=idle` |
| `running` | 近期有输出（正向活动证据） | Activity（仅纯 PTY）/ Hook `turn_started` / Osc `working` |
| `awaitingApproval` | 来源宣告等审批 | Hook / Osc |
| `unverified` | 没有新鲜证据 | 仲裁兜底 |
| `failed` / `stopped` | 不变 | 不变 |

**关键差别**：`running` 从「进程活着」变成「刚刚有证据说明它在动」；
`ready` 从「安静了」变成「有人宣告了」。两者都不再由静默产生。

## 4. 来源与实际生产者

| Source | 生产者 | 覆盖面 |
| --- | --- | --- |
| `Hook` | `wiring/hooks.rs`（`turn_completed` / `turn_started` / 审批 / failed） | 8 个已支持 CLI（需用户装 hook） |
| `Osc` | `agent/cli_status.rs`（OSC 7501 等） | 今天只有 `codex` |
| `Screen` | **本任务不实现**（见 §7） | — |
| `Activity` | `wiring/pty.rs` 输出 tick | 纯 PTY；**仅在无更高 rank 的当前轮观察时**才可能胜出 |

## 5. 持久化投影（必须显式定义）

现有 `SessionStatus`（`agent_sessions.db`）只有 `Ready / Running / AwaitingApproval / Closed`。

| 运行时 | 落库 |
| --- | --- |
| `Ready` / `Running` / `AwaitingApproval` | 同名 |
| `Unverified` | **`Running`** |
| `Failed` / `Stopped` | `Closed` |

**理由**：`unverified` 落成 `Running` 是「保守方向」——它表示「可能还在动，别当成空闲」。
反向投影（`into_entry`）今天固定 `Stopped`，所以重启后一律「进程没了」，`Unverified`
不会跨重启存活，**不需要动 schema**。

这条要写进 design 的原因：`unverified` 与 `Running` 混在一格里是有损的，必须说清损失了什么、
以及为什么这个损失可接受（重启后进程确实不在了，`Stopped` 是正确结论）。

## 6. 删掉 `awaiting_user_activity` 的等价性证明

不能只说「新模型更好」，要给对照用例：

| 旧行为（现有用例） | 新行为（等价断言） |
| --- | --- |
| 权威 `turn_completed` 之后，`TurnStarted` 推断不改状态 | hook 的观察 `turn=N` rank 3；推断写 `turn=N` rank 1 ⇒ 仲裁仍取 hook |
| 下一轮 `turn_started` 后推断恢复 | `turn=N+1` 开启，旧观察被过滤 ⇒ 推断胜出 |
| 终止态吸收迟到信号 | 仲裁之外仍保留终态吸收（`failed`/`stopped` 不参与重新仲裁） |

第三条是唯一要保留在仲裁之外的规则：**终态一旦写入，轮次不再前进**。

## 7. 屏幕规则（herdr 原理）在模型里的位置

结论：**不进本轮范围，且即使将来做，它也只是 rank 1 的 `Screen` 来源，不参与 `ready`**。

理由：

- 你的边界要求是「有 hook 的会话一律用 hook」。8 个受支持 CLI 都有 hook，所以屏幕规则
  只覆盖「用户不肯装 hook」这一种情况；
- 那种情况下我们能从屏幕得出的可靠结论只有「有没有在动」，得不出「这一轮真的结束了」
  （herdr 的 `idle` 依赖 prompt box 形状，那需要 VT 屏幕模型，本仓没有，也不想在 PTY
  读泵里加一个逐字节状态机）；
- 因此屏幕规则若做，只允许产生 `running`，不产生 `ready` —— 与 §3.4 的分工一致。

## 8. 迁移路径（每步可独立验证、可回滚）

| 步 | 内容 | 验证 | 可回滚 |
| --- | --- | --- | --- |
| S1 | 引入 `Observation` + `arbitrate`（**不接线**），用现有转移表对照写出等价用例 | 新模块单测全绿，生产行为零变化 | 删模块 |
| S2 | `TurnStarted` 计数进 `SessionEntry`，`report_authoritative` / `apply` 开始写观察；**仍保留**旧 `reduce` 作为仲裁的唯一消费者 | 行为对照：同输入下新旧状态一致（除刻意差异） | 关掉开关 |
| S3 | 删除 `awaiting_user_activity` 与 `apply_activity` 的特殊分支，改由仲裁自然产生 | §6 三组对照用例 | 恢复旧文件 |
| S4 | 删除静默推断：`IDLE_AFTER` 只保留给纯 PTY，且只产生 `running` | 「思考 5 秒不会被判完成」用例 | 恢复 `pty.rs` 分支 |
| S5 | 加 `Unverified` 到词表 + 前端两处 `Record` + 持久化投影 | 编译错误点出全部渲染点；UI 用例 | 删 variant |

**S1 与 S2 之间必须有一次真实使用**：等价性只能在真机上确认（hook / OSC / 纯 shell 三种会话各看一遍）。

## 9. 会编译失败的地方（加 `Unverified` 时）

| 位置 | 为什么 |
| --- | --- |
| `shared/components/SessionStatusIcon.tsx` `STATUS_VISUAL: Record<SessionState, …>` | 缺一档 |
| `features/work-items/utils/runStatus.ts` `RUN_STATE_*` 三张表 | `RunDisplayState` 并集含 `SessionState` |
| `live_sessions/cursor.rs` `From<SessionState> for SessionStatus` | 缺一档 |

三处都是**我们要的红**：它们正是「这个状态要画成什么」的唯一定义点。

## 10. 未决问题（设计评审要拍板）

1. **`unverified` 的中文/英文标签**：`Unknown`？`Unverified`？现有 UI 全是英文，但侧栏是中文标签（"运行中"）。词要一致。
2. **纯 PTY 的 `running` 阈值**：现在 `IDLE_AFTER=1500ms` 同时决定 Running 与 Ready。新模型里它只决定「还算不算在动」（例如 10s 内无输出 ⇒ 退回 `unverified`）。**这个值是多少**，需要真机数据。
3. **`turn` 的来源**：`TurnStarted` 从 rank 1（Activity）也开新一轮吗？若开，纯 PTY 会频繁翻轮。倾向：**只有 rank ≥ 2 的来源才能开新轮**，Activity 只能更新当前轮的 `running`/`unverified`。需要确认。
4. **团队花名册**：`MemberSessionLookup` 只读状态，加一格会不会影响成员六态映射？需要在实施前跑一遍 `agent::team` 的用例清单确认。
