# 设计：`agent_id` 是**行**可以学会的事实，不是创建期的只读属性

## 0. 为什么识别必须在后端

「这行命令启动的是哪个 agent」的判据是 `AgentConfig.command`（内置 + 用户自定义 agent 都在
`AgentManager` 里）。把它搬到前端意味着在前端复制一份 agent 命令表（红线 17：禁止影子副本），
并且会出现「前端认出来了、后端快照仍是终端」的分裂状态 —— 而快照是侧栏的唯一来源。

所以链路是：**用户提交行 → 命令层派发 → 注册表裁决 → 快照**。前端不新增任何判据（R7）。

前端的**唯一**改动是把「读哪个字段」改对：tab 前导图标从 `tab.data.agentId` 改成
`session.agentId ?? tab.data.agentId`（快照优先）—— 它本来就已经在读快照的状态点
（`TabItemLeading` 的 `session.state`），图标却还在读建 tab 时的意图。同一个会话在两个投影
（侧栏行 / tab）上必须是同一个图标。

## 1. 事实分层：`agent_id` 属于「行」，本任务让行学会自己是谁

`12-02` 定下的两层身份（`live-sessions-state.md` §13）：

```
行（row）              = neeko session_id         — PTY 级，一个终端一个，稳定
  └─ 会话（conversation）= native_session_id      — CLI 级，可以换（/new）
```

`agent_id` 是**行**的字段。今天它只在 `create_terminal_session` 那一处被写入，之后不可变；
本任务把它变成「**可被行自己发现一次**」：`None → Some(id)`，单向。

它与 `12-02` 的「改绑」是**两件不同的事**，别混：

| | `12-02` 换会话 | 本任务身份升级 |
| --- | --- | --- |
| 改的字段 | `native_session_id` / 标题 / 轮次坐标（**会话**层） | `agent_id`（**行**层） |
| 触发 | 权威 hook 事件（`new` / `/new`） | 用户提交一行**启动 agent 的命令** |
| 方向 | 可多次（每次换会话都改） | 一次（`None → Some`，之后不动） |

## 2. 三个落点（一个判据一个地方）

| # | 判据 | 落点 | 形式 |
| --- | --- | --- | --- |
| C1 | 「这一行启动的是哪个 agent」是 **agent 域**的事实 | `agent::manager::AgentManager::resolve_command(&self, line) -> Option<&str>` | 纯函数式查找，无 IO，直测 |
| C2 | 「身份升不升」是 **live_sessions 域**的裁决（红线 6） | `Registry::promote_agent_identity` + `Registry::report_terminal_input` | 一次原子转移（改字段 + 清陈旧观察 + 重新仲裁 + 落盘 + bump） |
| C3 | 「升级后哪些来源还能说话」是 **证据模型**的规则 | `Registry::apply_activity` / `revoke_activity` 的守卫；watcher 每拍读一次注册表 | 生产者不变，注册表拒收 |

### 2.1 端口（依赖倒置，与 `with_history` 同形）

```rust
// live_sessions/registry.rs（或同级 ports 文件）
pub trait AgentCommandResolver: Send + Sync {
    /// 这一行启动的是哪个 agent（`None` = 不是 agent 启动命令）。
    fn resolve(&self, line: &str) -> Option<String>;
}
```

- `Registry::new(store)` 默认装 `NoopAgentCommandResolver`（恒 `None`）—— 既有 200+ 个
  注册表单测**零改动、零行为变化**；
- 组合根 `Registry::with_agent_commands(Arc<dyn AgentCommandResolver>)` 注入生产实现；
- 生产实现是**组合根适配** `app::AgentManagerResolver`（持 `Arc<Mutex<AgentManager>>`，
  `resolve` 里 `lock()` 一次 + 调 C1）。**它不住 `agent/manager.rs`**：判据（`resolve_command`）
  属于 agent 域，裁决属于 live_sessions 域，**接线属于组合根** —— 与 `app::RegistryMemberSessions`
  同一条理由（让任何一侧实现对方的端口都会把两个域焊在一起）。

**调用顺序是契约**：`resolve` 必须在**取注册表锁之前**调用（端口内部会锁 `agent_manager`）。
`Registry::report_terminal_input` 因此是「先解析 → 再进锁」，绝不在 `mutate` 闭包里调端口
（那会把两把锁嵌套起来，给未来留一个死锁形状）。

### 2.2 命令层（红线 6：只派发）

`live_sessions/commands.rs::report_live_session_activity` **一字不改** —— 识别发生在
`Registry::report_terminal_input` 里，命令层没有第二个参数、也没有第二张表。

## 3. 数据流

