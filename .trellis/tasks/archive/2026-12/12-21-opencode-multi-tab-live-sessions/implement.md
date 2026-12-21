# opencode 2.x 多 tab 会话列表兼容 — Implement

> 任务：`12-21-opencode-multi-tab-live-sessions`
> 需求基线：`prd.md` · 技术设计：`design.md`
> 状态：规划中（**未激活**；本文件待用户 review，子任务尚未创建）

---

## 0. 执行总则

- **TDD 强制**：每个切片先写失败测试（红）→ 最简实现转绿（绿）→ 在测试保护下重构（重构）。
  红灯必须是「断言失败」或编译期缺少新接口；不得跳过红灯直接写业务代码。
- **红绿观察用单文件测试**：`cargo test --manifest-path src-tauri/Cargo.toml --lib <filter>` /
  `pnpm vitest run <file>`。**收尾只跑一次 `pnpm check:quick`**；不主动跑 `pnpm check`。
- **不自动提交**：`git commit` / `git push` 由用户执行。
- **不新增 Tauri 命令**；第一阶段**前端零源码改动**（`isListedSession` / `SessionView` 不动）。
- **设计偏差**：若 T1 spike 结论与 `design.md` 假设冲突，先回写 `design.md`（及必要时的 `prd.md`），
  经用户确认后再继续编码。
- 涉及 `src-tauri/**` 前先读 `src-tauri/AGENTS.md`；涉及 `src/**` 前先读 `src/AGENTS.md`（根
  `AGENTS.md` 硬指令）。

---

## 1. 子任务地图（待用户确认后创建）

当前只创建了父任务（`task.json` 的 `children` 为空）。以下子任务**暂不创建**；用户确认本计划后，
按需用 `python3 ./.trellis/scripts/task.py create "<title>" --slug <name> --parent .trellis/tasks/12-21-opencode-multi-tab-live-sessions`
创建，并各自补齐 `prd.md` / `design.md` / `implement.md` / 上下文清单。也可以选择单任务串行推进
阶段 0–4（Trellis 不强制拆分）。

| 编号 | 子任务（建议 slug） | 目标 | 依赖 | 主要产出 |
| --- | --- | --- | --- | --- |
| T1 | `opencode-multitab-spike` | 真机验证 Q1–Q4（Q5 可选），锁定归属策略 | 无 | 任务内 `research/opencode-multitab-spike.md`；更新 design Q 状态 |
| T2 | `opencode-tab-hook-events` | 新语义事件键常量 + V2 模板订阅/上报 + 模板契约测试 | T1（Q2/Q3 载荷确认） | `event.rs` 常量、`neeko-opencode-status-v2.js`、`templates/tests.rs` |
| T3 | `opencode-standalone-attribution` | 归属修复（默认 A：`--standalone` + 版本探测；Q4 可选 S/B） | T1（Q1/Q4 决策） | 探测与配置注入（+ 若选 S/B 的对应实现） |
| T4 | `opencode-multitab-aggregation` | 行内多 tab 聚合：数据模型、状态聚合、标题投影、路由、持久化兼容 | T2（常量）；与 T3 可并行 | `entry.rs`、`evidence.rs`、`registry.rs`、`wiring/hooks.rs`、`cursor.rs` 及测试 |
| T5 | `opencode-multitab-verification` | 全量回归、真机验收 AC1–AC8、spec 同步 | T2、T3、T4 | 验收记录、spec 更新 |

> 子任务顺序约束写在各自 artifacts，不靠父子树位置表达。T2 + T4 必须**同版本合入/回滚**（见 §8）。

---

## 2. 阶段 0（T1）：Spike — 归属与 tab 事件真机验证

**目标**：用真机（opencode 2.x，当前本机 v2.1.4）回答 Q1–Q4，产出决策证据；**不改生产代码**。
**产出**：`.trellis/tasks/12-21-opencode-multi-tab-live-sessions/research/opencode-multitab-spike.md`
（命令、原始事件载荷、进程树、结论、决策门选择）。

### 清单

- [x] 0.1 记录环境：opencode `2.1.4`；`--help` 含 `--standalone` / `--prompt`；插件目录
      `~/.config/opencode/plugins/neeko-status.js`（与模板仅差 managed marker 首行）；坐标目录
      `~/.neeko/agent-hooks/endpoints/`。
- [x] 0.2 **隔离准备**：`HOME` + `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME`
      指向临时目录（`opencode debug paths` 全部落临时目录）；探针插件放 `$XDG_CONFIG_HOME/opencode/plugins/`
      自动加载。未触碰真实 `~/.config/opencode` 与真实 service（PID 23970）。注意：`opencode debug config`
      / `opencode api` 会尝试确保共享 service 占用 49374 端口，隔离环境禁用。
