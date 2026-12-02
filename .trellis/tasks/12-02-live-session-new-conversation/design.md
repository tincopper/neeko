# 设计：会话行与「会话内容」是两层身份

## 0. 为什么不是「把 first-writer-wins 改成总是覆盖」

`Registry::record_native_session_id` 的注释写着「CLI 的同一条会话后续 hook 上报里 native id
不会变」—— 这句话把**行**当成了**会话**。`new` / `/new` 正好相反：同一个 PTY（同一行）
里换了一条 CLI 会话。所以注释的前提错了，`if is_some() { return false }` 就成了「这一行永远
指着第一个会话」。

但直接删掉那行会复活第 39 轮事故：子 agent 的上报带着**它自己**的 session id，无条件覆盖会把
父行的身份带走（`agent-chat-transports.md` §「子 agent 会话不得上报」实测：父行躺着子会话 id
与子 agent 的首条 prompt）。子会话门修在模板侧，而模板是**数据**（每接一个 CLI 就要再判一次），
注册表不能假设数据永远是对的。

结论：需要一个**有门槛的改写**——门槛必须是语义的，不是「谁先来」。

## 1. 事实模型：两层身份

```
行（row）            = neeko session_id        — PTY 级，随进程树继承，一个终端一个，稳定
  └─ 会话（conversation） = native_session_id   — CLI 级，可以换（/new、resume 到别的文件）
```

判定「哪些字段属于哪一层」是本设计的核心裁决，后续所有规则都从这里推出来：

| 字段 | 层 | `new` 之后 |
| --- | --- | --- |
| `session_id` / `workspace` / `cwd` / `agent_id` / `kind` / `attribution` | 行 | 不变（进程没换） |
| `native_session_id` | 会话 | **换**（`--resume` 的目标必须是新会话） |
| `title` / `title_source` | 会话 | **回落占位**（旧主题不得冒充新会话），除非 `User`（见 §6） |
| `turn` / `observations` | 会话 | **清零**（它们是旧会话的坐标，留着会把旧结论算进新一轮） |
| `has_user_input` | 行 | 保持 `true`（用户用过这个终端；置 `false` 会让行从侧栏消失） |
| `turn_count` | 行（历史计数） | **不重置**（见 §5 的取舍） |
| `state` | 会话 | 由同一条上报的新观察重新仲裁，不在 rebind 里手写 |

## 2. 判据（三条，各一个落点）

| # | 判据 | 落点 |
| --- | --- | --- |
| C1 | **只有权威事件可以改绑**。纯信息事件（只带标题）携带的 id 不参与身份判定 | `wiring::hooks::project`：复用既有的 `authoritative_signal(event.event).is_some()` |
| C2 | 改绑是**一次原子转移**（id + 标题回落 + 轮次坐标 + 落盘 + 通知），不是字段级散写 | `Registry` 内唯一私有写点，对外一个入口 |
| C3 | 「用户改名是否跨越换会话存活」是**一行谓词**，不是散落在调用点的 `if` | `common::agent::title`（与 `admit` / `should_upgrade` 同域） |

C1 的权威位不是新造的判据：`authoritative_signal` 已经在 `project` 里对同一事件判过一次
（`turn_completed` / `turn_started` / `approval_requested` / `input_requested` / `session_failed`）。
把它的结果**算一次、用两次**，就避免了第二份「哪些事件算数」的表。

## 3. 数据流

