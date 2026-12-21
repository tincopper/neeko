# opencode 2.x 多 tab 会话列表兼容 — Design

> 任务：`12-21-opencode-multi-tab-live-sessions`
> 需求基线：`prd.md`（R1–R9 / AC1–AC8 / Q1–Q5）
> 状态：实施中（阶段 0 spike 已完成，实测见 `research/opencode-multitab-spike.md`）

---

## 1. 设计总览

### 1.1 问题与根因（与 PRD Background 对应）

1. **归属断链**：opencode 2.x TUI 默认连接后台共享 service（`opencode serve --service`），
   插件运行在 service 进程内，读不到 Neeko PTY 注入的 `NEEKO_SESSION_ID`；`wiring::hooks::attributed_session`
   只认这个 hint，事件被丢弃 ⇒ 无 native id、无标题、侧栏不列出。
2. **单会话模型**：`SessionEntry` 只有一套 `native_session_id / title / title_source / state /
   observations / turn`；`record_native_session_id` 对任何权威事件都会 rebind，后台 tab 的
   `turn_completed` 会把行标题与 native id 抢走 ⇒ 串台。
3. **事件面缺口**：插件开关 `session.created` / `session.deleted`（只本地清理）/
   `session.execution.started`（只 track）/ `session.execution.succeeded` / `permission.asked`，
   未订阅 `session.viewed` / `session.renamed`，也不上报 `turn_started`。

### 1.2 决策摘要

| 编号 | 决策 | 理由 |
| --- | --- | --- |
| D1 | 第一阶段行身份仍是 Neeko PTY 的 `session_id`；tab 是行内集合 | `SessionView` / 前端 / 持久化主键零改动；多行方案依赖 experimental API（Q5），留作后续 |
| D2 | 行内新增 `tabs: BTreeMap<native_session_id, TabState>` + `active_tab: Option<String>`，**不持久化** | tab 集合是 opencode TUI 的运行态事实，退出即失；持久化仍只有单行 cursor |
| D3 | **惰性进入 tab 模式**：只有收到 tab 族新事件（`session_viewed` / `session_renamed` / `session_deleted`）才把行切换为多 tab 模型；之后该行的权威事件按 `agent_session_id` 路由到对应 tab | 不依赖 CLI 数据表、不改任何既有 CLI 与旧版 opencode 的单会话路径（R8 自然成立） |
| D4 | 行级状态是 tab 聚合的**纯投影**：`aggregate_states`（`evidence.rs`，无 IO） | 保住「状态只有唯一判定点」；tab 内仍由 `arbitrate` 仲裁 |
| D5 | 行级标题是**展示投影**：`User > active tab 真标题 > 行级上一个真标题 > Placeholder` | R3；用户改名属于行，tab 标题只更新未改名的行 |
| D6 | 当前 tab（active）由「用户交互信号」更新：`session_viewed` 与 `turn_started` 都设 active；`turn_completed` / 审批 / 失败 / `renamed` **不改 active**（AC3 后台完成不抢标题） | 2.1.4 实测：切 tab 本身无事件，`viewed` 是已读回执、`turn_started` 是用户在该 tab 发消息；两者组合覆盖可观测交互，切已读 tab 无信号记为已知限制（PRD R4） |
| D7 | 归属只做 A（`--standalone` + 版本探测）；手敲场景记为已知限制，S（shell 包装）/ B（cwd 唯一兜底）本任务不做 | 共享 service 下 server 看到所有客户端事件，cwd 兜底会误绑 Ghostty；S 侵入 shell 且跨平台成本高；用户已确认只做 A + 已知限制 |
| D8 | 标题后到订阅 `session.renamed` 事件驱动补报；不引入延迟重试 | PRD R6；避免不可控的定时器 |
| D9 | 插件与后端同一任务合入；旧后端容忍未知事件但可能标题串台 ⇒ **回滚必须双端一起回** | 见 §10 兼容与回滚 |
| D10 | 第一阶段前端零改动，`isListedSession` 不改 | AC6/R8；`/model` 面板垃圾行的防线保持 |

---

## 2. 数据模型

### 2.1 `SessionEntry` 变更（`live_sessions/entry.rs`）

```rust
pub struct TabState {
    /// 该 tab 的 opencode session id（= hook 事件的 `agent_session_id`，trim 后非空）。
    pub native_session_id: String,
    /// `arbitrate(observations, turn).unwrap_or(Unverified)`（tab 内唯一判定）。
    pub state: SessionState,
    /// 该 tab 的真标题（空串 = Placeholder，沿用行级不变量）。
    pub title: String,
    pub title_source: TitleSource,
    pub turn: u32,
    pub observations: Vec<evidence::Observation>,
    /// 最近一次活动时刻：用于 active tab 被删除后挑「最近活动」的继任者。
    /// 更新点：权力事件（含 Renamed/Viewed）、状态变化。
    pub last_activity_at: DateTime<Utc>,
}

pub struct SessionEntry {
    // …既有字段全部保留…
    /// 多 tab 集合；空 = 未进入 tab 模式（既有单会话路径）。
    pub tabs: BTreeMap<String, TabState>,
    /// 当前查看的 tab（必须是 `tabs` 的 key）；`tabs` 为空时恒 `None`。
    pub active_tab: Option<String>,
}
```

构造点需同步补字段：`SessionEntry::new`、`cursor::into_entry`（恢复时恒 `BTreeMap::new()` / `None`）、
任何结构体字面量测试辅助。`SessionEntry` 新增方法：

```rust
pub fn has_tabs(&self) -> bool { !self.tabs.is_empty() }
```

**不变量**：

1. `has_tabs() ⟺ active_tab.is_some()`（进入 tab 模式必有一个 active；删除最后一个 tab 同步退出）。
2. `has_tabs() ⇒ active_tab` ∈ `tabs.keys()`。
3. `has_tabs()` 时：`entry.state == aggregate_states(tabs).unwrap_or(Unverified)`；
   每个 `tab.state == arbitrate(&tab.observations, tab.turn).unwrap_or(Unverified)`。