- [x] 0.3 **Q1 — `--standalone` 继承 PTY env**：✅ 通过。TUI（`opencode --standalone`）拉起子进程
      `opencode serve --stdio --port 0`；探针 `setup` 读到 `NEEKO_SESSION_ID=spike-pty-1` /
      `NEEKO_PROJECT_ID=spike-project`，`ctx.session.get` 可用。
- [x] 0.4 **Q2 — `session.viewed`**：⚠️ 部分成立。**切到已读 tab 无任何事件**；当前 tab 完成（idle 更新）
      或切到「有未读完成」的后台 tab 时由 TUI 调 `session.view` 触发，载荷只有 `{sessionID, idle}`（无 title）。
      触发矩阵与原始 JSON 见 `research/opencode-multitab-spike.md` §3。
- [x] 0.5 **Q3 — `session.renamed`**：✅ data `{sessionID, title}`（自动 AI 命名 + 手动改名均触发）；
      `session.deleted` data `{sessionID}`；关闭 tab（`Ctrl+X W`）无事件。`sessionField(ctx, id, "title")`
      可用（`viewed` 无 title 时回查）。`session.created` 2.1.4 为 `sessionID` + `location.directory`。
- [x] 0.6 **Q4 — 手敲场景归属选型**：`--standalone` 无 env/config 等价开关；真实共享 service env 无
      `NEEKO_SESSION_ID`。S（跨 shell × Local/WSL/SSH 注入、侵入且改变手敲共享语义）与 B（共享 service
      多客户端同 cwd 串台风险，需默认关 + 审计）成本/风险高；**用户已确认：只做 A，手敲记已知限制**。
- [x] 0.7 **Q5（可选）**：`POST /api/session/{id}/view` 仅标记 viewed（`time.viewed` + 发 `session.viewed`），
      **不能**让 TUI 切 tab；TUI 导航是本地路由 `navigate`，server→TUI 通道是 `tui.session.select`（后续再验）。
- [x] 0.8 结论已写入 `research/opencode-multitab-spike.md`；Q1–Q5 状态回写 `design.md` §10.3 / §6.4 与
      PRD Open Questions；D6 / R4 / AC2 已按 Q2 实测修订。

### 决策门 G0（进入编码前必须确认）

- Q1 通过 ⇒ 锁定路径 **A**（`--standalone` + 版本探测）。✅ 已锁定
- Q1 不通过 ⇒ **暂停**，先验证其它 CLI 选项（如私有 server 指示参数）或重新评估归属方案；不进入 T3。
- Q4 手敲归属：**已确认只做 A + 已知限制**（2026-12-21）；S/B 分支不适用、§4.4 跳过。✅ 已锁定
- Q2 实测为「已读回执，非切 tab 广播」⇒ 已按 T1 修订：active 由 `session_viewed` + `turn_started` 双交互
  信号更新；切已读 tab 记为已知限制（PRD R4 / AC2 验收口径）。
- 退出条件：Q1–Q4 有实测证据与结论，用户确认归属决策。**此阶段无自动化测试**（研究性质），验证方式
  是原始日志 + 可复现命令。

---

## 3. 阶段 1（T2）：事件键与插件模板

**依赖**：T1 已完成（Q2/Q3 载荷字段确认）。
**落点**：`src-tauri/src/agent/hooks/ingest/event.rs`、
`src-tauri/src/agent/hooks/templates/neeko-opencode-status-v2.js`、
`src-tauri/src/agent/hooks/templates/tests.rs`。

### 3.1 🔴 红灯

1. 在 `agent/hooks/ingest/event.rs` 先加**常量定义**（纯词汇，无行为）：
   `EVENT_SESSION_VIEWED = "session_viewed"`、`EVENT_SESSION_RENAMED = "session_renamed"`、
   `EVENT_SESSION_DELETED = "session_deleted"`（与既有 `EVENT_TURN_STARTED` 同处；不在
   `agent::chat::notify::event_keys` 中）。
2. 在 `templates/tests.rs` 新增/扩展契约测试，至少断言：
   - V2 模板包含 `post("<EVENT_SESSION_VIEWED>"` / `post("<EVENT_SESSION_RENAMED>"` /
     `post("<EVENT_SESSION_DELETED>"` / `post("<EVENT_TURN_STARTED>"`（用 Rust 常量格式化断言，
     保证双向一致；锚点写法以模板现有 `post` 呼叫形态为准）。
   - V2 模板订阅/处理 `session.viewed` 与 `session.renamed`（原生事件名字符串锚点）。
   - `session.deleted` 的既有本地清理分支同时有 `session_deleted` 上报。
   - `session.execution.started` 分支有 `turn_started` 上报。
   - fail-open 锚点仍存在：`AbortController`/800ms 超时、`Promise.allSettled`、异常吞掉（`try`/`catch` 或
     等价形态）、坐标目录重扫（`readdirSync`）、loopback（`127.0.0.1`）。
   - V1 模板冻结测试保持不动（不得改 V1 文件或其冻结断言）。
