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

## 10. 已定稿的决定（2026-11-30）

| # | 问题 | 决定 | 依据 |
| --- | --- | --- | --- |
| 1 | `unverified` 的标签用词 | 内部 `Unverified`；侧栏 `aria-label` **「未知」**；执行记录英文表 `Unverified`；只为这一档加 `title`「没有收到 CLI 的状态上报 —— 装 hooks 后可改善」 | 与既有五档中文标签（运行中 / 等待审批 / 失败 / 就绪 / 已停止）同层；「未验证」是实现术语，「无法确认」是句子，都不成词 |
| 2 | 纯 PTY「还算在动」阈值 | `RUNNING_WINDOW = 2s`（**只**决定「要不要退回未知」，不再决定任何「完成」） | 现有 1500ms 是"判完成"的阈值，语义不同。~~10s~~ → 2s：真机追问「为什么要静置 10s」暴露了量级选错 —— 见 §11.5 |
| 3 | `Activity` 能否开新一轮 | **不能**。只有 rank ≥ 2（`Screen` / `Osc` / `Hook`）能开新轮 | 纯 PTY 输出持续不断，若 Activity 能翻轮，每翻一次就把 hook/OSC 的真事实冲掉 |
| 4 | 团队花名册是否受影响 | **不受影响**（已验证） | `MemberSessionLookup::live_terminal_of` 返回的是会话 id（`Option<String>`）而不是 `SessionState`；`agent/team` 里零 `SessionState` 引用 |

### 10.1 与 §3.2 的一处偏差（S1 实施时定）

`arbitrate` 在 S1 阶段返回 **`Option<SessionState>`**（`None` = 没有证据），而不是直接返回
`Unverified`：

- 这样 S1 可以**完全不接线**、不新增 variant，生产行为零变化；
- S5 加 `SessionState::Unverified` 时，接线处只需 `arbitrate(..).unwrap_or(Unverified)` 一行。

`arbitrate` 的规则顺序据此固定为：**终态吸收（跨轮）→ 当前轮过滤 → rank/at**。
规则 1 在规则 2 之前是承重的：反序会让上一轮的 `Stopped` 被本轮的任意输出翻供。

## 11. 实施进度

| 步 | 状态 |
| --- | --- |
| S1 `evidence.rs`（`Source` / `Observation` / `arbitrate` + 9 条用例） | ✅ 已落地，未接线 |
| S2 `turn` 进 `SessionEntry` + `evidence::source_of` / `turn_after` 唯一映射 + 接线（仍以 `reduce` 为准） | ✅ 2026-11-30 |
| S3 删除 `awaiting_user_activity` / `apply_activity` 特例 / **`state::reduce`**，仲裁成为唯一判定 | ✅ 2026-11-30 |
| S4 删除静默推断（`RUNNING_WINDOW` 只决定何时**撤诉**，`apply_activity` 收成无参） | ✅ 2026-11-30 |
| S5 `SessionState::Unverified` + 前端两处 `Record` + 持久化投影 | ✅ 2026-11-30 |

### 11.1 S2 实施记录（2026-11-30）

| 改动 | 落点 |
| --- | --- |
| `SessionEntry.turn`（当前轮次，与"已完成回合数" `turn_count` 是两件事） | `entry.rs`；`cursor::into_entry` 恢复时固定 `0`（进程没了，轮次坐标是编造的） |
| `Source` 补 `Process`（进程退出 = 最硬的事实），`Osc` 改名 `Cli`（同时覆盖 chat 事件流） | `evidence.rs`，rank 变为 `Process > Hook > Cli > Screen > Activity` |
| `source_of` / `starts_turn` / `observation_of` / `turn_after` | `evidence.rs`，**唯一**映射点 |
| `apply_transition` 接收"谁说的"，并推进 `turn` | `registry.rs`；三个入口分别声明 `Activity` / `Cli` / `Hook` |

**仍然以旧 `reduce` 为准**（design §8 的 S2 约定）：`turn` 已正确推进，观察尚未参与判定，
所以生产行为零变化 —— 全量 `pnpm test:rust` **3531 通过 / 0 失败**就是这条的机器证据。

两处设计修正（S1 时未预见）：

1. **`Osc` 不足以覆盖 chat**：chat 会话的状态来自事件流（`StreamEvent`），不是 OSC。
   两者可信度相同（都是 CLI 按协议说的），故合并为 `Cli`，避免"同一种事实两个名字"。
