# agent 内换会话（/new）后侧栏会话行必须跟着换

## 现象（用户实测，2026-12-02）

侧栏一行的**身份**是 neeko 自己的 `session_id`（PTY 级，随进程树继承，一个终端一个），
它的**内容**是 CLI 自己的会话（`native_session_id`）。在 agent 里执行 `new` / `/new`
之后 CLI 换了会话，但侧栏那一行仍然代表**旧**会话：

| # | 现象 | 用户原话 | 可复现步骤 |
| --- | --- | --- | --- |
| A | 点行恢复打开的是**旧对话** | 「其还是之前旧的会话」 | 在 agent 里 `/new` → 关掉该 tab → 点侧栏那一行 → 恢复出来的是换会话之前的对话 |
| B | 行**标题**不跟着换 | 「使用 new 开启新会话时标题不会跟着换」 | `/new` 后在 CLI 里问一个完全不同主题的问题，侧栏仍显示旧主题 |

B 还有一档待定形态（见「待确认」）。

## 根因（已定位，非猜测）

三条腿，各自都是**写死的判据**，不是漏写分支：

1. **原生 id first-writer-wins** —— `Registry::record_native_session_id`
   （`live_sessions/registry.rs`，`if entry.native_session_id.is_some() { return false; }`）。
   `live_session_resume_command` 读的就是这个字段，于是 `--resume <旧 id>` ⇒ 现象 A。
2. **标题的「只命名一次」闸门** —— `wiring/hooks.rs::resolve_title`：
   `source == Prompt && already_named ⇒ 丢弃`。claude / codebuddy / qoder 的主题**只能**来自
   `UserPromptSubmit` 的 `prompt` 字段（`targets/entries.rs` 唯一的主题来源），因此这三个
   CLI 里换会话后标题**永远不会**换 ⇒ 现象 B 的硬版本。
3. **换会话这个事实没人上报** —— 模板侧 `session_start`（pi）只重置花名册、不上报；
   opencode 的 `session.execution.started` 只写本地缓存、不上报。注册表因此只能在
   下一轮 turn 事件里被动发现「id 变了」，而那条路径又被第 1 条挡住。

## 需求

- **R1 身份跟上**：同一 PTY 内 CLI 换会话后，该行记录的原生 id 必须换成新会话的 id，
  且**落盘**（重启后点行恢复的目标同样要是新会话）。
- **R2 标题跟上**：换会话后，新会话的主题必须能被写进该行；旧会话的主题不得继续冒充新会话。
- **R3 用户改名不丢**：用户手动改的名字（`TitleSource::User`）是最高档，自动来源永不覆盖 ——
  换会话属于自动来源，不得覆盖它。
- **R4 身份不串行**：换会话的判定必须只认**语义权威事件**（turn 边界 / 审批 / 失败），
  纯信息事件（只带标题的）不得改写身份。子 agent 的上报（如果某 CLI 挡不住）不得把父行的
  身份永久带走。
- **R5 不刷无谓快照**：原生 id 只在「真的换了会话」时写；同一会话重复上报仍是零成本 no-op。
  只改 id（用户改名保持不变的情况）**不 bump 版本** —— 那个字段不进 wire 契约。
- **R6 无前端改动**：标题与识别都走既有快照通道；前端不得新增「换会话」的判据（红线 17 的
  反面：前端不镜像后端事实）。

## 非目标

- 不改「关 tab = 标 Stopped、行留着当恢复入口」的既有语义。
- 不改 `dedupe_restorable` 的跨重启去重规则。
- 不为「换会话」新增 CLI hook 事件（见 design「替代方案 B」，本任务先不做）。
- 不动团队域按 `(agentId, nativeSessionId)` 的成员标记（它自动受益，不另改判据）。
- 不改 `--resume` 的命令拼装（`agentCommand.ts` / `resume_command_for_native`）。

## 验收标准

- [ ] `/new` 后关 tab 再点行恢复，打开的是**新**会话（现象 A 消失）。
- [ ] `/new` 后用新主题跑一轮，侧栏标题变成新会话的名字（现象 B 消失，四个 CLI 形态都覆盖：
      claude 兼容面 `prompt` / pi·omp·opencode 的 `native` 主题）。
- [ ] 先手动改名再 `/new`：手动名字仍在（R3）。
- [ ] 同一会话连续多轮 hook 上报：原生 id 不重写、版本号不涨（R5，既有用例保持绿）。
- [ ] 注册表单测覆盖「换会话 / 同 id / 未知会话 / 信息事件不得换」四种情形。
- [ ] `.trellis/spec/backend/{agent-chat-transports,session-title-domain}.md` 里
      「first-writer-wins」的旧理由已改写为当前判据（文档与代码不得互斥）。

## 待确认（阻塞 design 定稿的一条）

现象 B 的第二档：「或者新标题的会话名不是会话列表手动设置的标题名」。

两种读法导致**相反**的 R3：

- **读法 1（User 优先，本 PRD 采用的默认）**：换会话后，新会话的名字不得覆盖用户手动改的名字；
  若当前显示的不是手动名字，那就是 User 来源没保住（另一条缺陷）。
- **读法 2（会话名优先）**：用户希望换会话后**显示新会话的名字**，即使手动改过 ——
  即 `User` 只对「旧会话」生效，换会话即作废。

需要用户确认；design 里两条都写了判据差异与代价，实现按确认后的那条走。

## 备注

- 触发本次排查的直接线索：`registry.rs` 的注释「只写一次：CLI 的同一条会话后续 hook 上报里
  native id 不会变」—— 这个前提对 `new` 不成立，注释把「同一条会话」当成了「同一个终端」。