3. 运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib agent::hooks::templates`，
   确认新断言因模板缺少事件而**红灯**失败。
4. 输出：`> 🔴 [TDD-红灯] 测试已编写，验证失败原因符合预期。`

### 3.2 🟢 绿灯

- 模板改动（遵循 design §5.2，保持既有代码风格与注释头更新）：
  - 订阅/分支处理 `session.viewed`：
    - `trackSession(id, dir, title)`；
    - 取标题：`info`/`data` 载荷里 spike 确认的字段 → `sessionTitles.get(id)` →
      `await sessionField(ctx, id, "title")` 兜底（按 T1 实测调整字段路径，不猜不存在的 API）；
    - `void post(EVENT_SESSION_VIEWED, id, dir, null, title)`（`dir` 缺省回退 `process.cwd()`）。
  - 订阅/分支处理 `session.renamed`：
    - 取 `info.title` / `data.title`（spike 确认路径）；先 `trackSession` 再
      `void post(EVENT_SESSION_RENAMED, id, dir, null, title)`；不改 active（服务端决定）。
  - `session.deleted`：保留现有本地清理，补 `void post(EVENT_SESSION_DELETED, id, dir, null, null)`。
  - `session.execution.started`：保留 `trackSession`，补
    `void post(EVENT_TURN_STARTED, id, dir ?? process.cwd(), null, title)`。
  - 不改 `session.execution.succeeded`（仍只报 `turn_completed`）、`permission.asked` 等既有语义。
  - **V1 模板不动**。
- 运行同一模板测试命令，确认全部转绿。
- 输出：`> 🟢 [TDD-绿灯] 业务代码已完成，测试已全部通过。`

### 3.3 🔵 重构

- 若新增分支与既有 `post`/title 解析有重复（≥3 处），抽一个小辅助函数（如 `reportTabEvent`），
  保持 fail-open 与所有契约锚点；每个 `post` 仍在 `try`/`catch` 内且不阻塞事件回调。
- 重跑模板测试，保持绿。
- 输出：`> 🔵 [TDD-重构] 代码重构完成，测试依旧保持绿灯。`

### 3.4 验证命令

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib agent::hooks::templates
```

### Review gate G1

- [ ] 模板与 Rust 常量（`ingest/event.rs`）逐字一致，测试双向锁定。
- [ ] fail-open 全部锚点测试绿；V1 冻结测试绿。
- [ ] `HookEvent` 结构未改（字段白名单 + `serde(default)` 前向兼容保持）。
- [ ] 新语义键不进通知词表（不新增系统通知）。

---

## 4. 阶段 2（T3）：归属修复（按 T1 决策）

**依赖**：T1 决策门 G0（默认路径 A）。
**主落点（A）**：`src-tauri/src/agent/manager.rs`（或同级探测模块）、`src-tauri/src/agent/builtin/providers.rs`、
`src-tauri/src/common/agent/types.rs`（仅当需要给 `AgentConfig` 加数据字段时）。
**前端**：预期零源码改动（消费 `AgentConfig.args` / `interactive_prompt_args` 的既有逻辑已数据驱动）。

### 4.1 🔴 红灯（路径 A）

1. 在 `agent/manager.rs`（或独立模块）测试里写「可注入探测闭包」的用例（不执行真实二进制）：
   - help 输出含 `--standalone` ⇒ 合并后的 opencode 配置 `args` 含 `--standalone`；
     `interactive_prompt_args` 含 `--standalone` 且仍含 `--prompt`（顺序保持可预测）。
   - help 输出不含 `--standalone`（旧版）⇒ 配置参数原样（不注入、不报错）。
   - 探测失败 / 超时 / 空输出 ⇒ 不注入、不报错、不阻塞。
   - 非 opencode 配置不受影响；探测范围由数据/配置声明决定，通用逻辑不出现
     `if agent_id == "opencode"` 分支。
2. 如果给 `AgentConfig` 增加 TS 侧可见字段或改动前端类型/拼装：先在
   `src/shared/utils/__tests__/agentPromptCommand.test.ts`（以及如有新增的 `agentCommand.test.ts`）补
   失败用例；若纯后端注入，前端无需新测试，仅回归。
3. 运行过滤单测确认红灯：
   `cargo test --manifest-path src-tauri/Cargo.toml --lib agent::manager`
   （或实施时的模块名；前端若有改动加 `pnpm vitest run src/shared/utils/__tests__/agentPromptCommand.test.ts`）。
4. 输出红灯日志。