2. **必须有 `Process`**：`Exited` / `Closed` 与 `Failed` 若都落 `Hook`，就无法表达
   "进程退出比 hook 更硬"。`source_of` 按信号定来源，使调用点**不可能**把失败说成推断。

### 11.2 S3 实施记录（2026-11-30）

**判定换手**：`apply_transition` 从「`reduce(state, signal)`」改成「记一条观察 → `arbitrate`」，
状态不再有第二条写入路径。`SessionEntry` 新增 `observations`（每来源每轮至多一条，
翻轮即裁掉旧轮），`awaiting_user_activity` 整个字段删除。

| 改动 | 落点 |
| --- | --- |
| `Observation` 列表进条目；`evidence::record` 负责"同来源同轮只留最新 + 旧轮作废" | `entry.rs` / `evidence.rs` |
| `evidence::state_of(signal)` —— 信号**声称**什么（与"信不信"分开） | `evidence.rs` |
| `evidence_state_of` —— 唯一看当前状态的规则（无待审批时的 `ApprovalResolved` 是噪声） | `registry.rs` |
| **删除 `state::reduce` 与它的 45 行转移表** | `state.rs` 只剩 `Signal` |

#### 两处与 design 原文的偏差（都是写代码时才暴露的）

**① 用户输入 = 轮次边界，不是一条 `Running` 观察。**

先按"给用户输入一个 `Source::User`（rank 4）"实现，结果发现结构性后果：一条 rank 高于
`Activity` 的 `Running` 观察**没有任何东西能推翻它**（纯 PTY 没有 hook，输出推断 rank 更低）。
没装 hook 的会话会永久显示"运行中" —— 正是本任务要消灭的那类谎言。

改成：`report_user_input` / `report_terminal_input` 只做 `turn += 1` + 清空观察，
**不替用户宣称"正在运行"**。状态交给随后到达的证据（PTY 回显 / hook `turn_started`）。
可见行为：按下 Enter 后状态不再立刻跳 `运行中`，而是等第一块输出到达（毫秒级）。
这是**有意的**：模型不能一边说"没有证据就不许猜"，一边在用户输入时猜。

**② `state::reduce` 必须删，不能留作"参考实现"。**

它删掉之后只剩测试在用。留着就是**第二套状态模型**（一套按"当前是什么"推下一步，
一套按"谁说得对"仲裁），而 prd 的「词表与文档已经互相矛盾」正是这种并存造成的。
两条旧不变量已按位置迁移：终态吸收 → `apply_transition` 短路 + `arbitrate` 跨轮吸收；
`Ready + ApprovalResolved` 噪声 → `evidence_state_of`（用例跟着搬到 `registry::tests`）。

#### 等价性证据（design §6 三行，各有具名用例）

| §6 行 | 用例 |
| --- | --- |
| 权威完成后推断不改状态 | `the_one_way_gate_is_replaced_by_rank_not_by_a_boolean`（并断言推断**照样留痕**，只是输掉） |
| 下一轮后推断恢复 | `authoritative_completion_ignores_output_until_user_input` + `turn_started_reopens_a_settled_session_against_output_activity` |
| 终止态吸收迟到信号 | 同上第一条的后半 + `failure_event_settles_status_against_output_activity` |

全量 Rust **3533 通过 / 0 失败**；`live_sessions` 166 条；`clippy -D warnings` 干净。

### 11.3 S4 + S5 实施记录（2026-11-30，同批交付）

**为什么必须同批**：S4 删掉静默推断后，纯 PTY 的会话不再有任何来源能说"空闲"。
如果此时还没有 `Unverified`，仲裁只能拿"上一次的结论"兜底 —— 状态会永久冻结在
`Running`（正是本任务要消灭的症状）。所以「撤诉」与「未知」是同一个改动的两半。