```
CLI: /new  →  session_start（pi 模板不上报，只清花名册）
用户发第一条消息
  → hook turn_started / UserPromptSubmit / turn_completed（带新 agent_session_id）
  → wiring::hooks::project
      ① let authoritative = authoritative_signal(&event.event).is_some()   ← 算一次
      ② registry.record_native_session_id(sid, new_native, authoritative)  ← 先改绑
            · 同 id        ⇒ Unchanged（零成本 no-op）
            · 首次（None） ⇒ Recorded（落盘，不 bump）
            · 不同 且 authoritative ⇒ Rebound（标题回落 + 轮次清零 + 落盘 + bump）
            · 不同 但 informational ⇒ Rejected（记 debug，保留旧 id）
      ③ resolve_title(...)  ── 此刻 has_real_title() 已是 false ⇒ `Prompt` 的「只命名一次」
                                闸门放行 ⇒ 新主题写进这一行
      ④ report_authoritative(...) ⇒ 记新一轮的第一条观察
```

**顺序是契约，不是巧合**：③ 的 `Prompt` 闸门读的是 `entry.has_real_title()`。把 ② 放到 ③ 之后，
claude / codebuddy / qoder（主题**只能**来自 `UserPromptSubmit` 的 `prompt` 字段，
`targets/entries.rs` 唯一一条主题来源）换会话后**永远**拿不到新标题 —— 那正是现象 B 的硬版本。

## 4. 为什么 `native_session_id` 改绑要 bump 版本

`registry.rs` 的注释与 `agent-chat-transports.md` 都写着「不进 wire 契约、不 bump」。这句
**已经过期**：`SessionView.native_session_id` 在 wire 上（`view.rs`），前端
`TasksPanelWrapper` 用 `conversationIdOf(agentId, nativeSessionId)` 铸任务面板的会话定位键，
`shared/types/liveSessions.ts` 也把它写进了契约注释。

所以：
- **首次记录**（`None → Some`）仍不 bump：UI 上没有可见变化时刷快照只是免费的重渲染；
- **改绑** bump：它同时改了标题与 conversation 定位键，前端**必须**重拉，否则任务面板继续
  指到旧会话（现象 A 在另一条通道上的复现）。

两处注释与 spec 在同一 diff 内改写 —— 文档与代码互斥比没有文档更糟。

## 5. 与既有不变量的张力（显式裁决）

| 不变量 | 冲突 | 裁决 |
| --- | --- | --- |
| 「标题只在 `upgrade_title` 一处写入」 | 改绑要清标题 | 清空 = **回到 `SessionEntry::new` 的构造态**（`title: ""` + `Placeholder`），由 rebind 在注册表内完成；不新增第二条文本写入规则，`upgrade_title` 仍是唯一的**文本**写点 |
| 终态吸收（`apply_transition` 早退） | `Stopped` 行 rebind 后仍不会被状态改写 | 保留：关掉的 tab 里 CLI 已经不在写 hook；真需要复活走 `adopt` 的既有路径 |
| `turn_count` 是完成回合数 | 新会话应为 0 | **不重置**。它是行的历史计数，被工作项 settle（`useSettleFinishedRuns`）消费；归零会伪造「这一行没跑过回合」。归零需要一条跨域判据，超出本任务 |
| `has_user_input` 一旦置位 | 新会话其实是「未使用」 | 不重置：判据的语义是「用户用过这个终端 → 行该显示」，而行没换 |

## 6. 待确认：`User` 标题在换会话后存活吗（R3）

**读法 1（推荐，成本 1 行）**：`User` 存活。
- 谓词：`title::survives_conversation_switch(source) -> source == User`。
- 换会话后仍显示用户亲手写的名字；新会话的主题**不**进侧栏（它仍在 CLI 自己的会话列表里）。
- 理由：用户改名是唯一「我明确要求这行叫什么」的信号，而侧栏一行代表的是**这个终端**；
  自动来源（含新会话的主题）永不该覆盖它 —— 与 `should_upgrade` 的单调序一致。

**读法 2（新会话压过 User）**：需要影子字段 `user_title: Option<String>`。
- 不能只「清掉 User」：清掉就永久丢失，换回旧会话时无从恢复。必须新增条目字段 +
  `session_store` 加列（migration）+ `cursor` 双向投影 + 两条写链路（改名 / 继承）都写它。