### 4.2 🟢 绿灯（路径 A）

- 用 `crate::core::exec`（红线 1）执行一次 `opencode --help`（按实现时可用 facade；超时保护，例如 2–3s；
  失败/超时一律视为「不支持」）。
- 探测结果缓存（进程生命周期内一次，避免每次快照刷新都跑子进程）；async 初始化不阻塞 Tauri 启动
  （在 `AgentManager` 初始化/配置快照构建阶段完成，失败降级）。
- 数据驱动注入：在内置 opencode 配置或探测数据表声明「需要探测的 flag / 探测命令」；
  仅当探测支持时把 `--standalone` 追加进 `args` 与 `interactive_prompt_args`（保留其余既有参数与顺序）。
- 旧版 opencode：不注入，行为与现状一致（R8）。
- 不持久化探测结果到用户配置（避免升级后陈旧）。

### 4.3 🔵 重构

- 探测逻辑抽成可注入的小函数/trait，测试不触碰真实进程；无平铺 `#[cfg]`（红线 10）；
  测试路径用 `tempdir()` 推导（红线 13）；若需要 shell 执行遵守红线 2。
- 重跑测试保持绿。

### 4.4 条件分支（仅当 Q4 决策为 S 或 B）

> **本次不适用**：用户已确认 Q4「只做 A + 已知限制」，本小节跳过，不实现 S / B。

- **S（shell 包装，手敲覆盖）**：按 design §6.2 落地；跨 shell/跨平台逻辑遵循红线 10（落
  `platform/<theme>/` 或数据表）；默认开关状态按 T1 与用户共同决定；补对应单测（包装命令生成、
  开关关闭时不注入）。**不默认开启**。
- **B（cwd 唯一兜底，默认关闭）**：按 design §6.3 落地；
  - 红线测试：0 候选 / 多候选丢弃并打审计日志（`log::info!` 含事件键、native id、cwd、候选数）；
    恰好 1 候选才绑定；已绑定 native id 的幂等反查优先；
  - 开关默认关闭，且由配置/数据声明（不在通用代码写死 `source == "opencode"`）；
  - 只有 `hints.neeko_session_id` 缺失时才走 B；
  - 落点：`live_sessions::registry` 只读查询 + `wiring/hooks.rs` 归属解析 + 配置读取。
  - 注意：B 涉及 `wiring/hooks.rs` 的归属入口，需与 T4 阶段 3 的路由改动协调（建议 T4 切片 C 完成后再接 B，
    或先留清楚的分支点）。

### 4.5 验证命令

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib agent::builtin
cargo test --manifest-path src-tauri/Cargo.toml --lib agent::manager
# 仅当 T3 触及前端时：
pnpm vitest run src/shared/utils/__tests__/agentPromptCommand.test.ts
```

### Review gate G2

- [ ] 版本探测不阻塞启动、不报错；旧版 opencode 完全退化（R8/AC8）。
- [ ] 命令执行只走 `core::exec` / `common::executor`（红线 1）；无硬编码 shell（红线 2）。
- [ ] 通用逻辑无 `agent_id == "opencode"` 字面量分支（数据驱动）。
- [ ] 若 B：默认关闭 + 唯一性门控 + 审计日志（AC7）。
- [ ] 探测单测全部注入闭包，不依赖真实二进制/网络。

---

## 5. 阶段 3（T4）：多 tab 聚合

**依赖**：T2 的常量已合入（wiring 分派使用新键）。可与 T3 并行，但若 T3 选了 B，归属入口改动在切片 C
合并前对齐。
**核心落点**：`live_sessions/{entry,evidence,registry,wiring/hooks,cursor}.rs` 及测试。

拆 3 个独立可验证的 TDD 切片，每片完整走红→绿→重构。

### 5.1 切片 A：`TabState` + `aggregate_states`

#### 🔴 红灯

- `evidence.rs` 单测（纯函数）：
  - 优先级矩阵：`AwaitingApproval > Running > Failed > Ready > Unverified > Stopped` 的两两/代表组合；
  - 空输入 ⇒ `None`；
  - 全 `Failed` ⇒ `Failed`；全 `Stopped` ⇒ `Stopped`；`Failed + Stopped` ⇒ `Failed`；
  - `Running + Stopped` ⇒ `Running`；`Ready + Unverified` ⇒ `Ready`。
- `entry.rs` 构造断言：`SessionEntry::new` ⇒ `tabs.is_empty()`、`active_tab.is_none()`、`has_tabs() == false`。
- 现有结构体字面量（测试辅助等）先因缺字段编译失败；按新字段补齐（`)` 语义断言不改）。
- 运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::evidence` 确认红灯；
  （若 entry 构造断言放进 `entry.rs` 内新增的 `#[cfg(test)]` 模块，同时运行
  `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::entry`。）输出红灯日志。

