# 修复 NEEKO_SESSION_ID env 泄漏导致跨项目 agent-chat hook 归属污染终端会话

## Goal

从第一性原理消除「Neeko 的会话身份通过进程环境变量被跨边界继承」这一类缺陷：任何子进程默认都拿不到
Neeko 会话身份；只有「专属某一会话的进程子树根」在 spawn 边界显式绑定该会话身份。由此修复从 Neeko
终端启动应用后，其他项目的 agent-chat hook 报错归属到启动终端（neeko 侧栏出现无关会话标题）的问题。

## Background（已证实的事实）

- `terminal/manager.rs` 给 PTY 子进程注入 `NEEKO_SESSION_ID=<pty session id>`；hook 模板读这个 env
  上报 `hints.neeko_session_id`，后端 `live_sessions/wiring/hooks.rs` **只认**该 hint 做精确归因。
- Neeko 应用自身从某个 Neeko 终端（例如 dev 的 `pnpm tauri dev` 任务终端）启动时会继承该终端的
  `NEEKO_SESSION_ID`；随后 chat adapter 通过 `exec::spawn` 拉起的 pi 子进程也继承同一个值
  （`chat_env()` 未覆写它）。pi 全局扩展据此把别的项目 agent-chat 的标题/状态写到启动终端的
  live-session 条目上，该终端行因而出现在 neeko 项目的左侧列表里。
- 同族风险：`NEEKO_PROJECT_ID` / `NEEKO_TEAM_*` / `NEEKO_TEAM_TOKEN` 也可能被启动终端“传”进应用并
  继续传给所有后代。

## Requirements

### R1 · 默认隔离（Sterile baseline）

任何由应用发起的子进程 spawn 都不得隐式继承 Neeko 身份环境变量。默认基线是「没有任何 Neeko 身份」；
身份必须由 spawn 边界显式写入。

覆盖执行出口：统一执行层（local / WSL 的 `Command` spawn）、PTY 创建（local / WSL 的
`CommandBuilder`）；SSH 远端本来靠 shell `export`，同步检查其 host 侧 spawn。

### R2 · 会话边界显式绑定

只有「专属某一会话的进程子树根」允许写入该会话的身份：

- PTY 会话：继续由终端创建点写入 `NEEKO_SESSION_ID=<该终端 session id>`（local / WSL / SSH 三端一致）。
- 每会话独占的 chat agent 进程（`pi_rpc` / `acp` / `deepseek-jsonl`）：写入
  `NEEKO_SESSION_ID=<该 chat session id>`；优先级高于用户配置的 chat env，用户配置不能改写它。
- 进程级共享的 `opencode serve`（`OnceCell` 单例、服务全部会话）：**不写**任何单会话 id；靠 R1 的
  默认隔离保证它不带脏身份。

### R3 · 身份键单一来源

所有 Neeko 会话身份环境变量名收敛到低层单一常量模块（供 common / terminal / agent / 模板测试共用），
现有对外常量路径（`live_sessions::SESSION_ID_ENV`、`agent::team::identity::env::TEAM_*`）通过 re-export
保持稳定。禁止各调用点手写字面量。

键集合：`NEEKO_SESSION_ID`、`NEEKO_PROJECT_ID`、`NEEKO_TEAM_ID`、`NEEKO_TEAM_MEMBER_ID`、
`NEEKO_TEAM_SHARE_DIR`、`NEEKO_TEAM_TOKEN`。

### R4 · 不变的行为

- 终端（含团队成员的 PTY）已注入的 `NEEKO_SESSION_ID` / 团队 env 照旧生效（团队成员由调用方
  `extra_env` 显式提供，清洗在显式写入之前）。
- 用户配置的 chat env / terminal extra_env 中除身份键外的变量照旧传递。
- hook 上报链路、`EnvHints` 形状、事件名、tauri 命令清单均不变。
- 不修改 `NEEKO_PROJECT_ID` 的现状（模板读取但当前无生产者）：本任务只把它纳入默认清洗集合，
  不在本任务新增生产者（另立任务决策是否注入或从模板移除）。

### R5 · 非目标

- 不清理历史已污染的行（`agent_sessions.db` 中旧终端标题）；用户可手动删除该行。
- 不在应用启动时调用 `std::env::remove_var` 修改自身进程全局环境（线程不安全、违反仓库既有
  「拒绝进程级 env 写入」约束）。
- 不在 hook 服务端增加 cwd/标题启发式校验来“猜”归属（会掩盖 spawn 边界的缺陷，且 cwd 合法可漂移）。
- 不改动 hook 模板的协议字段。

## Acceptance Criteria

- [x] 身份键常量收敛到单一低层模块，原公开路径 re-export 不变；模板一致性测试通过。
- [x] 统一执行层 spawn 的子进程默认看不到继承的 `NEEKO_SESSION_ID` / `NEEKO_PROJECT_ID` / `NEEKO_TEAM_*`；
      若调用方显式传入同名 env，则以显式值为准。
- [x] 本地与 WSL PTY 创建先清洗继承身份键，再写入本会话 `NEEKO_SESSION_ID` 与调用方 `extra_env`；
      团队终端 env 注入不回归。
- [x] `pi_rpc` / `acp` / `deepseek` 的会话进程 spawn env 含 `NEEKO_SESSION_ID = ctx.session_id`，
      且覆盖用户 chat env 中的同名键；`opencode serve` 进程不含单会话 id。
- [x] 单元/集成测试覆盖：身份 env 策略（纯函数）、执行层继承清洗、chat 会话 env 合成、模板键同源。
- [x] 真实链路验收：从带 `NEEKO_SESSION_ID` 的 Neeko 终端启动应用，在另一个项目触发选区
      agent-chat（如 Ask / New Chat）后，不出现 hook 归因到启动终端（无日志 `hook ... for <启动终端 id>`，
      启动终端行标题/状态/时间不被改写）。
- [x] 收尾 `pnpm check:quick` 通过；相关 `cargo test` 用例通过。