- 代价：一个 UI 不显示、只为「换回来还能还原」而存在的字段。若用户要的正是这个
  （「换会话后显示新会话名」），那是另一个任务量级，ADRs 需要单独一轮裁决。

**判断不了就不猜**：用户原话「或者新标题的会话名不是会话列表手动设置的标题名」两种读法都通。
若真实诉求是「手动名被自动名盖掉了」，那是**另一条缺陷**（与 rebind 无关：`should_upgrade`
是 `incoming >= current`，`Native < User` 不该覆盖）。本任务按读法 1 实现，并在验收里加一条
「先手动改名再 /new，手动名仍在」；若真机验证不成立，说明缺陷在别处，另开任务。

## 7. 测试锚点（TDD，先红后绿）

注册表（`registry/tests.rs`，纯内存 + 夹具 store，零文件系统副作用）：

| 用例 | 钉住 |
| --- | --- |
| `rebind_switches_native_id_and_resets_title` | A 的核心：id 换 + 标题回落占位 |
| `rebind_keeps_user_title_and_still_switches_id` | C3 / 读法 1 |
| `informational_event_does_not_rebind` | C1（变异验证：去掉权威位必须红） |
| `rebind_is_noop_for_the_same_native_id` | R5（既有 `..._recorded_once_...` 用例改造，而不是删掉） |
| `rebind_clears_turn_coordinates` | `turn == 0 && observations.is_empty()` |
| `rebind_bumps_version_and_persists_the_new_id` | §4 + 重启后恢复目标 |
| `rebind_rejects_unknown_session` | 既有的「绝不为未知会话建条目」不变量 |

接线（`wiring/hooks.rs` 或其测试模块）：一条 `turn_started` 事件在「行已有旧标题 + 不同
native id」时，投影后 `title == 新主题`、`native_session_id == 新 id` —— 这是**现象 B**
的端到端锚点，覆盖「rebind 在 resolve_title 之前」这条顺序契约。

持久化（`cursor.rs` / `session_store`）：新 id 写穿后 `cursor.native_session_id` 为新值，
`into_entry()` 还原出同一条新 id（重启路径）。

## 8. 残留风险

| 风险 | 现状 | 处置 |
| --- | --- | --- |
| 子 agent 的权威事件改绑父行 | pi / omp 模板有子会话门（`parentSession` + `getSessionFile`）；claude 兼容面靠规范（子 agent 触发 `SubagentStop`，而 `entries.rs` 只映射 `Stop`） | 本任务只加注册表侧的「权威位」门槛；**新增 CLI 必须先有子会话门才能进权威白名单**，写进 `agent-hooks-domain.md` |
| 换会话期间标题短暂为空 | rebind 与命名在同一次上报内完成；若该事件不带主题（`turn_completed` 且无 topic），行会显示占位直到下一轮 | 接受：占位是**真话**（这一行现在没有名字），比继续显示旧主题好 |
| 团队成员行 | 团队域自己记 `(agent_id, native)`（`team/observe.rs`），不经本路径 | 不受影响，无需改动 |

## 9. 改动面（预估）

| 文件 | 改动 |
| --- | --- |
| `live_sessions/registry.rs` | `record_native_session_id` 加权威位 + outcome；新增私有 `rebind_conversation`；注释改写 |
| `common/agent/title/*` | 新增 `survives_conversation_switch`（+ 单测） |
| `live_sessions/wiring/hooks.rs` | `authoritative` 算一次、传下去；`resolve_title` 注释补顺序契约 |
| `live_sessions/registry/tests.rs` | 6 条新用例 + 1 条改造 |
| `.trellis/spec/backend/{agent-chat-transports,live-sessions-state,session-title-domain}.md` | 「不进 wire / 不 bump」「first-writer-wins」的旧理由改写 |
| 模板 | **无改动**（四个 CLI 形态在换会话后的第一条上报都是权威事件，见 §3） |
