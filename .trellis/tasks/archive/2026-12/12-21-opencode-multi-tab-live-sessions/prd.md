# opencode 2.x 多 tab 会话列表兼容

## Goal

让 Neeko 的左侧 live session 列表正确承载 opencode 2.x 的多 tab 形态：一个 opencode 进程（一个 Neeko PTY）只显示一条会话行，行状态聚合所有 tab，行标题跟随用户当前查看的 tab；同时修复共享 service 导致的 hook 归属缺失，补齐 `session.viewed` / `session.renamed` / `session.deleted` 事件。

## Background

- opencode 2.x TUI 支持多 session tab：每个 tab 是一个独立 session，`Ctrl+Tab` / `Ctrl+Shift+Tab` 切换，`Ctrl+X W` 关闭，`Ctrl+Shift+T` 重开；tab 可并行执行（官方 TUI 文档）。
- 现有 live session 模型是「一个 PTY = 一个 native session」：`SessionEntry.native_session_id` 单值，`record_native_session_id` 对所有权威事件都会 rebind。多 tab 时后台 tab 的 `turn_completed` 会把同一行的标题/native id 抢走，导致串台。
- opencode TUI 默认连接后台共享 service（`opencode serve --service`），插件在 service 进程运行，读不到 PTY 注入的 `NEEKO_SESSION_ID`；hook 上报因缺少 hint 被 `wiring/hooks.rs::attributed_session` 丢弃，会话没有标题、不出现在侧栏。
- 插件目前只订阅 `session.created` / `session.deleted`（仅本地清理）/ `session.execution.started`（仅 track）/ `session.execution.succeeded` / `permission.asked`，未订阅 `session.viewed` / `session.renamed`，因此无法感知当前 tab 和标题后到。

## Requirements

### R1 单行聚合

一个 opencode 进程（一个 Neeko PTY）在左侧列表只显示一条会话行。子会话（tab）是行内状态，不单独出行。

### R2 状态聚合

行级状态由该 PTY 下所有 tab 的状态聚合：`awaitingApproval > running > failed > ready > unverified`；所有 tab 都是终态时行才是 `stopped`。纯 shell / chat 会话保持现有 evidence 行为。

### R3 标题跟随

行级标题优先级：

1. 用户改名（`TitleSource::User`，永不被覆盖）；
2. 当前查看 tab 的真标题（`Native` / `Prompt`）；
3. 当前 tab 无真标题时，保留该行上一个真标题（不闪、不消失）；
4. 从未有真标题 → `Placeholder`（侧栏不列出）。

### R4 当前 tab

由 `session.viewed`（已读回执）与 `turn_started`（用户在 tab 内发送消息）共同驱动设置 active tab；
后台 tab 的 `turn_completed` / 审批 / 失败 / `renamed` 不改 active（不抢标题）。
**实测限制（opencode 2.1.4，见 `research/opencode-multitab-spike.md`）**：切换到「已读」tab 仅查看历史消息时
opencode 不广播任何事件，active 保持上一个交互 tab；用户在该 tab 发送消息（`turn_started`）、该 tab 完成
（`session.viewed`）或切到有未读完成的后台 tab（`session.viewed`）时自动纠正。旧版 opencode 无 `session.viewed`
时 `turn_started` 仍能驱动 active。

### R5 归属

Neeko 启动的 opencode 必须能精确归属（优先 `--standalone` 私有 server 继承 PTY env）。手敲场景按 spike 结论选择：shell 包装（推荐）或受控 cwd 兜底（有共享 service 多客户端串台风险，需可配置 + 审计日志）。

### R6 标题后到

订阅 `session.renamed`，事件驱动补报标题；不依赖延迟重试。

### R7 生命周期

- `session.deleted` → 删除对应 tab；active 失效时切到最近活动的 tab；无 tab 时行回退 placeholder。
- PTY 退出 → 清理该行全部 tab。
- 关闭 tab 不等于删除 session：tab 关闭后子状态保留（无新事件），不主动清理。

### R8 兼容

- 纯 shell 终端与 chat 会话行为逐字不变（现有测试全绿）。
- 旧版 opencode 没有新事件：不报错、不阻塞，退化为现有行为。
- 前端 `isListedSession` 不改。

### R9 持久化

`session_cursors` 仍单行：存 active tab 的 `native_session_id`、行级展示 `title/title_source/state`。子会话集合不持久化（opencode TUI 退出后 tab 状态本就丢失）。