| 改动 | 落点 |
| --- | --- |
| `RUNNING_WINDOW = 10s` 取代 `IDLE_AFTER = 1500ms`；到期**撤诉**（`revoke_activity`）而非宣告完成 | `wiring/pty.rs` |
| `apply_activity` 收成**无参**：输出推断在类型上就说不出"完成" | `registry.rs` |
| `Registry::revoke_activity` —— 撤掉本轮 Activity 观察后重新仲裁 | `registry.rs` |
| `SessionState::Unverified`；`SessionEntry::new` / `register_terminal` 不再预设状态 | `entry.rs` / `wiring/pty.rs` |
| `arbitrate(..).unwrap_or(Unverified)`（不再拿 `entry.state` 兜底） | `registry.rs` |
| 前端：`SessionState` 联合 + `STATUS_VISUAL`（虚线圆 + `title` 出路提示）+ `RUN_STATE_CLASS/LABEL/TITLE` | `shared/types/liveSessions.ts`、`SessionStatusIcon.tsx`、`WorkItemRunRow.tsx` |
| 持久化投影：`Unverified → Running`（反向固定 `Stopped`，schema 不动） | `cursor.rs` |

#### 三处「旧语义藏在注释里」的地方（都改掉了）

1. `register_terminal` 写着「进程已存活 ⇒ Running；静默 1.5s 后落到 Ready」—— 静默推断的
   另一半。进程活着不等于在干活，现在登记不预设状态。
2. `apply_activity(session, signal)` 的签名允许 `TurnFinished` 进来 —— 那就是"安静 ⇒ 完成"
   的实现形状。删掉参数之后，那句话**调不出来**（不是靠注释约束）。
3. `arbitrate(..).unwrap_or(entry.state)` 把"上一次的结论"当兜底 —— 轮次已经翻过，
   拿旧结论充数就是推断。改成 `unwrap_or(Unverified)`。

#### 用户可见的行为变化（有意，逐条登记）

| 场景 | 之前 | 现在 |
| --- | --- | --- |
| 纯 shell 空闲 | 1.5s 后显示「就绪」 | 10s 后显示「未知」 |
| 纯 shell 刚打开 | 立刻「运行中」 | 「未知」直到第一块输出 |
| 按 Enter 后 | 立刻「运行中」 | 等到第一块输出（毫秒级）才「运行中」 |
| 有 hook 的 agent | hook 说了算 | 不变（hook 是 rank 5，推断是 rank 1） |
| 思考 3 秒 | 被判「完成」再跳回「运行中」 | 一直「运行中」（输出还在） |
| 进程退出 | 「已停止」 | 不变 |

侧栏仍只省略 `ready` / `stopped` 的状态点：`unverified` **可见**（它是"不知道"，不是"不用关注"）。

#### 验证

- Rust 全量 **3534 通过 / 0 失败**（`live_sessions` 166 条）
- `clippy --all-targets -D warnings` 干净；`pnpm check:quick` 26 条护栏全通过
- 前端定向：`SessionStatusIcon` 11 条、`runStatus` 25 条、`SessionList` 38 条

### 11.4 真机回归与修复（2026-11-30）

S4+S5 交付后**全量 3533 条测试全绿**，但真机第一件事就是坏的：纯 shell 打完一条命令，
状态永久停在「运行中」，10 秒窗口到了也不撤诉。

**根因是两个各自"看起来对"的实现叠在一起**：

| 环节 | 单独看 | 合起来 |
| --- | --- | --- |
| `mark_entry_user_activity` 翻轮 + `observations.clear()` | 观察作废是对的 | **没有重新仲裁** ⇒ `state` 停在上一轮的 `Running` |
| `revoke_activity` 在"没有 Activity 观察可删"时提前返回 | 幂等、省一次仲裁 | 陈旧状态**永远修不回来** |

用户每敲一条命令就触发一次（`report_live_session_activity` 挂在 `sendInput` 上），而撤诉
只能删"本轮 Activity 观察"——本轮早就空了。两条路都堵死，于是永久 Running。

**为什么既有用例没抓到**：它们各自断言"翻轮后观察为空"与"撤诉后状态正确"，
**没有一个断言两者之间的关系**。缺的不是覆盖率，是一条全局不变量。

**修法**：

1. `mark_entry_user_activity` 清空观察后立即重新仲裁（并据此算 `changed` ——
   运行中 → 未知是一次真实的可见变化）；
2. `revoke_activity` 删完观察**无条件**重新仲裁，不提前返回；
3. 新增不变量用例 `state_always_equals_the_arbitrated_result`（10 步混合操作，
   每步比对 `state` 与 `arbitrate(observations, turn)`）。

**变异验证**（还原修复 → 用例必红）：