4. `!has_tabs()` 时：`entry.state == arbitrate(&entry.observations, entry.turn).unwrap_or(Unverified)`
   （既有不变量原样保留）。
5. `has_tabs()` 时 `entry.title_source == Placeholder ⟺ entry.title.is_empty()` 仍然成立；
   持久化约束（`ResumeCursor::from_entry` / `cursor::into_entry`）不改。
6. 行级 `observations/turn` 在进入 tab 模式时**迁移**进首个 `TabState` 并清空、`turn = 0`，
   此后行级不再写观察（只有 PTY 生命周期信号走特殊终止分支，见 §5.4）。

### 2.2 `SessionEntry` 既有字段在多 tab 模式下的语义

| 字段 | tab 模式下的语义 |
| --- | --- |
| `state` | `aggregate_states(tabs)` 的投影（行级写入只能由 `refresh_line_projection`） |
| `title` / `title_source` | 展示投影：`User` 保留行级；否则 active tab 真标题 > 行级上一个真标题 > 空+Placeholder（§4） |
| `native_session_id` | `active_tab` 的镜像（恢复/定位用；active 变化即更新并写穿） |
| `has_user_input` | 行级事实；tab 路由的权威事件会置位（与现状一致）；viewed/renamed/deleted 不置位 |
| `turn_count` | 行级累计；tab 权威 `TurnFinished` 使状态变化时 +1（与既有 `apply_transition` 对齐） |
| `observations` / `turn` | 进入 tab 模式后冻结为空 / 0（见不变量 6） |
| `updated_at` | 行级状态 / 标题 / active 变化时刷新（即使隐藏的 tab 状态变了导致行级聚合未变，是否刷新？**不刷新**：只有行级投影或 `has_user_input` 变化才刷新） |

---

## 3. 状态聚合（`live_sessions/evidence.rs`）

新增纯函数（无 IO、无锁、无时钟）：

```rust
/// 行级状态 = 所有 tab 状态的聚合投影。
///
/// 优先级：AwaitingApproval > Running > Failed > Ready > Unverified > Stopped。
/// 空输入 → None（调用方按 Unverified 处理）。
/// 「全部终态才 Stopped」的精确含义：全部 tab 都是 Stopped 才 Stopped；
/// 若存在 Failed（也是终态）则 Failed 胜出；混有非终态则非终态胜出。
pub fn aggregate_states(states: impl IntoIterator<Item = SessionState>) -> Option<SessionState>;
```

实现方式：给 `SessionState` 定义（私有或 `pub const`）聚合秩：

```
AwaitingApproval 5 > Running 4 > Failed 3 > Ready 2 > Unverified 1 > Stopped 0
```

`aggregate_states` 取秩最大者；空集 `None`。这与 PRD R2 的列表一致，并澄清「全部终态」：
全 `Failed` → `Failed`（保留失败语义），全 `Stopped` → `Stopped`，混合 `Failed/Stopped` → `Failed`。

**不变量保持**：tab 内状态仍由 `apply_tab_transition` 走既有 `record` + `arbitrate`（唯一判定点）；
`apply_transition` 的单行版本继续服务 `!has_tabs()` 的行（chat / 纯 shell / 未进入 tab 模式的 agent）。
`state` 的唯一写者仍是 `registry.rs` 的私有函数：`apply_transition`（单行路径）与
`refresh_line_projection`（tab 路径），二者互斥（由 `has_tabs()` 决定），没有第三条路径。

**评估与测试**：`aggregate_states` 全优先级矩阵（6×6 组合的代表集）、空集、全终态。
既有护栏测试 `state_always_equals_the_arbitrated_result` 扩展成两条断言：
`!has_tabs()` 时旧不变量，`has_tabs()` 时聚合 + 每个 tab 的扁平等式。

---

## 4. 标题投影与写入

### 4.1 写入点

标题文本写点仍只有 `upgrade_title`（`registry.rs`）。新增 tab 形态的重载（内部辅助）：

```rust
fn upgrade_tab_title(tab: &mut TabState, agent_id: Option<&str>, source: TitleSource, text: &str) -> bool;
```

它复用 `title::admit(source, text, agent_id)` + `title::should_upgrade(tab.title_source, source)` + 同值不写，
与行级 `upgrade_title` 同一套规则（准入 + 覆盖序），不复制策略。

- **行级 `User` 标题**：仍经 `Registry::set_title(session_id, TitleSource::User, ...)` 写行级字段；
  `refresh_line_projection` 见到 `title_source == User` 时永不动它。
- **tab 标题**：
  - 权威事件（turn_started / turn_completed / approval / failed）携带的 `title` + `title_source` 写目标 tab；
  - `session_renamed` / `session_viewed` 携带的 `title`（缺省源 `Native`，模板声明的 `title_source` 同样尊重）写目标 tab；
  - `Prompt` 只命名一次：判断依据是**目标 tab** 是否已有真标题（不再读行级）；`resolve_title` 的
    `names_only_once` 闸门改为先查目标 tab（不处于 tab 模式且未进入时仍查行级，旧行为逐字不变）。
  - conversation 缓存回落：只在目标尚无真标题时使用（同现有时序原则）；缓存键仍是
    `(agent_id, event.agent_session_id)`，天然按 tab 分区。

### 4.2 行级展示重算（纯函数，`registry.rs` 私有）

每次 tab 变化（进入模式 / tab 状态、标题变化 / active 切换 / tab 删除 / 行级 User 改名）后调用
`refresh_line_projection(entry)`：

```
1. 若 entry.title_source == User → 保持行级 title/title_source 不变，跳到 4。
2. 若 active tab 存在且 tab.has_real_title()：
       entry.title = tab.title; entry.title_source = tab.title_source。
3. 否则（active 无真标题 / 无 active）：
       - 若 tabs 非空：保持 entry 现有 title/title_source（= 上一个真标题，不闪不消失）。
       - 若 tabs 为空（最后一个 tab 被删）：若 title_source != User → title = ""，title_source = Placeholder。
4. 重算 entry.state = aggregate_states(tabs)（tabs 空 → Unverified，除非行级终态）。
5. 重算 entry.native_session_id = active_tab.clone()（tabs 空 → None，除非行级终态保留？见 §5.4）。
6. 比较前后状态/标题/来源/native id，有变才刷新 updated_at 并标记 changed。
```