## Non-goals

- 第一阶段不把多个 tab 显示为多行。
- 第一阶段不做从侧栏自动切换 opencode tab（依赖 experimental API，需单独 spike 验证）。
- 不放宽 `isListedSession` 去显示 placeholder 行（会引入 `/model` 等 TUI 面板输入产生的垃圾行）。

## Acceptance Criteria

- [x] AC1 在 Neeko 终端跑 opencode（standalone 或已归属路径）对话一轮后，左侧出现一条会话行，标题正确。
  （真机 + 自动化证据见 `acceptance.md`；模型成功完成分支受 Big Pickle 免费额度限制，按 §4 以契约测试 + T1 探针证据补齐）
- [x] AC2 同一进程内开多个 tab 并切换，侧栏仍只有一条行，标题跟随当前 tab。
  可观测验收路径：① 在另一 tab 发送消息（`turn_started`）；② 切到有未读完成的后台 tab 或当前 tab 完成（`session.viewed`）。
  纯切到已读 tab 查看历史消息时 opencode 无事件（见 R4 实测限制），不作为必测断言。
  （真机采集 `turn_started` / `session_viewed` 与单行聚合测试，见 `acceptance.md` §3）
- [x] AC3 后台 tab 完成一轮不抢标题；行状态按 R2 聚合。
  （`background_tab_completion_does_not_steal_title_or_active` 等 + 聚合纯函数矩阵，见 `acceptance.md` §3/§4）
- [x] AC4 `session.renamed` 到达后，当前 tab 的行标题更新。
  （真机手动改名 `ManualTitle` → `session_renamed`，见 `acceptance.md` §2/§3）
- [x] AC5 `session.deleted` 清理 tab；active 失效切到最近活动 tab；无 tab 时行回退 placeholder 不再列出（已由用户改名的行按 R3 保留）。
  （真机采集两条 `session_deleted` + 后端继任/重置投影测试，见 `acceptance.md` §2–§3）
- [x] AC6 纯 shell / chat 现有测试全绿，行为不变。
  （`live_sessions` 265 passed、前端与 `view.rs` 零改动，见 `acceptance.md` §3）
- [x] AC7 归属歧义（同 cwd 多终端）不误绑：丢弃并打审计日志。
  （**N/A**：Q4 已确认只做 A，未实现 B cwd 兜底，无歧义绑定分支；手敲无 hint 被丢弃不误绑，见 `acceptance.md` §3）
- [x] AC8 旧版 opencode 无新事件时不报错、不阻塞，退化为现有行为。
  （`agent::manager` 探测退化测试 + fail-open 死端点真机验证，见 `acceptance.md` §3）

## Constraints

- 根 AGENTS.md 红线：命令层极薄、IPC ≤2MB、Event 名常量化、平台代码规范化、测试夹具平台无关。
- 插件 fail-open：每次上报 800ms 超时、异常吞掉、不阻塞 opencode。
- TDD：先写失败测试，再实现；纯函数 100%，registry 核心路径，模板契约锚点。
- 不修改 `src/shared/selectors/liveSessionSelectors.ts` 的 `isListedSession`。

## Open Questions

> 阶段 0（T1）已在 opencode 2.1.4 隔离环境实测完成，详见 `research/opencode-multitab-spike.md`。

- ✅ Q1 `opencode --standalone` 下插件能读到 `NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID`（私有 server 继承 PTY env）。
- ⚠️ Q2 切 tab 不广播 `session.viewed`：它只在「当前 tab 有未读 idle」时由 TUI 调 `session.view` 触发（已读回执），
  载荷 `{sessionID, idle}` 无 title；切到有未读完成的后台 tab 会触发，切到已读 tab 无任何事件（见 R4 限制）。
- ✅ Q3 `session.renamed` 载荷 `{sessionID, title}`（自动命名 + 手动改名均触发）；`session.deleted` 载荷 `{sessionID}`；
  关闭 tab 不触发任何事件。
- ✅ Q4 手敲场景归属（已确定）：只做 A（`--standalone` 注入 + 版本探测），手敲 `opencode` 记为已知限制（用户可手敲 `opencode --standalone` 自行获得归属）；S/B 不在本任务做。
- ❌ Q5 `POST /api/session/{id}/view` 仅标记 viewed，不能切 tab；TUI 导航走本地路由 / `tui.session.select`（后续再验）。