| 还原哪一处 | 结果 |
| --- | --- |
| 去掉 `mark_entry_user_activity` 的重新仲裁 | `state_always_equals_the_arbitrated_result` 第 2 步红（`Running` vs `Unverified`） |
| 给 `revoke_activity` 加回提前返回 | 单点用例仍绿（它只覆盖"有观察可删"的形态）—— 所以第 1 条才是承重的 |

第二条的变异**没有被单点用例抓到**，说明「撤诉要幂等」这条只能靠不变量用例守；
`revoke_activity` 的幂等性因此保留为防御，而不是可证明的必要条件（诚实标注）。

**验证**：Rust 全量 **3538 通过 / 0 失败**（`live_sessions` 171 条）；
`clippy -D warnings` 干净；`pnpm check:quick` 全通过。

### 11.5 窗口量级修正：10s → 2s（2026-11-30 用户追问）

用户问「为什么要静置 10s」。这个追问是对的，10s 是我从旧语义继承来的量级，**它本身就
违反本任务的原则**。

**为什么需要窗口**：纯 shell 没有任何来源能说「命令跑完了」（无 hook / 无 OSC / 不解析
prompt —— 那要 VT 屏幕模型，本任务明确不做）。唯一可观测的是「有没有字节在流」，所以要
一个静默窗口来区分「命令还在跑但暂时没输出」与「命令结束了」。

**为什么 10s 是错的**：10s 源自旧语义「安静多久就算**完成**」，那时窗口越大越"安全"。
新语义下窗口到期只是**撤回一个声明**，不是宣告完成。于是 10s 的真实含义变成：

> `ls` 结束后，我们拿一条 **10 秒前的证据**继续声称「运行中」。

这与「从静默推出完成」是同一类错误 —— 拿陈旧证据当事实。窗口该回答的问题已经变成
「我们愿意凭多旧的证据继续声称它在动」，答案不该是十秒。

**取 2s**：足够跨过命令内部正常的输出间隙（在跑的命令通常每秒都有输出），短到让空闲的
shell 立刻落到「未知」。它是**体感参数**而非安全阈值：调大只会更久地谎称在跑，调小只会
更早承认不知道 —— 两个方向都不危险。用例把量级钉在 `1s..=5s`。

#### 顺带修掉一处无谓写盘

`revoke_activity` 原先每次状态变化都写穿（`(true, true)`）。但 `Unverified` 落库投影成
`Running`（`cursor::from_entry`），所以「运行中 → 未知」在库里**一个字节都没变** —— 而这条
路径每安静一个窗口就触发一次（现在 2s），写一次就是一次纯浪费的 SELECT + UPSERT（红线 3
取向）。改为不写穿（撤诉能产生的状态只有 `Unverified`，终态在函数开头就短路了）。
用例：`withdrawing_activity_never_writes_through`（用 `RecordingStore` 的 `saves` 计数判）。

**验证**：Rust 全量 **3539 通过 / 0 失败**（`live_sessions` 172 条）；`clippy` 干净。

### 11.6 后续：纯 shell 的来源（另起任务，已完成并归档）

本任务结束时纯 shell 仍只有「2s 静默窗口 ⇒ 撤诉 ⇒ `Unverified`」一条路，
所以 `ready` 对它不可达。后续任务 `11-30-shell-status-foreground` 用
**OS 前台进程组**（`tcgetpgrp`）补上了这条来源，纯 shell 由此能到 `Ready` / `Running`。

关键点（细节见该任务 `design.md` 与 `spec/backend/live-sessions-state.md` §10）：

- 来源是 `Source::Cli`（rank 3）—— 高于窗口（rank 1），所以「前台判据可用时窗口永远输，
  不可用时窗口是唯一来源」，**靠 rank 分流，不需要开关**；
- 不注入 shell shim，因此原方案的 P0 风险（改坏用户终端）不存在；
- OSC 133 降为可选增量（只服务 exit code 排障，不参与 `SessionState`）。

**收尾（2026-12-01）**：该后续任务已归档到 `.trellis/tasks/archive/2026-12/11-30-shell-status-foreground`。
真机实录：纯 shell 打开即 `ready`（此前只能 `unverified`）；连续 17.5 秒的长命令全程 `running`
不掉到未知（旧实现在 2 秒后必然掉）；命令结束与状态翻转同一拍，无窗口延迟。