**边界澄清**：
- 「保留该行上一个真标题」由行级字段本身承载，不新增第二个副本（红线 17）。
- 用户 `User` 改名后，active tab 的后续命名不会覆盖行级；`title_source` 仍是 `User`。
- 用户切到未命名的新 tab：标题保持旧标题；切回/等 renamed 后更新为新 active tab 标题。
- 删除 active tab 后，继任者选 `last_activity_at` 最大（同刻按 native id 字典序）的剩余 tab；
  继任者无标题时仍保留行级旧标题（不闪）；tab 集合为空才清空（除非 User）。
- 所有 tab 删除（tabs 空）后：检查是否 `has_user_input` 仍在；行级 `state` 回 `Unverified`
  （PTY 仍活着），侧栏仍可能因旧标题存在而保留行；下次收到 tab 族事件会再次进入 tab 模式。

---

## 5. 事件面与路由

### 5.1 语义键常量（单源：`agent/hooks/ingest/event.rs`）

```rust
pub const EVENT_TURN_STARTED: &str = "turn_started";       // 既有
pub const EVENT_SESSION_VIEWED: &str = "session_viewed";   // 新增：opencode `session.viewed`
pub const EVENT_SESSION_RENAMED: &str = "session_renamed"; // 新增：opencode `session.renamed`
pub const EVENT_SESSION_DELETED: &str = "session_deleted"; // 新增：opencode `session.deleted`
```

- **不进** `agent::chat::notify::event_keys`（通知词汇表）：`ingest::notify::classify` 对未知键返回 `None`，
  `session_viewed/renamed/deleted` 以及既有的 `turn_started` 均只驱动状态/标题，不弹通知
  （与其既有注释一致）。
- `HookEvent` 结构**不变**：tab 的身份就是 `agent_session_id`；标题走 `title` + `title_source`；
  目录走 `cwd`；hints 走 `hints`。保持字段白名单 + 旧模板前向兼容。

### 5.2 插件模板 `neeko-opencode-status-v2.js`

所有新增分支保持既有 fail-open 三件套：`try/catch` 吞掉、`post` 800ms 超时 + `Promise.allSettled`、
未知事件忽略、未运行 Neeko 静默。

| opencode 事件 | 上报语义键 | 关键字段 | 备注 |
| --- | --- | --- | --- |
| `session.viewed`（2.1.4 实测） | `EVENT_SESSION_VIEWED` | id、directory、title（回查） | data **只有 `{sessionID, idle}`，无 title**；directory 在包络 `event.location?.directory`。① `dir` 取 `event.location?.directory ?? sessionDirs.get(id)`；② title 取 `sessionTitles.get(id) ?? await sessionField(ctx, id, "title")`；③ `trackSession(id, dir, title)` + `post(session_viewed, id, dir, null, title)` |
| `session.renamed`（2.1.4 实测） | `EVENT_SESSION_RENAMED` | id、title、directory | data `{sessionID, title}`（title 必有）；directory 取 `event.location?.directory ?? sessionDirs.get(id) ?? sessionField(ctx, id, "directory")`；先 `trackSession` 再 post |
| `session.deleted`（2.1.4 实测） | `EVENT_SESSION_DELETED` | id | data `{sessionID}`。现有本地清理分支补 `void post(EVENT_SESSION_DELETED, id, dir, null, null)`（`dir` 取包络 `event.location?.directory` 或 sessionDirs，缺省 fallback `process.cwd()`；服务端不依赖它） |
| `session.execution.started`（2.1.4 实测） | `EVENT_TURN_STARTED` | id、directory、title | data **只有 `{sessionID}`**；现有分支补 `void post(EVENT_TURN_STARTED, id, dir ?? process.cwd(), null, title)`（dir/title 从 `sessionDirs` / `sessionField` 回查）；同时 `trackSession` |
| `session.created`（2.1.4 实测） | 仅本地 track（不上报） | id、directory、title | 2.1.4 data 为 `{sessionID, projectID, location:{directory}, slug, ...}`：兼容读 `sessionID`（旧 `id`）与 `location.directory`（旧 `directory`） |
| `session.execution.succeeded` | `turn_completed`（既有） | 同现状 | 不改语义；`post` 时带当前 track 的 title |
| `permission.asked` | `approval_requested`（既有） | 同现状 | 不改语义 |

- 模板常量以字面量与 Rust 常量逐字一致（JS 侧不能 import Rust 常量）；由 `templates/tests.rs`
  的契约锚点测试锁定「Rust 常量值 ↔ 模板 `post("<key>"`」双向一致。
- V1 模板（`neeko-opencode-status.js`）**冻结不动**。
- 若 spike 发现 `session.viewed` / `session.renamed` 实际名称或载荷不同：只改模板与实测证据，
  语义键与后端无需变（模板是易腐层）。

### 5.3 分派（`live_sessions/wiring/hooks.rs::project`）

`attributed_session`（现有 hint 检查）命中后：

```
event_key = event.event
native_id = event.agent_session_id.trim()   // HookEvent.agent_session_id 已是非空（is_usable）

if let Some(kind) = tab_event_of(event_key):           // Viewed / Renamed / Deleted
    title = resolve_tab_title(...)                      // Viewed/Renamed 才解析；Deleted 为 None
    return registry.report_tab_event(session_id, native_id, kind, title)

signal = authoritative_signal(event_key)                // 既有：TurnFinished/TurnStarted/Approval*/Failed
if signal.is_some() && registry.has_tabs(session_id):
    title = resolve_tab_title(...)                      // Prompt 闸门按目标 tab 判断
    return registry.report_authoritative_tab(session_id, native_id, title, signal)

// 既有单会话路径，逐字不变：
record_native_session_id(...)
title = resolve_title(...)
match signal { Some(s) => report_authoritative(...), None => report(...) }
```