#### 🟢 绿灯

- `entry.rs`：
  - 新增 `TabState { native_session_id, state, title, title_source, turn, observations, last_activity_at }`
    （字段与类型按 design §2.1；`last_activity_at: DateTime<Utc>`）。
  - `SessionEntry` 增加 `tabs: BTreeMap<String, TabState>`、`active_tab: Option<String>`；
    新增 `has_tabs(&self) -> bool`。`SessionEntry::new` 初始化空/None。
  - `cursor::into_entry` 补 `tabs: BTreeMap::new()`、`active_tab: None`（`from_entry` 不动）。
- `evidence.rs`：实现 `aggregate_states(impl IntoIterator<Item = SessionState>) -> Option<SessionState>`
  （唯一优先级表；空集 None）。
- 运行测试转绿；输出绿灯日志。

#### 🔵 重构

- `aggregate_states` 的优先级用私有 `rank()` 集中表达，避免散落 `match`；加文档注释说明「全终态」语义。
- 重跑 `live_sessions::evidence` 保持绿；输出重构日志。

### 5.2 切片 B：Registry tab 路由 + 行级投影

#### 🔴 红灯（`registry/tests.rs` 场景矩阵）

按 design §2–§5 写以下失败测试（可分组命名）：

1. **惰性进入**：已有行级 `native_session_id` / state / title / observations / turn，收到首个
   `report_tab_event(Viewed, new_tab)` ⇒ 旧 id 成 tab、旧 observations/turn/state 迁入；行级
   `observations` 清空、`turn = 0`；`title_source == User` 不迁移进 tab（行级保留）；
   `active_tab = Some(new_tab)`；行级 `title` 在 new tab 无标题时保留旧真标题。
2. **Viewed**：切换 active；未知 tab 创建为 Unverified/无标题；带标题时升级目标 tab；即使 tab 已存在也
   触发投影刷新；同值不重复 bump。
3. **Renamed**：不改 active；active tab 改名更新行标题；后台 tab 改名不改变行标题与 active；弱来源
   不覆盖强来源（`should_upgrade`）；`Prompt` 只命名一次（目标 tab 已有真标题时不再改）。
4. **report_authoritative_tab**：`TurnStarted` / `TurnFinished` / `ApprovalRequested` / `Failed`
   只更新目标 tab 状态（经 `record` + `arbitrate`）；后台 tab 完成不抢 active、不改行标题；
   行状态 = `aggregate_states`；`has_user_input = true`；`turn_count` 行为与既有 `apply_transition`
   对齐（`TurnFinished` 状态变化时 +1，保持在共享核心中）；`updated_at` 只在行级投影变化时刷新。
5. **TurnStarted 交互信号（2.1.4 实测修订）**：`TurnStarted` 总是把 active 设为该 tab（用户刚在该
   tab 发消息：新 tab 与已存在 tab 都生效）；`TurnFinished` / `ApprovalRequested` / `Failed` 永不改 active。
6. **Deleted**：删非 active 不影响 active/标题；删 active 选剩余中 `last_activity_at` 最大者
   （同刻按 native id 升序）；删最后一个 tab ⇒ `tabs` 空、`active_tab = None`、非 User 标题回
   `Placeholder` 且 `title = ""`、`state = Unverified`、`native_session_id = None`；User 标题保留且行
   仍计入。
7. **User 标题不可覆盖**：行级 `set_title(session_id, User, ...)` 后，切 tab、active renamed、
   active deleted 均不改行级标题/`title_source`。
8. **行终态守卫**：采用 design §5.4 的私有 `line_ended: bool`（或同义判据）：
   - PTY 退出后（设置 `line_ended`）迟到的 Viewed/Renamed/Deleted/权威事件被忽略；
   - `report_authoritative_tab(Failed)` 只影响 tab 聚合，**不得**置 `line_ended`（后续事件仍可路由，
     聚合状态可被新的非终态覆盖）。
9. **PTY 退出清理**：`apply(Exited | Failed | Stopped | Closed)` 在 tabs 模式清空 tabs/active，
   行级落对应终态（`Exited/Stopped/Closed → Stopped`，`Failed → Failed`）；迟到事件吸收。
10. **非终态行级信号**：tabs 模式下 `apply` 非终态信号被忽略；`report_user_input` /
    `mark_entry_user_activity` 只置位 `has_user_input`，不碰行级 observations/turn/state（纯 shell 与
    非 tab 路径不受影响）。
11. **单会话路径回归**：`!has_tabs()` 时所有既有 registry 测试语义不变（尤其 `rebind_conversation`、
    `record_native_session_id` 的 Authoritative/Informational 行为）；并断言一旦进入 tabs 模式，
    wiring 不再调用 `record_native_session_id`（由切片 C 覆盖，registry 可测「若 tab 模式显式调用
    record_native_session_id」的行为并按实现决策固定——若选择加守卫则测试拒绝）。
