# Neeko 改名写回 pi：用户手改的会话名必须落到 CLI 自己的会话名

## 现象（用户实测，2026-12-02）

用户在 Neeko 侧栏给会话改名（`rename_live_session` → `TitleSource::User`），侧栏行与 tab 标题都变了，
但 **pi 自己的会话名没变**：pi 的 session selector、`pi.getSessionName()`、以及任何在 pi 内部显示
会话名的位置，仍是旧值（或旧的"首条消息"）。

根因是**能力边界**，不是 bug：Neeko 的改名只写本应用注册表（`agent_sessions.db` + 内存），
从不写回 CLI。CLI 自己的会话名走另一条通道（pi 的 `sessionManager` / `/name`），Neeko 目前只读它。

## 需求

- **R1 写回只认用户改名**：只有 `TitleSource::User`（用户在本应用显式改名）才写回 CLI。
  `Prompt` / `Native` / `Placeholder` 一律不写 —— 自动推断绝不去改 CLI 的名字，否则
  「在 Neeko 里看到的推断」会变成「CLI 里的事实」。
- **R2 幂等、无新状态**：名字的唯一事实仍是注册表；模板侧用 `getSessionName() !== name` 判断，
  不引入 ack 协议、不新增持久化字段。同一名字重复写回是零成本 no-op。
- **R3 能力检测，不可用即静默**：旧版 pi / 无该 API 的环境（claude 系、codex）必须**什么都不做**，
  且写回失败绝不能影响 hook 上报本身（fail-open：CLI 的会话名是装饰，上报是功能）。
- **R4 通道复用、依赖方向不变**：复用 hooks 上报的 HTTP 组与鉴权门；`agent::hooks` 不得认识
  `live_sessions`（`HookSink` 是 push，本任务加的是它的 pull 对偶，由组合根注入闭包）。
- **R5 时效诚实**：写回发生在**下一个回合边界**（`agent_start` / 回合结束 / `session_start`），
  即"用户下一次发消息时立即生效"。不做轮询，不往 PTY 里打字。
- **R6 pi 与 omp 对称**：两个模板是同 API 的派生变体，必须同时具备这条腿（"一个补了一个没补"
  是本仓记录过的最容易发生的缺口形态），且各有一条独立判据。

## 非目标

- 不做 claude-code / codebuddy / qoder / codex 的写回：它们的 hook 是**子进程 shim**
  （`neeko-report.mjs`），进程里没有 CLI API，这几家也没有改名接口。
- 不做 opencode 的写回：它的插件 API 是否有 `session.update`（改名）未验证 —— 验证后另开任务。
- 不改现有 `POST /hook/{source}` 的「恒 204」契约（那会让 ingest handler 需要一个返回值，
  等于把 live_sessions 拖进投递链）。
- 不做实时（PTY 注入 `/name`）：它会把写回变成"用户输入"、被忙碌的 agent 吞掉，
  还会污染 `has_user_input` / 标题推断的输入面。

## 验收标准

- [x] 侧栏改名 → 用户下一次发消息（回合开始）→ pi 的会话名变成新名字（`pi.getSessionName()` 可见）。
- [x] 未改名（`Prompt` / `Native` 标题）→ pi 的会话名**不被** Neeko 触碰（R1）。
- [x] 手工重复改名 / 连续多个回合 → 不会每回合重复设置同一个名字（R2）。
- [x] 旧版 pi（无 `pi.setSessionName`）→ 全部静默，上报照常（R3，含一条能力检测判据）。
- [x] 端点：有 `User` 标题 ⇒ `{"name": "..."}`；无 / 未知会话 / 非 `User` ⇒ `{"name": null}`。
- [x] 端点受既有 token 门保护（不带 token 一律拒绝，与 `POST /hook/{source}` 同口径）。
- [x] `neeko-pi-status.ts` 与 `neeko-omp-status.ts` 各有一条锚点用例（互不代偿）。
- [x] spec 记录：写回通道、能力表（哪些 CLI 能写回）、以及"仅 User 来源"的判据。

## 备注

**真机验收（2026-12-02）**：pi 实测通过 —— 侧栏改名 → 下一回合开始时 pi 的会话名变成新名字（用户确认「改动生效了」）。

- 用户当前使用的 agent：**pi**（`/new` 是 pi 的斜杠命令，现象 A/B 的复现也来自 pi）。
- 相关任务：`12-02-live-session-new-conversation`（读侧：`/new` 后行的身份改绑）。本任务是**写侧**：
  名字从 Neeko 流向 CLI。两者共享同一个前提 —— 用户手改的名字属于**行**（那个终端）。