- `has_tabs` 是只读快照查询（锁外先问一次不算严重；更好的做法是把「是否 tab 模式」判断与写入放进
  registry 的一次加锁里：`Registry::report_tab_event` / `report_authoritative_tab` 对未进入 tab 模式的
  权威事件不做处理？不行，第一个权威事件在 viewed 之前仍走旧路径）。设计选择：`wiring` 先读取
  `registry.entry(session_id)` 判断 `has_tabs()`，再调用对应入口；竞态窗口极小（同一会话事件串行投递在
  同一阻塞池任务内按序；多个 HTTP 线程并发同一会话时，若在窗口内从单会话切到 tab 模式，旧路径的
  `record_native_session_id` 可能先改 id，tab 路径 seed 时仍以最新行状态为准 —— 自洽）。落地时优先
  提供「单次加锁内完成判断 + 写入」的 `report_hook_event` 形态也可以，只要**不新增第二个状态写者**。
- `tab_event_of` 纯映射放 `wiring/hooks.rs` 或 `ingest/event.rs`；`authoritative_signal` 不动。
- `resolve_title` 的改动：抽出 `target_has_real_title` 判据 —— tab 模式查 `tabs.get(native_id)`，
  否则查行级（旧行为）。conversation 回落不变。
- 归属失败（`attributed_session` 为 None）仍是 `return false`（除 T3 B 兜底分支）。

### 5.4 Registry 新入口与内部规则（`live_sessions/registry.rs`）

新增公开入口（全部走 `mutate` + 锁外 bump/persist；一次事件只 bump 一次）：

```rust
pub enum TabEventKind { Viewed, Renamed, Deleted }

/// tab 族事件路由（进入/维持 tab 模式）。
pub fn report_tab_event(
    &self,
    session_id: &str,
    native_id: &str,
    kind: TabEventKind,
    title: Option<(TitleSource, &str)>,
) -> bool;

/// 多 tab 模式下的权威状态事件（TurnStarted / TurnFinished / ApprovalRequested / Failed）。
pub fn report_authoritative_tab(
    &self,
    session_id: &str,
    native_id: &str,
    title: Option<(TitleSource, &str)>,
    signal: Signal,
) -> bool;

/// 只读判据（分派用）。
pub fn has_tabs(&self, session_id: &str) -> bool;
```

内部步骤（在锁内单次完成）：

1. **终态守卫**：行已处于行级终态（`!has_tabs() && entry.state.is_terminal()`，或 PTY 已退出的终态标记）
   ⇒ 忽略（不复活）。`Failed` 来自 tab 聚合不代表行结束，不能用行级 `entry.state.is_terminal()` 误判；
   因此行级终态判据必须是「`!entry.has_tabs() && entry.state.is_terminal()`」，或引入私有 `line_ended: bool`
   （落地时二选一并写测试；推荐 `line_ended` 字段，避免聚合出来的 Failed 永久把后续 tab 事件拒之门外）。
2. **惰性进入 tab 模式**（`tabs.is_empty()` 且收到 tab 族事件）：
   - 若 `entry.native_session_id` 存在：把它 seed 成首个 `TabState`（state/observations/turn/
     title/title_source 从行级迁移；`title_source == User` 不迁移到 tab，行级保留）；
     `entry.observations.clear(); entry.turn = 0;` 然后 `active_tab = Some(native_session_id)`。
   - 若 `entry.native_session_id` 为 None：跳过 seed（tabs 仍空，下面按事件创建）。
3. **`Viewed`**：
   - 确保 `native_id` 的 tab 存在（不存在则创建：空标题/Unverified/无观察，last_activity=now）；
   - `active_tab = Some(native_id)`；
   - 若带 title → `upgrade_tab_title`；更新 `last_activity_at`；
   - 即使 tab 已存在也必须触发 `refresh_line_projection`（标题与 native id 可能变）。
4. **`Renamed`**：
   - 确保 tab 存在（不存在则创建；若 tabs 原先空且 active 为空，则设为 active —— 只有一个 tab）；
   - 只用 `upgrade_tab_title` 更新标题（**不改 active_tab**）；
   - 若该 tab 正是 active 且源不是 User 被拒（弱级），行标题不变。
5. **`Deleted`**：
   - 移除 tab；若被删的是 active：继任者 = 剩余中 `last_activity_at` 最大（同刻按 native id 升序取首）；
     无剩余则 `active_tab = None`；
   - `refresh_line_projection`（tabs 空 → 非 User 标题回 Placeholder、state 回 Unverified、native id None）。
6. **`report_authoritative_tab`**：
   - 确保 tab 存在（不存在则创建；若 `tabs.is_empty()` 前的守卫已保证不空，首次权威事件在未进入模式时
     不会走到这里）；
   - 写 title（同 §4.1）；
   - `apply_tab_transition(tab, ...)`：与既有 `apply_transition` 同一套「`record` + `arbitrate` + 幂等 +
     `TurnFinished` 的 `turn_count`」逻辑，只是操作对象换成 `TabState`（抽成共享泛型/辅助，不复制规则）；
   - `has_user_input = true`（与既有 `report_authoritative` 一致）；
   - **active 规则**（R4，2.1.4 实测修订）：`turn_started` 与 `session_viewed` 并列作为「用户交互信号」：
     - `TurnStarted` → `active_tab = Some(native_id)`（新 tab 与已存在 tab 都生效：用户刚在该 tab 发消息）；
     - `TurnFinished` / `ApprovalRequested` / `Failed` → 永不改 active（后台完成不抢标题，AC3）；
     - 切到已读 tab 无 `turn_started`/`session_viewed` ⇒ active 不变（PRD R4 已知限制）；
     - 更新 `last_activity_at`（任何权威事件）。
   - 更新 `updated_at`（行级投影变化时）。
7. **`refresh_line_projection`**：见 §4.2，是行级 `state/title/title_source/native_session_id/updated_at`
   在 tab 模式下的唯一写点。
8. **TTL / 清理**：`session.deleted` 已覆盖；关闭 tab 不删 session（R7）；PTY 退出清空全部（见下）。