```
用户敲 `claude` + Enter
  → 前端 inputTitle 的 createUserInputActivityReporter（既有，未改）
  → invoke report_live_session_activity(sessionId, "claude")
  → Registry::report_terminal_input(id, "claude")
      ① resolver.resolve("claude") ──────────────→ Some("claude-code")   ← 锁外
      ② promote_agent_identity(id, "claude-code")                        ← 一次原子转移
            · 会话未知 / 已是 agent / 已终止 ⇒ false（什么都不写）
            · 否则：agent_id = Some、删掉本轮的 Activity 观察、重新仲裁 state、
                    更新时间戳 ⇒ (changed = true, persist = true)
      ③ 标题裁决（既有规则）：entry.agent_id 已是 Some ⇒ 这一行**不是**标题
      ④ report_user_input(id, "")：置 has_user_input、turn += 1、清观察
  → 真变化才 emit 一次（侧栏重拉快照：图标 + 占位标签 + agent 标题通道）
```

②③ 的**顺序是契约**：反过来的话这一行会先以 `Prompt` 命名成 `claude`，而 `Prompt` 是
单调升级的最低真标题档，之后 hook 的 `Native` 能覆盖它 —— 但用户在无 hook 的 agent 上
会永久看到标题 `claude`（正是 R4 要消灭的）。所以「先升级身份，再裁决标题」。

## 4. 状态证据腿：升级后必须停止发言

这是本任务最容易漏的一半。`live-sessions-state.md` §12 的结论是**按会话形态**而不是按窗口
决定字节活动有没有信息量：

| 来源 | 纯 shell | agent TUI |
| --- | --- | --- |
| 字节活动（`apply_activity` / `revoke_activity`） | 有信息 | 无信息（光标闪烁持续输出） |
| 前台进程组（`ForegroundEdge`） | 有信息 | 无信息（CLI 永远占着前台） |

今天这两条腿的开关是 `LiveTerminal::is_plain_shell()`，在建线程那一刻定死。身份升级发生在
之后，所以必须让判据**可动态读到**：

| 腿 | 落点 | 做法 |
| --- | --- | --- |
| 字节活动 | `Registry::apply_activity` / `revoke_activity` | 闭包开头 `if entry.agent_id.is_some() { return false }` —— 生产者照旧每拍调用，**注册表拒收**（一次锁内判断，零额外成本） |
| 前台探测 | `terminal/services.rs::spawn_watcher_thread` 的 `foreground.tick(...)` | `ForegroundEdge::tick` 增加一个 `enabled: bool` 入参，watcher 每拍算 `live.is_plain_shell() && !registry.session_has_agent(&id)`；`false` ⇒ **不调用**探测函数（`tcgetpgrp` 一次都不发） |

`Registry::session_has_agent(&id) -> bool` 是新增的**廉价读**（锁内 `HashMap` 查一次，
不 clone `SessionEntry`）—— 不能用 `entry()`，那会每拍克隆一个 `observations` 向量。

**为什么守卫放注册表而不是生产者**：生产者（reader / io 线程、watcher）不知道身份什么时候变，
也不该为它加锁；而「一个来源只允许在它真的携带信息的地方发言」本来就是仲裁层的规则
（§12 的原话）。放注册表的代价是每拍一次空调用，收益是**只有一处**判据。

**升级瞬间的陈旧观察必须作废**：升级前纯 shell 的字节推断可能刚写下
`{Running, Activity, turn=N}`。身份升级后它再也不会被 `revoke_activity` 删掉（那条路已被守卫
拦住）—— 留着就是一条**永远没人能推翻的 Running**。所以 ② 里必须
`observations.retain(|o| o.source != Source::Activity)` + 重新仲裁（`state` 不变量的第三个
执行点，前两个是 `mark_entry_user_activity` 与 `revoke_activity`；spec 要补这一条）。

## 5. 标题：只认 agent 自己的标题（用户决定）
R4 不需要新判据：`report_terminal_input` 现有的分支就是它 ——

```rust
let title = match entry.agent_id { None => line, Some(_) => "" };
```

身份升级后 `agent_id` 已是 `Some`，这一行自然**不命名**，标题只能来自 hook `topic` /
conversation 缓存 / 用户改名。

**后果（PRD「已知取舍」第 1 条）**：`isListedSession = hasUserInput && isNamedSession`，
占位标签不算名字 ⇒ 升级那一刻行不会进侧栏，要等 agent 自己的标题。对无 hook 的
gemini / grok / reasonix 意味着**不会出现**，与从侧栏开这些 agent 的 tab 一致。

**为什么不顺手用 agent 名当标题**：那是「客户端生成标题」——`session-title-domain.md` 的
红线是客户端只做「拒绝」，不做「生成」。真要给无 hook 的 agent 一条出路，正确做法是
「让**启动命令那一行**命名」（一个分支，已记录为后续选项），不是在这里编。