12. **持久化投影**：`cursor::from_entry` 输出 active tab 的 native id + 行级展示 title/state；
    `cursor::into_entry` 恢复为 tabs 空/active None/state Stopped；`adopt` 不继承 tabs（只继承行级身份）。
13. **状态护栏扩展**：`state_always_equals_the_arbitrated_result` 类测试同时断言：
    `!has_tabs()` ⇒ 行级 `arbitrate` 等式；`has_tabs()` ⇒ 行级 = `aggregate_states(tabs)`
    且每个 tab = `arbitrate(tab.observations, tab.turn)`。

运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::registry` 确认红灯（编译失败
后逐步补齐接口定义再进入绿灯，红灯记录保留）。输出红灯日志。

#### 🟢 绿灯（`registry.rs`）

- `TabEventKind { Viewed, Renamed, Deleted }`；公开入口 `report_tab_event`、
  `report_authoritative_tab`、`has_tabs`（只读）。
- 惰性进入逻辑（含行级 observations/turn 迁移、User 标题不迁移、active 设立）。
- `upgrade_tab_title`：复用 `title::admit` + `title::should_upgrade`，不复制策略。
- `apply_tab_transition`：与既有 `apply_transition` 共享「record + arbitrate + 幂等 + turn_count +
  终态吸收」核心（抽内部泛型/辅助，禁止复制两份规则）。
- `refresh_line_projection(entry)`：行级 `state` / `title` / `title_source` / `native_session_id` /
  `updated_at` 在 tab 模式下的唯一写点；规则严格按 design §4.2（User 保留；active 真标题 > 行级上一个
  真标题；tabs 空回 placeholder/Unverified/None；tabs 非空保留上一真标题）。
- `line_ended`：PTY 退出/关闭终态时置位；tab 路由入口检查它。
- `apply_signal` 的 tabs 分支（终态清空 tabs 并落行终态；非终态忽略）；`report_user_input` /
  `mark_entry_user_activity` 的 tab 守卫。
- 所有入口走 `mutate` + 锁外 `finish`（一次事件只 bump 一次；锁内无 IO）。
- 运行 registry 测试转绿；输出绿灯日志。

#### 🔵 重构

- 消除行级与 tab 级状态转移重复；确保 `refresh_line_projection` 是唯一投影写点、无第二状态写者；
  `if let` 嵌套遵守红线 7；函数复杂度按 `.trellis/spec/backend/quality-guidelines.md`。
- 重跑 `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions` 保持绿；输出重构日志。

### 5.3 切片 C：Wiring hooks 分派

#### 🔴 红灯（`wiring/hooks.rs` 测试模块）

- 新键分派：`session_viewed` ⇒ `report_tab_event(Viewed, title)`；`session_renamed` ⇒ `Renamed`；
  `session_deleted` ⇒ `Deleted`；未知键仍按既有信息事件/忽略路径。
- tabs 模式权威信号：`turn_started` / `turn_completed` / `approval_requested` / `session_failed` 路由到
  `report_authoritative_tab`（不再调 `record_native_session_id`）。
- 单会话路径逐字不变：`!has_tabs()` 时既有 26 条测试语义与断言全部保持（作为回归基线，不修改预期）。
- tabs 模式 `Prompt` 只命名一次按目标 tab 判断（tab A 已有真标题后再报 Prompt 不改；tab B 首条 Prompt
  仍可命名 B）。
- conversation 缓存回落按 `(agent_id, native_id)` 分 tab，且只在目标 tab 无真标题时使用。
- 缺省 title 的 `session_viewed` 不覆盖标题；`session_deleted` 不消费标题；归属失败仍 `return false`
  （T3 B 分支开启时按 B 规则）。
- 竞态口径：一次事件分派须保证「是否 tab 模式」与写入自洽（优先把判断与写入收进 registry 单次加锁的
  入口；若 wiring 先读 `has_tabs()` 再调用，写测试/注释说明同会话事件在同阻塞任务内按序投递的前提，
  并覆盖「单会话→tab 模式切换瞬间」的边界）。

运行 `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::wiring::hooks` 确认红灯；
输出红灯日志。

#### 🟢 绿灯（`wiring/hooks.rs`）

- `tab_event_of(event_key) -> Option<TabEventKind>` 纯映射（放 wiring 或 `ingest/event.rs` 均可，
  但只放一处）。
- `project` 先归属（`attributed_session`，除 T3 B 分支外不变）；命中新键走 tab 事件；命中权威信号且
  `registry.has_tabs(session_id)` 走 `report_authoritative_tab`；否则走既有单会话路径（逐字不变）。
- `resolve_title` 抽 `target_has_real_title` 判据：tab 模式查目标 tab，非 tab 查行级；conversation 回落
  逻辑不变。
- 运行 hooks 测试转绿；输出绿灯日志。

#### 🔵 重构

- 去掉重复快照读取；`project` 保持单一出口与一次写入；无第二状态写者。
- 重跑 `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions` 保持绿；输出重构日志。

### 5.4 Review gate G3

- [ ] 既有 `live_sessions` 全部测试绿（纯 shell / chat 行为逐字不变）。
- [ ] 惰性进入测试证明：不收到 tab 族事件时 `has_tabs()` 恒 false，旧路径完全不经过新逻辑。
- [ ] 状态唯一写者：`refresh_line_projection` + `apply_transition`（共享核心），无第三条路径。
- [ ] 行级标题投影满足 `User > active 真标题 > 上一个真标题 > Placeholder`；User 永不被覆盖。
- [ ] 持久化 schema 零变更；`cursor::from_entry` / `into_entry` / `adopt` 测试覆盖；无 tabs 持久化。
- [ ] 前端零源码改动：`git diff --name-only` 不包含
      `src/shared/selectors/liveSessionSelectors.ts`、`src/shared/types/liveSessions.ts`、
      `src-tauri/src/live_sessions/view.rs`。
- [ ] 红线复查：`if let` 嵌套 ≤3 层（红线 7）；锁内无 IO/落盘；测试夹具用 `tempdir()` 无硬编码 POSIX
      绝对路径（红线 13）；无平铺 `#[cfg]`（红线 10）。