### 5.5 PTY 生命周期与行级信号（`apply_signal` 的 tabs 分支）

`wiring/pty.rs` 退出时调用 `registry.apply(session_id, Signal::Exited | Failed)`；
`lifecycle::close_and_notify` 调用 `registry.apply(session_id, Signal::Stopped)`。

- 当 `entry.has_tabs()` 时，`apply_signal` 的**终态信号**（`Exited` / `Failed` / `Stopped` / `Closed`）：
  - 清空 `tabs` 与 `active_tab`；
  - 行级记录终态观察（`apply_transition` 在 tabs 清空后把 `entry.state` 置为对应终态；
    `Exited/Closed/Stopped → Stopped`，`Failed → Failed`）；
  - 清空 `updated_at` 刷新，bump + persist。
  - 此后行已终态，所有迟到 tab/行事件被吸收（既有语义）。
- 当 `entry.has_tabs()` 时，`apply_signal` 的**非终态信号**（`TurnStarted` / `TurnFinished` / OSC cli_status）：
  - opencode 不走 `cli_status`（无 OSC 通道）；`apply_activity` 已被 `agent_id.is_some()` 守卫拒收；
  - 为保证不产生双写，tabs 模式下行级非终态 `apply` 信号被忽略（`log::debug!`），状态只认 tab 事件。
- `report_terminal_input` / `report_user_input`（终端字节输入置位与标题素材）：
  - agent 终端（`agent_id.is_some()`）本来就不命名（`title = ""`），只 `mark_entry_user_activity`；
  - 在 tabs 模式下，`report_user_input` 的 `mark_entry_user_activity` 会把行级 `turn` 翻轮 / 清空
    `observations` / 重仲裁 `state` —— 与 tab 聚合冲突。规则：**tabs 模式下行级 `report_user_input`
    只置位 `has_user_input`，不碰行级 state/observations**（tab 状态由 hook 驱动）；纯 shell / 非 tab
    路径逐字不变。需测试覆盖。
- `mark_entry_user_activity` 的非 tab 路径保持原样；对 tab 模式加守卫（仅置位）。

### 5.6 `record_native_session_id` / `rebind_conversation`（单会话路径不变）

- 未进入 tab 模式的会话（包含其他 CLI 与旧版 opencode）继续走既有 `record_native_session_id`：
  `Authoritative` 换 id → `rebind_conversation`；`Informational` 拒绝改绑。既有 87 条 registry 测试
  回归基线不动。
- 进入 tab 模式后 `project` 不再调用 `record_native_session_id`；`native_session_id` 由
  `refresh_line_projection` 维护。
- `rebind_conversation` 不需要认识 tabs；如果旧会话（单会话模式）随后收到第一个 tab 族事件，
  由 `report_tab_event` 的惰性 seeding 把当前行级状态迁移。

---

## 6. 归属策略（与多 tab 正交；由阶段 0 spike 决策）

### 6.1 A — `--standalone` 私有 server（主路径）

- 事实：`opencode --help`（v2.1.4 实测）含 `--standalone  Run with a private server instead of the background service`。
- 目标：Neeko 启动的所有交互式 opencode 都带 `--standalone`，让私有 server 成为 PTY 子进程并继承
  `NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID`（**待 Q1 实测确认**）。若成立，现有 `hints` 精确归属
  零改动即可工作，且无串台。
- 覆盖的启动路径与落点（数据驱动，禁止 `if agent == "opencode"` 分支）：
  1. 终端自动拉起 / 恢复：`buildAgentCommand(agent)`（`src/shared/utils/agentCommand.ts`）读
     `agent.command + agent.args`；
  2. Run with agent / 编辑器 AI 动作：`buildAgentPromptCommand`（`src/shared/utils/agentPromptCommand.ts`）
     读 `interactive_prompt_args`（`buildResumeTaskCommand` 读 `args`）。
- 注入方案：opencode 内置配置（`agent/builtin/providers.rs`）声明 `--standalone`：
  `args: ["--standalone"]` + `interactive_prompt_args: ["--standalone", "--prompt"]`。
- **版本兼容**（旧版 opencode 无 `--standalone`，直接加会启动失败，违背 R8）：
  - 在 agent 域做一次 `opencode --help` 探测（走 `core::exec`，红线 1；结果缓存），
    仅当 help 输出包含 `--standalone` 时才把该参数注入 `AgentConfig` 的 `args` /
    `interactive_prompt_args`（探测结果合并进 `AgentManager` 的配置快照，前端拼装代码零改动）。
  - 探测失败 / 超时 / 旧版：不注入，退化为现状（不报错、不阻塞启动）。
  - 单测注入探测闭包（同 `check_installed_with` 的可注入形态），不依赖真实二进制。
- 不覆盖：用户在 Neeko 终端里手敲 `opencode`（shell 直接执行，不经过 `AgentConfig`）。

### 6.2 S — Neeko 终端 shell 包装（手敲场景候选，需 Q4 决策）

- 思路：Neeko 创建的本地 shell 注入 shell function（如 zsh/bash 的 `opencode() { command opencode --standalone "$@"; }`），
  仅影响 Neeko 终端，覆盖手敲。
- 代价：跨 shell（zsh / bash / fish / PowerShell）与跨平台（Local / WSL；SSH 远端是另一台机器）；
  侵入用户 shell 环境；需提供关闭开关与启动横幅/文档说明。**不默认开启**，spike Q4 后再决定做与不做。
- 落点若做：终端 shell 启动参数注入处，按平台/shell 选择走 `platform/` 或数据表，禁止在通用文件平铺 `#[cfg]`（红线 10）。

### 6.3 B — cwd 唯一兜底（最后手段，默认关闭）

- 流程（仅在 `hints.neeko_session_id` 缺失时、且开关打开）：
  1. 按 `event.agent_session_id` 反查已绑定同一 `native_session_id` 的 active 条目（幂等，后续事件不再猜）；
  2. 否则用 `event.cwd` 在活跃 terminal 中找候选：`kind == Terminal`、`agent_id == source`、
     `state` 非终态、`cwd` 规范化后逐字相等；
  3. **恰好 1 条** → 绑定为归属（调用 registry 的只读解析接口，返回已解析的 `session_id` 给
     `wiring/hooks.rs::project`）；0 条或多条 → 丢弃 + `log::info!` 审计日志（事件键、native id、cwd、候选数），
     绝不错绑。
