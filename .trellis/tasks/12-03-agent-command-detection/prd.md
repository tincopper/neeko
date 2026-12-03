# 手工在终端里敲 agent CLI 命令后必须识别为 agent 会话

## 现象（用户实测，2026-12-03）

用户原话：「当终端输入对应的 agent cli 命令时需要能过识别出来为 agent，这样左侧显示的会话
是 agent 的信息而不是终端的信息」。

复现：打开一个**纯 shell 终端** tab（不是从侧栏点 agent 图标开的那种），输入 `claude` 回车，
在里面干活。侧栏那一行始终是「终端」身份：

| # | 现象 | 可复现步骤 |
| --- | --- | --- |
| A | 图标是终端（`cli.svg`），不是 Claude 品牌图标 | 敲 `claude` 后看侧栏该行图标 |
| B | 行标题是**你敲的那行命令**（`claude`），不是这次会话的主题 | 同上；在里面问一个话题后标题仍是 `claude`（除非 hook 后来升级） |
| C | 点该行恢复不走 `--resume` | 关 tab 后点行：`live_session_resume_command` 因 `agent_id = None` 返回 `None`，只能新建一个裸终端 |
| D | 状态只能靠 2s 字节静默 + 前台进程组推断 | agent TUI 空闲时闪烁光标让静默窗口攒不满 ⇒ 状态乱跳 / 停在「运行中」 |

## 根因（已定位，非猜测）

`agent_id` 是**建 PTY 时由前端显式传入、登记后永不改变**的事实：

- `terminal/commands.rs::create_terminal_session(agent_id: Option<String>)` → `TerminalRegistration`
  → `wiring/pty.rs::register_terminal` → `SessionEntry.agent_id`；
- 纯 shell 的 `agent_id = None`（`is_plain_shell()` 为真），于是
  - 侧栏图标回落 `cli.svg`（`SessionListRow` 读 `session.agentId`）；
  - `Registry::report_terminal_input` 走「纯 shell：这一行就是标题」分支（B）；
  - `live_session_resume_command` 第一句就是 `entry.agent_id?`（C）；
  - 字节推断与前台探测**只对纯 shell 生效**（`bytes_carry_evidence` / `ForegroundEdge`），
    这是为 agent TUI 特意关掉的腿，对「纯 shell 里手动起的 agent」却全开着（D）。

即：**「这条终端跑的是哪个 agent」只在创建时被问过一次**，之后没有第二条入口。用户手敲
命令这条路（真实存在，且是很多人的默认用法）整条落在判据之外。

## 需求

- **R1 识别**：终端用户提交的一行如果**启动**了某个已注册 agent 的 CLI（首个 token 的
  basename 等于该 agent 的 `AgentConfig.command` 的 basename），该会话的 `agent_id` 必须升级
  为那个 agent。判定只发生在**提交那一刻**，且只对 `agent_id = None` 的终端会话生效。
- **R2 一次性且单向**：身份升级只能发生一次（`None → Some`）。升级后不再改判、不再回退。
- **R3 侧栏与 tab 都按 agent 展示**：侧栏行与 tab 前导图标都取**快照**的 `agentId`
  （品牌图标走现有 `AgentIcon` 通道）。纯 shell tab 建的时候 `data.agentId = null`，升级后
  tab 必须跟侧栏一起换图标 —— 同一个会话在两处长不同图标是用户直接看到的矛盾。
- **R4 标题只认 agent 自己的标题**：`agent_id` 升级后，终端字节流不再命名该行（既有
  「agent 终端不得用行文本命名」的裁决自动生效）。行标题只来自 agent 自己的来源：
  hook `topic`、conversation 缓存、用户改名。**不用敲的那行命令当标题**（用户明确选择）。
- **R5 状态证据腿同步静默**：升级后该会话的字节推断（`apply_activity` / `revoke_activity`）
  与前台进程组探测必须**停止发言** —— 否则复现「agent 答完一轮仍显示运行中」（agent TUI
  永远占着前台 + 光标闪烁）。升级瞬间已存在的 `Activity` 观察必须作废并重新仲裁。