---

## 6. 阶段 4（T5）：回归、真机验收与文档

### 6.1 自动化回归

```bash
cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions
cargo test --manifest-path src-tauri/Cargo.toml --lib agent::hooks::templates
cargo test --manifest-path src-tauri/Cargo.toml --lib agent::builtin
cargo test --manifest-path src-tauri/Cargo.toml --lib agent::manager
# 仅当 T3 触及前端时：
pnpm vitest run src/shared/utils/__tests__/agentPromptCommand.test.ts
```

**收尾只跑一次**：`pnpm check:quick`（不额外跑全量 `pnpm check`；若 `check:quick` 绿但 push/CI 红，
再按 `quality-guidelines.md` 排查覆盖面差异）。

### 6.2 真机手工验收（对照 design §7 场景 1–11）

在任务目录新建 `acceptance.md`（或追加到 T1 的 research 文档），逐条记录命令/步骤/结果/截图或日志摘要：

- [x] **AC1**：Neeko 终端启动 opencode（A 已生效）对话一轮 → 左侧出现一条会话行，标题正确。
      （真机采集 + 后端测试；模型成功完成分支受额度限制，替代证据见 `acceptance.md` §3–§4。）
- [x] **AC2**：同进程开多个 tab 并切换 → 仍只有一条行，标题跟随当前 tab。
      （真机两 tab 采集 + `tab_event_keys_route_viewed_renamed_and_deleted` 等，见 `acceptance.md` §3。）
- [x] **AC3**：后台 tab 完成一轮不抢标题；行状态按 R2 聚合（含后台审批 → `awaitingApproval`）。
      （`background_tab_completion_does_not_steal_title_or_active` + 聚合纯函数矩阵，见 `acceptance.md` §3–§4。）
- [x] **AC4**：`session.renamed` 到达后，当前 tab 的行标题更新。
      （真机 `ManualTitle` → `session_renamed`，见 `acceptance.md` §2–§3。）
- [x] **AC5**：`session.deleted` 清理 tab；active 失效切到最近活动 tab；无 tab 时非 User 行回退
      placeholder 不再列出（User 改名行按 R3 保留）。
      （真机两条 `session_deleted` + 后端继任/重置投影测试，见 `acceptance.md` §2–§3。）
- [x] **AC6**：纯 shell / chat 现有测试全绿、行为不变（人工抽查纯 shell 会话）。
      （`live_sessions` 265 passed；前端与 `view.rs` 零改动，见 `acceptance.md` §3。）
- [x] **AC7**：若 T3 做 B ⇒ 同 cwd 多终端歧义丢弃 + 审计日志；若未做 B ⇒ 记录 N/A 及理由。
      （N/A：Q4 已确认只做 A，未实现 B cwd 兜底，见 `acceptance.md` §3。）
- [x] **AC8**：旧版 opencode（无新事件/不支持 `--standalone`）不报错、不阻塞，退化为现有行为
      （可用无 `--standalone` 的版本或模拟探测失败验证；记录实际所用方式）。
      （`agent::manager` 探测退化测试 + 死端点 fail-open 真机验证，见 `acceptance.md` §3。）