- 风险：共享 service 下 server 看到所有客户端（含 Ghostty）的事件；cwd 相同 + 开关开启时可能把
  Ghostty 会话误绑到 Neeko 行。故**默认关闭**，由设置项/环境变量显式开启；日志必须能自证。
- 落点：`live_sessions::registry` 只读查询（`find_by_native_session_id` / `find_unique_open_terminal`）；
  `wiring/hooks.rs` 的归属解析；开关的配置读取。数据驱动：由 `HookTarget` 的字段（如
  `cwd_fallback: bool`）或 agent 配置声明，不在通用代码里写 `source == "opencode"`。
- 若 Q1 通过且 Q4 选 A/S，B **不实现**（避免未使用的复杂性，YAGNI）。

### 6.4 决策门（T1 产出后锁定）

| 条件 | 决策 |
| --- | --- |
| Q1 通过（`--standalone` 继承 env） | 落地 A（含版本探测） |
| Q1 不通过 | 暂停 A，重新评估；优先验证是否需要 `--server` / 其它 CLI 选项 |
| Q4 手敲必须覆盖且 S 可接受 | 做 S（可选开关，默认关 or 开由用户定） |
| Q4 手敲必须覆盖且拒绝 S | 做 B（默认关闭开关 + 审计日志） |
| Q4 手敲可暂不覆盖 | 只做 A，手敲场景记为已知限制（**T1 推荐，用户已确认**） |

**T1 实测结论**（详见 `research/opencode-multitab-spike.md`）：

- Q1 通过 ⇒ **落地 A（含版本探测）**。
- `--standalone` 只有 CLI flag，无 env/config 等价开关；真实共享 service env 无 `NEEKO_SESSION_ID`。
- S 需跨 shell（zsh/bash/fish/pwsh）× Local/WSL/SSH 注入并改变手敲 opencode 的共享语义；B 在共享 service 下
  存在多客户端同 cwd 串台风险（Ghostty 等），需默认关闭开关 + 审计日志。T1 推荐「只做 A，手敲记已知限制」，
  若用户要求覆盖再选 S/B。**用户已确认：只做 A + 已知限制（S/B 本任务不做）。**

---

## 7. 键路径 / 事件路由示例（多 tab，按 2.1.4 实测事件面修订）

```
1. Neeko 终端启动（agent=opencode，PTY id = "pty-1"，env NEEKO_SESSION_ID=pty-1，--standalone 私有 server）
2. 用户首轮对话（尚未进入 tab 模式，走既有单会话路径）：
   session.created             → 模板仅 track（兼容 sessionID / location.directory）
   session.execution.started   → turn_started(tab=A)       → 旧路径：record_native_session_id(A)、Running
   session.renamed(tab=A, title="修复登录 bug")
                               → 首个 tab 族事件 ⇒ 惰性进入 tab 模式：seed tab A 从行级迁移、active=A
                               → refresh：行 title=修复登录 bug（Native）、has_user_input=true，侧栏出现一行
   session.execution.succeeded → turn_completed(tab=A)     → tab A Ready
   session.viewed(tab=A)       → active=A（仍）、行投影刷新
3. 用户开第二个 tab B（Ctrl+X N）并发送首条消息（实测：新 tab 创建/切换本身无事件）：
   session.execution.started(tab=B) → turn_started(B) → 创建 tab B、Running、active=B（用户交互信号）
                                 → B 无真标题 ⇒ 行 title 保留 A 的标题（不闪）；行 state=Running
   session.renamed(tab=B, title="实现支付回调") → tab B title=Native；active=B ⇒ 行 title="实现支付回调"
   session.execution.succeeded(tab=B) → turn_completed(B) → tab B Ready
   session.viewed(tab=B)       → active 仍 B
4. 用户切回 A（实测限制：切到已读 tab 无事件）：
   - 若 A 有未读完成 ⇒ 切到 A 触发 session.viewed(A) → active=A → 行 title 更新为 A 标题；
   - 若 A 已读且仅查看 ⇒ 无任何事件，active 仍 B（已知限制，PRD R4）；
   - 用户在 A 发消息 ⇒ turn_started(A) → active=A（自动纠正）。
5. 后台 B 完成（用户在 A 查看/发消息）：
   turn_completed(tab=B) → tab B Ready；active 仍 A；行 title 仍 A 的标题；
   行 state=aggregate(A, B)（Ready/Ready → Ready）
6. B 请求审批（permission.asked → approval_requested(tab=B)）：
   tab B AwaitingApproval；行 state=AwaitingApproval（聚合，尽管 active 是 A）；active 不变
7. B 被删除（session.deleted → session_deleted(tab=B)）：
   删除 tab B；active=A 不变；行投影重算
8. 用户在 Neeko 里改名：
   set_title(User) → 行 title_source=User；之后切 tab / renamed 都不覆盖
9. A 也被删除：tabs 空 → active=None、title 清空（除非 User）、state=Unverified、native_id=None
10. 关闭 tab（Ctrl+X W）实测无任何事件：子状态保留，不主动清理（R7）
11. PTY 退出（exit_and_notify → apply(Exited/Failed)）：
    清空 tabs，行终态；unregister 摘条目（既有路径）
```

---

## 8. 持久化与恢复

- 持久化结构**零变更**：`ResumeCursor` 已有 `title / title_source / native_session_id / state` 等行级字段，
  `from_entry` 直接投影 `SessionEntry` 的行级投影值（active tab 的 native id、展示标题、聚合状态）。
- `cursor::from_entry` 判据不动（`has_user_input` + 归属写门）。
- `cursor::into_entry` 恢复时：`tabs = BTreeMap::new()`、`active_tab = None`、`state = Stopped`（既有），
  `title/title_source/native_session_id` 来自库；重启后若点行恢复 opencode：
  - `native_session_id`（= 最后查看的 tab）作为 `--session` 恢复目标（现有恢复链路）；
  - 该行重新进入运行态时，从空 tab 集合开始，等 `session.viewed`/权威事件重新进入 tab 模式。