- **R6 落盘**：升级后的 `agent_id` 进持久化行（`ResumeCursor.agent_id`），重启后恢复出来的
  行仍是 agent 会话，点行能 `--resume`。
- **R7 前端不新增判据**：前端不得新增「这行命令是不是 agent」的匹配（红线 17：不在前端造
  后端事实的副本）。前端唯一的变化是**读哪个字段**：tab 前导图标从 `data.agentId` 改为
  `session.agentId ?? data.agentId`（快照优先，快照缺席才回落建 tab 时的意图）。

## 非目标

- 不改「从侧栏点 agent 图标开 tab」的既有路径（那条路本来就显式带 `agent_id`）。
- 不改 `SessionKind` 词表：识别的结果是 `Terminal` 会话 + `agent_id`，**不是** `Chat`。
- 不识别「agent 已退出、shell 回到提示符」并回退身份（见 design §6 的取舍与理由）。
- 不给 codex 补上「手工启动也能收到 OSC 7501 自报」的能力（`status_channel` 在创建期定死，
  见 design §7）。
- 不解析 `npx` / `pnpm dlx` / 别名 / `$(...)` 这类间接启动（见 design §8 的边界）。
- 不修改 `title::admit` 的任何判据（R4 靠既有「agent 终端不得命名」实现）。

## 验收标准

- [ ] 纯 shell 里敲 `claude` 回车：侧栏该行图标变成 Claude 品牌图标（快照 `agentId` 变了）。
- [ ] 同一个 tab 的前导图标也换成 Claude（不是终端图标），且与侧栏一致。
- [ ] 同上，该行标题**不是** `claude`；等 hook 给出主题后标题变成主题。
- [ ] 同上，关 tab 后点该行 → 走 `--resume <native id>`（有 hook 上报过 native id 时）。
- [ ] 同上，agent 空闲 30 秒：状态不再由字节/前台探测改写（无 hook 时停在「未知」而不是
      「运行中」）。
- [ ] 已带 `agent_id` 的会话（agent tab / 团队会话）行为零变化：提交命令行不被当成
      agent 启动命令，也不改名。
- [ ] 重启后该行仍以 agent 身份恢复（图标 + `--resume` 可用）。
- [ ] 升级瞬间 `state` 仍等于 `arbitrate(observations, turn)`（`state_always_equals_the_arbitrated_result`
      扩展用例保持绿）。
- [ ] 纯 shell 敲 `ls` / `git status` / `npm test`：身份**不变**（仍 `agent_id = None`，
      行文本仍可当标题）。

## 已知取舍（有意为之，不是漏写）

1. **无 hook 的 agent（gemini / grok / reasonix）手工启动后，该行不会出现在侧栏。**
   `isListedSession` 要求「用户用过 + 有真标题」，而占位标签不算标题。这与从侧栏打开这些
   agent 的 tab 的既有行为**一致**（它们的行也只停在占位标签）。若日后要改，正确做法是让
   启动命令那一行命名（一个分支的事），不是放宽 `isListedSession`。
   同一条理由的延伸（实施时补）：升级时**已有的 `Prompt` 标题会被清掉**（先敲 `ls` 再敲
   `claude` 的行不能继续叫 `ls`，见 `title::survives_agent_promotion`），`User` / `Native` 保留。
2. **身份是粘性的**：`claude` 退出后回到 shell 继续用这个 tab，行仍是 Claude 身份，
   shell 的状态推断（前台进程组 / 字节静默）不再为该行工作。要回到纯 shell 语义就新开一个
   终端。理由见 design §6（回退需要可靠的「agent 进程已退出」事实，我们没有）。
3. **误判**：命令行匹配是**字面**判据。`codex --version`、把某个自定义 agent 的 command 设成
   `sh` 这类配置都会误判。代价是「这一行的身份错了」，用户可改名或新开终端；不影响进程。