### 6.3 文档与知识同步

- [x] `.trellis/spec/backend/live-sessions-state.md`：补多 tab 分区（§15：惰性进入、TabState、聚合状态、
      行级投影唯一写点、行终态守卫、PTY 退出清空）。
- [x] `.trellis/spec/backend/session-title-domain.md`：补多 tab 行级标题投影规则与 `session.renamed`
      事件驱动标题更新（§8）。
- [x] `.trellis/spec/backend/agent-hooks-domain.md`：补新语义事件键（`session_viewed/renamed/deleted`、
      `turn_started` 上报）模板契约与 `--standalone` 归属说明（若 T3 落地）。
- [x] 检查 `.trellis/spec/backend/agent-chat-transports.md` §0.2 是否需要补一句 tab 模式（如涉及写者清单）。
- [x] 回写 `prd.md` AC1–AC8 勾选与 `design.md` Q1–Q5 状态（决策结果）。
- [x] 按 AGENTS.md 收尾流程：`python3 ./.trellis/scripts/add_session.py --title "<title>" --commit "<hash>"`；
      **不自动提交代码**。

### 6.4 Review gate G4

- [x] AC1–AC8 全部有可复核证据（自动化输出或真机记录；见 `acceptance.md`）。
- [x] `pnpm check:quick` 绿；无未处理 TODO/占位注释。
- [x] 交付说明含「模板与后端同版本合入/回滚」的发布注意项与 T3 独立回滚说明
      （`agent-hooks-domain.md` §7 与 `implement.md` §8）。

---

## 7. 验证命令速查

| 目的 | 命令 | 备注 |
| --- | --- | --- |
| 证据/聚合纯函数 | `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::evidence` | 红绿观察 |
| Registry 路由/投影 | `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::registry` | 红绿观察 |
| Hooks 分派 | `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions::wiring::hooks` | 红绿观察 |
| live_sessions 全量 | `cargo test --manifest-path src-tauri/Cargo.toml --lib live_sessions` | 阶段收尾回归 |
| 模板契约 | `cargo test --manifest-path src-tauri/Cargo.toml --lib agent::hooks::templates` | T2 红绿观察 + 回归 |
| 归属/探测（T3） | `cargo test --manifest-path src-tauri/Cargo.toml --lib agent::builtin` / `agent::manager` | 注入闭包 |
| 前端拼装（仅 T3 涉及） | `pnpm vitest run src/shared/utils/__tests__/agentPromptCommand.test.ts` | 无改动则跳过 |
| 开发收尾门禁 | `pnpm check:quick` | **只在全部改动完成后跑一次** |

---

## 8. 回滚点

| 阶段 | 回滚动作 | 影响与注意 |
| --- | --- | --- |
| T1 | 删除 `research/opencode-multitab-spike.md` 与临时探针插件、恢复备份配置 | 无生产代码影响 |
| T2 + T4（原子） | 同时回退模板（`neeko-opencode-status-v2.js`）与后端 tab 路由；已安装到用户机的新模板需经 hook writers/设置页重装恢复旧模板 | **旧后端 + 新模板**可能因 `session.renamed` 等被当信息事件升格标题而串台（design §10.1）；必须双端同步回滚 |
| T3（独立） | 回退版本探测与 `--standalone` 注入（或 S/B 分支实现） | 恢复原启动命令；不影响 T4 聚合（无归属时新事件仍被丢弃，退化为当前行为）。若选 B，回退后无 cwd 兜底 |
| T4 内部切片 | 可按切片回退；但最终发布时 T2（模板）与 T4（后端）必须同版本 | 切片 C 之前 T4 仅数据模型/registry，不接事件，回归安全 |
| 任何阶段 | 不自动 commit；每阶段完成由用户决定提交点 | 回滚以用户提交历史为准 |

---

## 9. 风险清单（执行期重点盯防）

- **Q1 失败**：T1 未通过前不要写 T3 代码；若 `--standalone` 不继承 env，需要重新设计归属（停工点）。
- **Q2 不触发**：`session.viewed` 缺失时标题跟随退化，需回写 PRD/design 后再实施 T4 的 active 规则。
- **模板字段路径漂移**：opencode 事件载荷是易腐层，T1 必须保存原始 JSON；模板取字段用多候选 + 回查兜底。
- **旧后端兼容窗口**：安装器/设置页更新模板与后端发布必须同批；PR/交付说明显式提醒。
- **行级与 tab 级重复状态写者**：实现时任何绕过 `refresh_line_projection` 的写入都视为违规（Review gate G3）。
- **测试夹具**：新增 `SessionEntry` 字段需通过 `SessionEntry::new` 或测试辅助构造，避免大量手写结构体字面量扩散；
  路径夹具走 `tempdir()`。