- `adopt(from, into)`：现有行为继承 `title/title_source/has_user_input/native_session_id`；
  `from` 为终态（PTY 退出已清空 tabs），无需搬运 tabs。若 T4 实现后发现 `adopt` 时 `from` 可能还有
  tabs（例如仅关闭 tab 未退出 PTY？`close_and_notify` 只标 `Stopped` 且保留条目），规则：
  `adopt` 的目标是「新 PTY 延续旧会话」，旧 tabs 全部已死亡（进程已不在），**不继承 tabs**；
  只继承行级身份字段。写测试固定。
- `dedupe_restorable` 等依赖 `native_session_id` 的恢复逻辑不变（active tab id 即当前值）。

---

## 9. 前端

- 第一阶段**零改动**：wire 仍是每行一条 `SessionView`，`sessionId` 还是 PTY id；`title` / `titleSource` /
  `state` / `nativeSessionId` 由后端投影，侧栏、tab 标题、`isListedSession`、`isBusySession` 自动正确。
- `isListedSession` / `isNamedSession`（`src/shared/selectors/liveSessionSelectors.ts`）**不改**（PRD Constraint）。
- 后续可选（不进本任务）：行上显示 tab 数 / tab 列表 / 自动切 tab（依赖 Q5）。

---

## 10. 兼容、回滚与风险

### 10.1 兼容

- **纯 shell / chat**：完全不经过 tabs 分支；`!has_tabs()` 时所有逻辑逐字不变（既有全量测试回归）。
- **其他 agent CLI（claude / pi / omp / codex / …）**：它们从不发送 tab 族事件 ⇒ 不进入 tab 模式，
  换会话的 rebind 语义不变。
- **旧版 opencode（无新事件）**：不会收到 tab 族事件 ⇒ 始终走单会话路径；归属仍按旧逻辑（无 hint 则无标题）。
  新模板不依赖旧版兼容（旧版不加载 v2 插件形态？按既有 V1 冻结策略处理）。
- **旧后端 + 新模板**：`session_viewed/renamed/deleted` 等未知键会被旧后端当作信息事件处理：
  `record_native_session_id` 为 `Informational` 不会改绑（`Rejected`）；但 `session.renamed` 的 title 仍可能
  经 `registry.report(session_id, title, false)` 升格行标题（同级 Native 可覆盖），在旧后端下可能串题。
  ⇒ **模板与后端必须同版本合入与发布**；回滚前端/后端时同步回退模板（Neeko 设置页的 hook writers 负责
  重装模板）；此风险写入 PR/发布说明。

### 10.2 回滚点

- T2（模板）与 T4（后端聚合）作为一个原子交付合入；若只回滚后端，必须把已安装 `neeko-status.js` 模板
  同步回旧版（安装器/设置页更新）。
- T3（`--standalone` 注入）独立可回滚：回退探测/参数注入即可恢复原启动命令，不影响 T4 的 tab 聚合
  （只是新模板事件无归属时仍被丢弃）。
- 多 tab 逻辑完全旁路在 `has_tabs()` 分支内；回退 `registry/wiring/entry/evidence` 的 tabs 字段与分支后，
  单会话路径与当前 `main` 等价。

### 10.3 风险与未决（Q1–Q5 对应）

| 风险 | 影响 | 缓解 / 验证 |
| --- | --- | --- |
| Q1 `--standalone` 不继承 PTY env | A 失效 ⇒ 归属仍断 | **实测通过**（2026-12-21，2.1.4）：私有 `serve --stdio --port 0` 继承 PTY env，插件读到 `NEEKO_SESSION_ID` |
| Q2 `session.viewed` 不是切 tab 广播 | active 在「切已读 tab 仅查看」时滞后，标题不立即跟随 | **实测确认**：`session.viewed` 是已读回执（仅当前 tab 未读 idle 时触发，载荷 `{sessionID, idle}` 无 title）；active 改由 `session_viewed` + `turn_started` 双交互信号更新；切已读 tab 无事件记已知限制（PRD R4 / AC2） |
| Q3 `session.renamed` 载荷 / 触发不确定 | 标题后到仍可能丢 | **实测确认**：自动命名与手动改名均触发 `{sessionID, title}`；`viewed` 无 title 由模板 `sessionTitles` / `sessionField` 回查（既有能力）；`deleted` 载荷 `{sessionID}`；关闭 tab 无事件 |
| Q4 手敲归属 S/B 选型 | S 侵入环境 / B 串台风险 | **已决**：用户确认只做 A + 已知限制（§6.4）；S/B 不实现 |
| Q5 切换 API 为 experimental | 未来多行方案不可靠 | 不进本任务；单独 spike |
| 共享 service 多客户端 | B 串台，A 不受影响 | B 默认关闭 + 唯一性门控 + 审计日志 |

#### T5 验收与 Q1–Q5 最终状态（2026-12-21）

- **Q1 已通过**：真机隔离环境确认 `--standalone` → `serve --stdio --port 0` 继承 PTY env，模板上报
  `hints.neeko_session_id` 精确归属；落地路径 A（`agent/probing.rs` 的 `HELP_GATED_FLAGS` + `OnceCell`
  探测缓存 + `manager.rs` 注入，非设计稿清单中的 `builtin/providers.rs`）。
- **Q2 已按实测修订并验证**：`session.viewed` 为已读回执（无 title），active 由 `session_viewed` +
  `turn_started` 双交互信号更新；真机复现「切到未读完成 tab 触发 `session_viewed`、切已读 tab 无事件」。
- **Q3 已验证**：`session.renamed` 载荷 `{sessionID, title}`（真机手动改名 `ManualTitle` 上报成功）；
  `session.deleted` 载荷 `{sessionID}`（真机两条删除事件上报成功）；`session.viewed` 缺省 title 不覆盖行标题。