## 6. 身份是粘性的（不回退）

`claude` 退出、shell 回到提示符后，行的 `agent_id` 仍是 `claude-code`。为什么不回退：

| 方案 | 为什么不行 |
| --- | --- |
| 前台进程组说「前台又是 shell 了」⇒ 回退 | 前台不是 shell ≠ agent 进程已退出（`claude &` / 后台子进程）。而且回退后字节推断立刻复活，下一次 agent 在跑时又回到 §12 的闪烁 bug —— **来回翻** |
| 等 hook 说「会话结束」 | 没有这种事件；`turn_completed` 是**回合**结束，不是进程退出 |
| 跟踪子进程树 | 跨平台（ConPTY / WSL / SSH）不可行，且这是另一个量级的工作 |

粘性的语义是「**这个终端是用来跑 Claude 的**」，与用户心智一致；代价是它不再是纯 shell
（状态推断不再为该行工作）。要回到纯 shell 语义就新开一个终端 —— 这也是既有 agent tab 的
语义。**不引入第三种身份状态**（`kind` 词表不动：它仍是 `Terminal`）。

## 7. 已知缺口（记录在案，本任务不做）

1. **codex 的 OSC 7501 自报拿不到**：`OutputActivity::new(channel, …)` 的 `channel` 来自
   `cli_status::channel_for(agent_id)`，在 PTY 创建期定死（`terminal/services.rs` /
   `remote.rs`）。手工启动的 codex 升级后仍是 `channel = None` ⇒ 只剩 hook 腿。
   修法需要把 `StatusMailbox` 变成「创建后可变」或让 `observe` 查注册表 —— 与
   「`observe` 不变」的既有约定冲突，另开任务。
2. **终端历史继续录制**：`HistoryPlan` 在 `router::create_session` 决定，纯 shell 会话
   升级后仍会把 agent TUI 的整屏重绘写进历史日志（恢复时回放的是垃圾帧）。这是**既有**
   行为（今天在纯 shell 里手动跑 agent 就已经这样），不是本任务引入的回归；要修需要给
   `Recorder` 一个运行期开关。
3. **不识别间接启动**：`npx claude` / `pnpm dlx claude` / shell 别名 / 函数包装。
   首个 token 的 basename 必须命中 `AgentConfig.command` 的 basename。

## 8. 替代方案（为何不选）

| 方案 | 结论 |
| --- | --- |
| 前端匹配（`agentStore.agents` 里有 `command`） | 红线 17：影子副本；且后端快照仍是终端，需要新 IPC 命令回写 → 又多一条真相源 |
| 用 hook 的 `source`（`/hook/{source}`）反推 agent | **更权威但覆盖面不足**：只对装了 hook 的 CLI 有效，且要求用户先发一条消息；用户的要求是「敲命令那一刻」。可作将来的**补充**信号，不作为唯一判据 |
| 前台进程名（`tcgetpgrp` + 进程表） | 能覆盖 `npx claude`，但 Windows / WSL / SSH 全要各自实现（红线 10 的量级），且「进程名 = 哪个 agent」仍需一张映射表 —— 收益不抵成本 |
| 把 `SessionKind` 新增 `AgentTerminal` | 词表扩张会牵动状态机 / 视图 / 落库三处，而 `agent_id: Option` 已经能表达这件事 |

## 9. 失败与误判矩阵

| 场景 | 期望 | 风险 |
| --- | --- | --- |
| 行是 `ls` / `git status` / 空回车 | 身份不变，行文本仍可当标题 | 误判 ⇒ 身份错、该行后续不再被命名 |
| 行是 `claude --version` | 会被判成 claude（字面判据） | 已记录在 PRD 取舍 3 |
| 会话已是 agent（tab / 团队） | `promote_*` 直接 `false`，零写入 | 若允许覆盖 ⇒ 团队会话的 agent 身份被用户输入改写 |
| 会话已终止（`Stopped` 行） | `promote_*` 返回 `false`（与 `report_user_input` 同一条短路） | 恢复行被敲一行就"复活"成另一身份 |
| 升级与 hook 上报并发 | 两把锁不嵌套（§2.1 的顺序契约） | 若在 `mutate` 里调端口 ⇒ 锁序不确定 |
| 同一行重复提交同一命令 | `agent_id.is_some()` ⇒ `promote_*` 零写入 | 若每次重新判定 ⇒ 版本号抖动、侧栏闪 |
| 未知会话 | 不建条目（既有 `finish` 语义） | 为未知会话建行 ⇒ 幽灵行 |