- **Q4 已决**：只做 A + 手敲 `opencode` 记为已知限制（用户可手敲 `opencode --standalone`）；S/B 不实现。
- **Q5 不在本任务**：切 tab 外部 API 不进入本阶段。
- **验收与回归**：AC1–AC8 证据见 `acceptance.md`（真机采集 7 条 POST + 自动化 `live_sessions` 265 /
  `agent::hooks::templates` 17 / `agent::builtin` 16 / `agent::manager` 46 passed）；AC7 记 N/A。
| 后台 tab 审批聚合显示 | 用户点回 PTY 停在别的 tab | 第一阶段接受（PRD Non-goals），文档记录 |
| 模板新事件对旧后端 | 标题串台（§10.1） | 同批发布 + 回滚双端同步 |
| 旧版 opencode 不支持 `--standalone` | 启动失败 | T3 版本探测 + 不注入的退化路径 |
| `SessionEntry` 字段扩充影响既有测试 | 大量结构体字面量需补字段 | 先补 `new`/`into_entry`/测试辅助，compiler 驱动；既有测试不改语义 |
| tab 集合无界 | 内存增长（长期运行大量 tab） | 与 opencode 自身 tab 生命周期绑定（deleted 清理）；可选上限作为后续，不引入资源稀缺进数据契约（红线 16） |

---

## 11. 测试策略（与 AC 映射）

| 层 | 测试 | 对应 |
| --- | --- | --- |
| 纯函数 `evidence::aggregate_states` | 全优先级矩阵、空集、全终态（全 Failed / 全 Stopped / 混合） | R2 / AC3 |
| 纯函数/私有 `refresh_line_projection` | User 不变、active 有标题、active 无标题保留旧、删完回 placeholder、native id 同步 | R3 / R7 / AC4 / AC5 |
| `registry` 单元 | 惰性 seed（行级状态/标题/观察迁移）、Viewed 切 active、Renamed 不改 active、后台 TurnCompleted 不改 active 不改标题、TurnStarted 退化规则、Deleted 继任选择、删最后一个 tab、PTY 退出清空、tabs 模式下 `report_user_input` 只置位、User 改名永不被覆盖、持久化投影 `from_entry` 单行值、`adopt` 不继承 tabs、state 护栏扩展 | R1–R4 / R7 / R9 / AC1–AC5 |
| `wiring::hooks` | 新键分派、无 tab 旧路径 26 条既有测试全绿、tabs 模式 `Prompt` 只命名一次按 tab 判断、conversation 缓存按 tab 回落、未知/缺失 title 处理 | R6 / R8 / AC4 / AC6 |
| 模板契约 `templates/tests.rs` | Rust 常量值 ↔ 模板 `post("<key>"` 锚点；`session.viewed` / `session.renamed` / `session.execution.started` 上报 `turn_started` / `session.deleted` 上报；fail-open 锚点保留（800ms、`Promise.allSettled`、try/catch）；V1 冻结不动 | R6 / AC8 |
| 归属 T3（视决策） | 版本探测（可注入闭包）支持/不支持/失败；命令拼装包含/不包含 `--standalone`（Rust + 前端 Vitest）；若 B：native 反查、cwd 唯一/0/N、歧义审计日志 | R5 / AC7 |
| 回归 | `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions`、`agent::hooks::templates`；前端相关 Vitest（若有 T3 改动）；收尾 `pnpm check:quick` | R8 / AC6 / AC8 |
| 验收（手工，T5） | 真机 opencode 2.x：多 tab 场景 1–11（§7），对照 AC1–AC5；旧版/纯 shell 回归 | AC1–AC8 |

---

## 12. 落点清单（供实施与检查对齐）

| 文件 | 改动 |
| --- | --- |
| `src-tauri/src/live_sessions/entry.rs` | `TabState`、`SessionEntry.tabs/active_tab`、`has_tabs()`、构造字段 |
| `src-tauri/src/live_sessions/evidence.rs` | `aggregate_states` + 纯函数测试 |
| `src-tauri/src/live_sessions/registry.rs` | `TabEventKind`、`report_tab_event`、`report_authoritative_tab`、`has_tabs`、`refresh_line_projection`、`upgrade_tab_title`、`apply_tab_transition`、`apply_signal` 的 tabs 分支、`report_user_input` 守卫、`line_ended`（或等价行终态判据） |
| `src-tauri/src/live_sessions/registry/tests.rs` | 多 tab 场景矩阵 + 护栏扩展 |
| `src-tauri/src/live_sessions/wiring/hooks.rs` | 新键分派、tabs 模式标题解析（按 tab）、旧路径保持不变 |
| `src-tauri/src/live_sessions/cursor.rs` | `into_entry` 补 `tabs/active_tab` 字段（行为不变）；`from_entry` 不改 |
| `src-tauri/src/agent/hooks/ingest/event.rs` | `EVENT_SESSION_VIEWED/RENAMED/DELETED` 常量 |
| `src-tauri/src/agent/hooks/templates/neeko-opencode-status-v2.js` | 订阅 `session.viewed/renamed`、`session.deleted` 上报、`started` 上报 `turn_started` |
| `src-tauri/src/agent/hooks/templates/tests.rs` | 模板契约锚点新增 |
| `src-tauri/src/agent/builtin/providers.rs`（T3） | opencode `--standalone` 注入（经版本探测） |
| `src-tauri/src/agent/manager.rs`（T3） | 探测端口/可注入闭包、配置快照合并 |
| `src/shared/utils/agentCommand.ts` / `agentPromptCommand.ts`（T3，仅测试） | 现有数据驱动拼装已能消费 `args`/`interactive_prompt_args`；补测试覆盖 |
| `.trellis/spec/backend/live-sessions-state.md` / `session-title-domain.md` / `agent-hooks-domain.md`（T5） | 同步 tab 分区、聚合投影、标题投影、新事件键契约 |

**明确的 Non-goal 文件**：`src/shared/selectors/liveSessionSelectors.ts`（`isListedSession` 不改）、
`src/shared/types/liveSessions.ts`（wire 形状不变）、`src-tauri/src/live_sessions/view.rs`（DTO 不变）。
