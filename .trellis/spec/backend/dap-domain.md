# DAP 域（调试适配器协议）

> `src-tauri/src/dap/` 的分层、不变量与踩过的坑。
>
> 与 [质量指南](./quality-guidelines.md) 的红线互补：本文件记录的是 DAP 域**特有**的
> 约定，通用规则不在此重复。

---

## 1. 分层与依赖方向

```text
commands ──→ manager（门面：只转调 + 会话级透传）
                │
                ├─→ launch              (启动/重跑/语言编排：plan → 建会话 → 挂断点)
                ├─→ breakpoints::service (断点全链路：IPC → 内存 → 磁盘 → 适配器)
                ├─→ source_translation   (身份翻译 + 外部源码授权，无状态)
                └─→ sessions::registry   (会话所有权 / stop / list)
                           │
                     DapContext<'a> { state, sessions, breakpoints, backends }
                           │
                           ├─→ launch_config    (launch.json 读写 / 入口点发现)
                           ├─→ project_context  (项目根 / 执行环境 / 适配器可用性)
                           └─→ session ──→ events (DapEventSink 端口)
                                           ├─ adapter/*  (语言插件 + 编排后端)
                                           ├─ process / transport / client / protocol
                                           └─ (spawn 一律经 core::exec)
```

- 依赖**单向**：`commands → manager → {launch, breakpoints, source_translation, sessions}
  → DapContext → 领域服务 → session/adapter → core::exec`。
- 用例模块之间不互相依赖：`launch` 可以调 `breakpoints::service::ensure_loaded`（启动要挂断点），
  反向不成立。
- **Tauri 只允许出现在两处**：`commands`（IPC 翻译官）与 `events::TauriEventSink`
  （`AppHandle` → `DapEventSink` 适配器）。其余模块在 `#[cfg(test)]` 下不依赖 Tauri 运行时。

### Debug attempt domain（P1/P3）

`dap::attempts` 建模一次 Debug pipeline 的生命周期：`DebugRequest` 是用户意图，`DebugAttempt` 是一次执行快照，`DebugArtifact` 是本次构建产生的产物事实。它不拥有 `DapSession`，只保存 `session_id` 关联；live adapter 资源仍只归 `sessions::registry`。

- `state_machine::transition` 是 attempt 状态的唯一纯转换点：非法转换返回错误，`Terminated` / `Failed` / `Cancelled` 终态粘滞。
- `AttemptRegistry` 按 project 保存全部 attempts，retry 创建新 seq 并保留旧历史；资源稀缺只影响调度，不影响可观察集合（红线 16）。
- IPC 命令 `debug_start` / `debug_retry` / `debug_cancel` / `debug_list_attempts` 直接收发领域类型（`DebugRequest` / `DebugAttempt`），不另设重复 DTO；`dap-attempt` 事件广播 attempt 快照。旧的直接启动命令 `dap_start_session` / `dap_start_session_config` 已删除，前端 native/config 入口统一走 `debug_start`。
- request 不包含 resolved `program`；artifact 只能由当前 attempt 产生。`DebugTarget` 支持 `Native`（Rust/Go 构建）、`Java`（JDTLS 三态映射）与 `Config`（launch config 直接启动）；`debug_start` / `debug_retry` 经 `dap::operations` 登记 attempt 后由后台 task 驱动 `DebugOrchestrator`。
- `attempts::providers` 的 provider 按 `DebugLanguage` 枚举分发（Go/Rust）：构建计划、launch config、cargo JSON artifact 解析（sourceHint 消歧）与 `-o` 显式产物都在 Rust；执行仍走 `dap::build::build_test_binary`，不新造进程路径。
- attempt 状态变化统一经 `AttemptRegistry::transition` 并广播 `dap-attempt`（kind `updated` 表示中间快照）；终态粘滞，retry 不会复用旧 artifact，并广播被取消的旧 attempt 快照。
- 多窗口收敛：`TauriEventSink` 广播同一事件流；晚加入的窗口通过 `debug_list_attempts` / `dap_list_sessions` 快照重放当前状态（见 `dap::operations` 测试）。
- attempt registry 不得成为第二份 session registry，不得自行读取 adapter 状态或执行构建。

### `DapContext` 与 `DapManager` 的职责

- **`DapContext<'a>`**（`context.rs`）：四个协作者的借用打包（state / sessions /
  breakpoints / backends）。用例实现靠它搬进各自模块，而不是"传 4 个参数"（撞
  `too_many_arguments`）或"传 `&DapManager`"（用例反向依赖门面成环）。
- **`DapManager`**（`manager.rs`，≈ 330 行生产代码）：只做三件事 —— 组装 `DapContext`、
  转调用例模块（启动 3 个 + 断点 4 个 + 后端注册 2 个）、会话级透传
  （`control` / `stack_trace` / `variables` / `evaluate` / `source_content` / `stop_*` / `list_*`）。
  **门面里不允许再出现编排逻辑**：新增编排请落进对应用例模块。

### 门面纪律（2026-09-17 审查后固化）

1. **禁止"因 `pub` 而存活"的方法**：`DapManager` 的每个 `pub` 方法必须至少有**一个生产调用方**
   （组合根 / `commands` / 另一个用例模块），或明确属组合根 API（`register_backend`）。
   纯测试调用的方法 —— 删掉，把断言下沉到用例模块（用 `DapFixture`）。
   > 已两次发生此类问题（两轮审查各一次，共涉 3 个方法）：`list_configs`、
   > `stop_project_sessions`、`backend_for_config`。
2. **唯一的测试 seam**：`#[cfg(test)] impl DapManager::launch_via_endpoint`。
   它只为"会话必须落在**管理者**注册表里"的门面契约用例存在
   （`stop_session` 幂等、`resolve_external_source` 授权门）。**不得**为其他用例再加 seam。
3. 用例模块（`launch` / `breakpoints::service`）的测试一律用 `DapFixture` + `ctx()` 直调模块函数，
   **不经门面** —— 否则门面会为可测性长出专用 API（第 1 条的病根）。

---

## 2. 不变量（违反即为 Block）

### 2.1 断点状态是**一把锁**（`breakpoints/store.rs`）

`files` / `muted` / `loaded` 三份字段必须互相一致，因此同住 `Mutex<HashMap<project, ProjectBreakpoints>>`。

- **禁止**把 `loaded` 单独放一把锁：`磁盘读取` 与 `已装载标记` 分开会导致 check-then-act
  —— 并发 `set_breakpoints` 与 `get_breakpoints` 交错时，后完成的那个用**旧磁盘快照**
  整表覆盖内存，用户刚设的断点被吞（历史真实 bug）。
- 装载是**单飞**：`NotLoaded → Loading` 的认领在同一临界区完成；读盘在锁外；
  合并阶段**跳过认领后被改动过的文件**（`dirty_files` / `muted_dirty`），内存更新优先。
- 读盘失败 → 错误上抛 + 状态回退（可重试），**不**伪装成"没有断点"。
- 键序契约已消除：旧实现持 `breakpoints` 锁再取 `muted` 锁，反向取即死锁。
- **拆锁条件（当前不拆）**：临界区只有 `BTreeMap` 查表/插入（µs 级），且三字段强一致
  要求单锁。若出现"单次临界区 > 100µs"或"某项目断点变更成为热点"，改为
  `HashMap<project_id, Arc<Mutex<ProjectBreakpoints>>>`（跨项目并行，项目内仍单锁保一致性）。

### 2.2 语言身份只有一种表示：`AdapterKind`

- 编排后端注册表（`DapManager::register_backend` / `backend_for`）**以 `AdapterKind` 为键**，
  不得用 `config.type_` 字符串。
- 原因：`launch.json` 的 `type` 有别名（`junit` / `delve` / `rust` / `codelldb`）。
  用字符串当键会出现「启动路径查不到后端、实时路径（按 `session.kind()`）查得到」，
  同一条断点随操作路径分叉（`jdt:` 伪路径静默进适配器 ⇒ 断点永不命中）。
- 两条路径都必须经 `plugin_for(&config.type_).kind()` 归一：
  启动路径 = `DapManager::backend_for_config(&config)`；实时路径 = `backend_for(session.kind())`。
- 新增语言：给 `DebugRequest` 加变体（`kind()` 的 `match` 会强制你补分支），
  不要在调用点硬编码语言名。

### 2.3 断点下发只有一个过滤点

`effective = enabled && !muted` 由 `breakpoints::effective_breakpoints` 承担。
**实时**（`set_breakpoints`）与**启动/重跑**（`adapter_breakpoints`）两条路径都必须走它
—— 只堵实时路径会导致 mute 后 Rerun 复活全部断点。变异验证见
`adapter_breakpoints_skips_disabled_and_muted_without_notes`。

### 2.4 事件出口是端口（`DapEventSink`）

`session` / `manager` 只依赖 `Arc<dyn DapEventSink>`；`AppHandle` 只在 `TauriEventSink`。
收益：`launch_session` / `set_breakpoints` 下发 / mute 同步 / 停止清理都能用
`FakeAdapter`（TCP 上说 DAP 帧）+ `RecordingSink` 端到端单测，不再需要真实
`dlv`/`lldb` 或常驻 Tauri 运行时。

### 2.5 磁盘 IO 不占 tokio worker

async 路径内的 `std::fs`（读 `breakpoints.json` / `launch.json`、入口点扫描、读
`~/.neeko/config.json`）必须经 `common::runtime::run_blocking_result` 搬进阻塞线程池。
WSL 项目的根可能是 `\\wsl$\…` UNC 路径，同步读会占住 worker 直到重定向返回。
**同步** `#[tauri::command]`（如 `dap_list_configs`）不受此限。

### 2.6 路径不可以"降级表示"

`to_string_lossy` 会把非 UTF-8 路径**静默换成另一个路径**：适配器拿到它只会回
`verified:false`，用户看到的是"断点没命中"，与真实原因（路径无法表示）完全不同。

- 断点源路径：不可表示 → 剔除 + Console 诊断（与 `Unresolvable` 同一通道）。
- 项目根 / 外部源码读取：不可表示 → **fail-closed 拒绝**（外部源码读取与授权失败同口径，
  绝不读到"另一个文件"）。

### 2.7 只翻适配器副本

持久化与回传前端一律保持**规范身份**（`jdt:/…`）；只有进适配器的载荷被改写成真实路径
（java-debug 只认真实文件或带 JDT handle 的 `jdt://…` uri，而 handle 取不到）。
回传前端的 `BreakpointSpec.file_path` 必须是规范身份（前端用它匹配 tab / 黄线）。

### 2.9 plan 三态在**启动器层**必须被断言（不只是后端层）

`JavaBackend::plan` 的单测只证明"决策正确"；`start_language_debug` 的**分发**必须另有断言：
`Warming` / `Unavailable` ⇒ **会话表保持为空**，`Launch` ⇒ 建会话。
见 `launch.rs::language_plan_three_states_dispatch_without_leaking_sessions`
（fake 后端 `PlanBackend` 注入三态）。
**理由**：design §2.5 的核心承诺是"不可用时绝不建会话"，它属于启动器，不属于后端。

### 2.10 日志/文案语言

日志与用户可见文案（Console note、错误消息）用英文（见
[质量指南](./quality-guidelines.md)）；模块/函数注释用中文。

### 2.11 执行单元根（worktree）唯一化

> 术语：`ExecWorkspace` = `workspace.root` + 执行环境；`workspace.root ≡ ${workspaceFolder}`。
> 领域分层定义见 [`docs/domain-model.md`](../../../docs/domain-model.md)（唯一定义处，本文不复述）。

一次 Run/Debug 的路径事实基准是**执行单元根**（激活 worktree 根 / 主仓项目根），
不是 project 根。worktree 由用户自选位置，**可以在项目根之外**
（默认 `~/.neeko/worktrees/<name>`，见 `common/git/path_guard.rs` 的分层策略）。

- **唯一解析点**：`project_context::resolve_exec_workspace(state, project_id, worktree_path)`
  （异步；同步命令用 `resolve_workspace_root`）。两者共用私有 `workspace_root(&WorkspaceRef)` 提取 + 空根
  fail-closed —— 未来加成员资格校验只改这一处。主仓是 `root == project_root` 的退化取值。
- **单次解析**：`LanguageBackend::plan` 接收已解析的 `&ExecWorkspace`（不再自己 `resolve_exec_workspace`）——
  编排后端是单元的**消费者**，不是解析者（低耦合）。
- **派生出四处**（禁止再读 project 根）：`resolve_build_dir` 的 containment 基准、
  会话 `DapSession::project_path`（adapter cwd / `build_launch_args` workspace / 外部源码判定根 /
  回传前端的 `projectPath`）、`expand_config` 的 `${workspaceFolder}`、launch.json 读**写**根。
- **IPC**：DAP 命令接受 `worktree_path: Option<String>`（与 git 域同一个 seam）；
  `debug_java_attach` 的 target 内联为 camelCase struct（避免长参数列表）。前端经
  `exec/context::activeWorkspaceRoot` / `runCwdOf` 派生（**前端唯一派生点**）。
- **停点源码读取**：`read_file_content(rootPath)` 的 `InProject` scope 必须是**当前执行单元根**，
  否则 worktree 文件被判越界 → 回落只读外部通道（症状：停点源码打开后无法编辑）。
  **不变量：读取 scope == tab 空间 == 编辑器保存根（均为当前单元）** —— 因此栈帧属于
  非当前单元时（会话存活期间切换 worktree）有意降级为只读；返回会话的单元根会产下
  「能读不能写」的假可编辑 tab（`navigate.ts::workspaceRootFor` 据此不取会话快照）。
- **信任模型**：与 git 域一致 —— 前端 `workspaceStore` 是单元清单的事实源，后端只做
  词法校验 + canonicalize（`WorkspaceRef::resolve`），不额外调 `git worktree list` 验成员资格。
- **不做**（已登记缺口）：LSP 会话跟随 worktree 根；DAP session 仍按 projectId 归属，但允许同一项目多条 session 并行，每条保存自己的 `ExecTarget`。项目切换由前端停止该项目全部 live session。

护栏：`dap::project_context::tests::resolve_exec_workspace_*`、`dap::launch_support::tests::resolve_build_dir_*`、
前端 `sessionSlice.test.ts` / `useRunActions.test.ts` / `navigate.test.ts` 的 worktree 用例。

### 2.12 同一项目允许多条 live session（每条自带执行环境）

> 2026-11-24 起生效。此前是「一个项目一个活动会话」，`launch_session` 会先 `take_project`
> 停掉既有会话 —— 新起一个调试目标就覆盖旧目标。

- **注册表按 `sessionId` 拥有，按 `projectId` 过滤**：`SessionRegistry` 只有 `insert` /
  `get` / `take` / `snapshot_for_project`。**没有** `first_for_project`（多 session 下
  "第一个"没有语义），也**没有** `take_project`（启动路径不再批量停）。
- **启动不替换**：`launch_session` 不碰既有会话。同项目第二条 session 必须让第一条继续
  跑（锁定用例 `launching_a_second_session_does_not_stop_the_first`：两条都不出现
  `disconnect`）。
- **每条 session 保存自己的 `ExecTarget`**（`DapSession::execution_target()`）：
  实时断点的路径翻译必须复用它，**禁止**按 project 根重新解析执行环境
  （`breakpoints/service.rs::adapter_path_for_session`）。worktree 场景下 project 根与
  会话的单元根可以不同，重解析会把断点翻到另一个目录。
- **IPC 按项目列**：`dap_list_sessions(project_id)` 只回该项目；`dap_get_session`
  已删除（"当前那一条"在多 session 下不存在）。
- **释放职责在前端**：项目切换时由 `useDebugSessionLifecycle` 对离开项目逐条
  `stopSilent`（保留前端终态快照 / Console / Rerun 意图）。后端不主动回收 —— 它不知道
  "用户离开了这个项目"。

### 2.13 断点：用户意图是项目级，适配器视图是 session 级

两个层次**不可互写**，这是 2.12 的直接推论。

| 层 | 归属 | 内容 |
|---|---|---|
| 用户意图 | 项目级（`breakpoints/store.rs` + 磁盘） | 全量替换语义，含 disabled 位 |
| 适配器应用 | session 级（只在内存里、随会话消失） | `verified` / remap 后的实际行 |

- `set_breakpoints` / `set_breakpoints_muted` **fan-out 到该项目每条 live session**；
  单条失败只 `log::warn` 并继续（一条会话的适配器异常不该让其余会话与 UI 回滚）。
- **IPC 回传是项目意图快照**（含 disabled 行、`verified` 恒 `false`），不是某一个适配器
  的 verified/remap 视图 —— 多 session 下不存在"一个回显代表全项目"的安全表示。
  前端 `breakpointSlice.ts` 因此**不再** `mergeBreakpointEntries`。
- 启动/重跑路径（`source_translation::adapter_breakpoints`）同样逐 session 翻译，
  且与实时路径共用唯一过滤点 `effective_breakpoints`（见 2.3）。
- 反例（不要做）：让最后一次 `setBreakpoints` 的回显覆盖项目意图 —— 会静默改写用户的
  断点行号，且随"最后一条会话是谁"抖动。

**验证点**：`breakpoints/service.rs::{set_breakpoints_fans_out_to_every_live_session,
set_breakpoints_pushes_effective_lines_and_returns_canonical_identity}`、
`launch.rs::launching_a_second_session_does_not_stop_the_first`、
`sessions/registry.rs::take_only_removes_the_target_session`。

### 2.14 文件 / 目录 Rename 必须与断点路径迁移同一次动作

断点的身份是 `(projectId, filePath)`。文件被改名后，旧路径上的断点集合就变成了**指向不存在
文件的孤儿**：编辑器按新 `absFilePath` 读不到它们，适配器也不再命中。因此「文件改名」在
断点域里是**资源地址迁移**，不是可选的清理动作。

| 层 | 职责 | 落点 |
|---|---|---|
| 规则（纯函数） | 旧 key → 新 key：精确文件只命中一条，目录按**路径段边界**迁移后代并保留相对后缀（`/src/a` 不得命中 `/src/abc`） | `breakpoints/migration.rs::rewrite_breakpoint_path` |
| 状态（单锁） | 原子改写 file key；目标 stale 数据**按行合并**（目标独有行保留、源同号行覆盖）；迁移涉及的文件标 `dirty_files`；无命中不写 | `BreakpointStore::migrate_paths` |
| 编排 | `ensure_loaded` → 写内存 → `persist` 一次 → 逐 session 旧路径下发空集、新路径下发 `effective` | `breakpoints/service.rs::migrate_paths` |
| 组合根 | 预检 → 文件系统改名 → 断点迁移 | `app/file_rename.rs::rename_with_breakpoints` |

**顺序是硬约束**：预检（`preflight_path_migration` = `ensure_loaded`）必须在**改盘之前**。
迁移建在内存上，未装载就迁移会把磁盘上的旧 key 覆盖成空（= 断点丢失），而那时文件已经
搬走了。`breakpoints.json` 坏掉时改名**整体失败**、文件原地不动 —— 这不是苛刻，是「不能
产出半迁移状态」的唯一实现。

**改盘之后的失败只降级成日志**（`app/file_rename.rs` 的 ④）：文件已在新地址，返回 `Err`
会让前端把 tab / 断点留在旧路径，比断点未迁移更糟。落盘 / 单 session 下发失败本身已被
「内存是用户意图、落盘 warn」契约隔离（同 §2.13）。

**普通 Rename 不覆盖目标**（VS Code 语义）：目标存在即 `AppError::Conflict`，Local 用
`symlink_metadata`（dangling symlink 也算占用）、WSL/Remote 用 `test -e` + `test -L`。
检查在 `common/file/services/path_ops.rs`，前端预检不能代替它。

**验证点**：`breakpoints/migration.rs` 的段边界用例、`BreakpointStore::migrate_paths_*`
（合并 / disabled / muted / 无命中 / dirty 不被磁盘复活）、
`service::migration_pushes_empty_to_old_path_and_effective_to_new`、
`app/file_rename.rs` 的四条编排用例（含「坏 breakpoints.json 时改名不落盘」）。

### 2.15 会话状态终态粘滞（`DapSession::set_status`）

**终态 `terminated` 不可被写回**（`set_status` 拒绝任何非终态写入并返回 `false`，不广播）。
`handle_stopped` / `handle_continued` 在写入被拒时直接返回，不再广播迟到事件。

原因：快速退出的进程（Go `mode:exec` 的 test binary）在 `configurationDone` 响应后几毫秒就发出
`exited`/`terminated`。`DapClient` 的读循环把这些事件交给 `tokio::spawn`，而 `run_handshake`
仍在继续；若握手尾部（或事件任务乱序）执行 `set_status(Running)` / `Stopped(continued)`，
状态会被覆盖回 live。`terminated_emitted` 已置位 ⇒ 不会再发第二次终止事件，前端永远停在
Running（单元测试跑完了，Debug 仍显示运行中）。前端 `eventsSlice` 同源守卫：
已终态记录的 `updateStatus` / `stopped` / `continued` 事件一律忽略（Tauri 事件乱序兜底）。

补丁 ①：`finish_terminated` 先落 `Terminated` + 唤醒 `stopped_waiters` + 广播 `terminated`，
再做 Delve 产物清理（`spawn_blocking` 遍历项目树不能拦住 `info()` 快照变终态）。
补丁 ②（跨栈）：`terminated` 事件可能早于 `dap_start_session_config` 的 invoke 响应到达前端。
前端不能丢弃「未知 session 的终态事件」——`eventsSlice` 记入 `earlyTerminalSessionIds` 墓碑，
`registerSession` 消费墓碑把会话落成 `terminated` 并补 `Session terminated` 日志（详见
`frontend/state-management.md` 第 11 条），否则快速退出的测试进程会让 UI 永远停在 Running。

验证：`dap::session::tests::termination_during_handshake_is_sticky_against_later_status_updates`
（`FakeAdapter::start_terminated_on_configuration_done` 在 `configurationDone` 响应前发
`exited` + `terminated`，并补发迟到的 `continued` / `stopped`）；
前端 `eventsSlice.test.ts`「eventsSlice terminal status is sticky」/「early terminal tombstones」。

### 2.16 适配器退出与连接断开必须收敛会话

`ProcessGuard` 观测到适配器 child 自然退出时，必须把它作为终态证据交给
`DapSession::finish_terminated`；不能只等待 Delve 的 `exited`/`terminated` 事件或 DAP
TCP EOF。DAP reader 收到 EOF / read error 时，必须立即失败并清理所有 pending request，
避免 `launch` / `configurationDone` 等请求继续等 60–180 秒超时。

用户 Stop 的 `disconnect` 是 best effort，不能成为终止会话的前置条件。断开或无响应时，
必须在有界时间内走 process guard 清理并广播 `terminated`，同时保持
`terminated_emitted` 幂等，允许 DAP 终态事件、EOF、child exit 和 Stop 竞争到达。

验证：`common::executor::process_guard::tests::natural_child_exit_is_observable_without_killing`
以及 DAP session 终态测试；Stop 的 disconnect 不得把 UI 停在 stopping 直到默认请求超时。

---

## 3. 常见坑

| 坑 | 症状 | 正确做法 |
|---|---|---|
| 用 `config.type_` 查后端 | `type: "junit"` 时断点永不命中（live toggle 却正常） | `backend_for_config` / `session.kind()` |
| `bp_loaded` 与 `breakpoints` 分锁 | 并发 set/get 丢断点（用户看到刚设的断点消失） | 单锁 + 认领式单飞装载 |
| 持会话表锁 `await session.info()` | 整张表串行化在 2N 次 await 上；`info()` 将来若要锁表即死锁 | 取 `Arc` 快照 → 放锁 → 再 await |
| async 里 `load_launch_file` | WSL/UNC 路径下卡住 tokio worker | `run_blocking_result` |
| 静默吞注册表锁中毒 | "注册后端失败"无迹可寻 | 容忍 + `log::warn`（`BackendRegistry::lock`） |
| 给 launch 配置回落第一个配置 | 点 A 文件却跑 B 的配置 | 已回传 `DapSessionInfo.config_name`；如需显式提示，走 route 级 note 通道（待做） |
| 用例测试经门面（`state.dap_manager.*`） | 门面被迫长测试专用 API，断言绑在转调层 | 用 `DapFixture` + `ctx()` 直调模块函数 |
| 删除方法时按"缩进处"定位 | 残留孤儿 `///` 文档（clippy `empty_line_after_doc_comments` 拦截） | 删除时按**行首**定位并连同 `#[attr]`/`///` 一起摘除 |
| 握手/迟到事件把 `terminated` 写回 `running`/`stopped` | 测试跑完 UI 仍显示 Running（不会再收到第二次 terminated） | 终态粘滞：`set_status` 拒绝非终态写入，事件处理器提前返回（2.15） |
| 用 `first_for_project` / `take_project` 找"这个项目的会话" | 多 session 下静默只处理到一条（另一条既不停也不更新断点） | `snapshot_for_project` + 逐条遍历（2.12） |
| 实时断点路径翻译按 project 根重新 `resolve_project` | worktree 会话的断点翻到主仓目录 ⇒ 永不命中 | `session.execution_target()`（2.12） |
| 把某个适配器的 `verified`/remap 回显写回项目意图 | 用户断点行号被静默改写，且随"最后一条会话"抖动 | 回传项目意图快照；适配器视图只留 session 内（2.13） |
| 测试夹具硬编码 `/opt/…` 类 POSIX 绝对路径 | Windows 上无盘符前缀，`Path::is_absolute()` 为 false，授权守卫（!is_absolute → deny）必拒 —— 本地绿、Windows CI 红 | tempdir 推导平台绝对路径（Windows 盘符 / Unix 均成立）；已踩三次（`source_translation.rs`、`manager.rs` 外部源码授权链路、`common/paths.rs` 的 `NEEKO_DB_DIR` 覆写被判成非绝对）。红线 13（全文见 `src-tauri/AGENTS.md`） |

---

## 4. 测试支撑（`dap/testing.rs`，仅 `#[cfg(test)]`）

- `FakeAdapter`：TCP 上说 DAP 帧协议的假适配器（应答 initialize / launch|attach /
  setBreakpoints / configurationDone / stackTrace / source，并可推 `stopped` / `continued` 事件）。
  可配置 `verify_breakpoints=false` 模拟"适配器未解析断点"；
  `start_terminated_on_configuration_done()` 模拟快速退出进程（`configurationDone` 响应前发
  `exited` + `terminated`）。
- `RecordingSink`：`DapEventSink` 的记录实现（断言事件 kind / Console 输出 / 状态序列）。
- 夹具：`isolated_state`（隔离 `~/.neeko`）、`plain_project_state`、
  `go_launch_config`、`bp` / `bp_disabled`、`wait_until`（事件异步派发的等待）。

**要求**：新增会话生命周期 / 断点下发 / mute 同步 / 停止清理的行为，必须附一个
`FakeAdapter` 端到端用例 —— 这些路径在端口抽出前没有任何覆盖。

## 5. 用例模块的测试归属

| 模块 | 测什么 | 需要什么夹具 |
|---|---|---|
| `launch.rs` | 启动/重跑、别名归一、断点 note、**plan 三态分发**、**多 session 并存** | `DapFixture` + `FakeAdapter`（直调 `launch_session` / `start_language_debug`） |
| `breakpoints/service.rs` | 断点全链路、mute 同步、落盘/装载 | `DapFixture` + `DapSession::connect` |
| `source_translation.rs` | 身份翻译、授权判定、非 UTF-8 拒绝 | 合成帧 + fake 语言端口（无需会话） |
| `manager.rs` | **仅门面契约**：`NotFound` 口径、`stop_session` 幂等、外部源码入口、断点落盘 roundtrip（`set_breakpoints_persists_disabled_and_muted`，disabled+muted 持久化只经公开 IPC 面可见） | `FakeAdapter` + 唯一 seam |

**要求**：新增 session 生命周期 / 断点下发 / mute 同步 / 停止清理的行为，必须在
**对应模块**里补 `FakeAdapter` 端到端用例（不要都堆到 `manager.rs`）。

### 已知的契约细节（容易误判为 bug）

- **Java 调试只有 JDTLS 一条路径**（2026-12-03 下线自写 host）：`dap.javaBackend` 配置键、
  `debug_java_attach` 命令、`JavaDebugTarget` / `JavaDebugBackend` 类型与
  `tools/java-host/` 均已删除。Java 会话走 `SessionRoutePlan::Connect` 直连 JDTLS 内
  java-debug 的 DAP 端口；`JavaAdapter` 只保留 `launch` 载荷组装，
  `resolve_spawn` / `is_available` 是最小实现（恒失败 / 恒 false），**不要**给它加回
  spawn 分支。老配置里的 `dap.javaBackend` 键按未建模键透传，无消费者。
  随 A 一起删除的还有 `debuggee` 管线（`SessionRoutePlan::Spawn` 的附属进程字段、
  `SessionRegistry` 的 debuggee 持有、`pump_output` / `debuggee_exited`）——它只服务 A
  的测试 JVM，所有构造点恒为 `None`。现在的 `SessionRoutePlan::Spawn` 是 unit variant，
  仅为未来编排语言保留的扩展点。

- `dap.adapterBinaries.<key>` 的键空间**在读取入口归一**（2026-09-17 修复）：
  规范键是 `AdapterKind::as_str()`（`go` / `lldb` / `java`），同时接受 launch.json 的
  `type` 别名（`delve` / `rust` / `codelldb` / `junit`）—— 归一用与编排后端注册表**同一个**
  事实源 `AdapterKind::from_config_type`，因此不存在"某一侧支持别名、另一侧不支持"。
  **优先级**：规范键恒优先；规范键缺失或为空串时依次看别名（对象键有序 ⇒ 确定性）。
  无法归一的键（`python` 等）忽略。
  锁定用例：`project_context::{adapter_binary_override_accepts_launch_type_aliases,
  canonical_key_wins_over_alias_and_alias_covers_empty_canonical}`。
  > 修前只读规范键 ⇒ 用户写 `adapterBinaries.rust` 被**静默忽略**、回落默认探测
  > （"我配了路径却没生效"）。修法是在**读取入口归一**，而不是在消费侧加别名回落 ——
  > 后者才是红线 12 禁止的"别名匹配掩盖"（全文见 `src/AGENTS.md`）。
- `set_breakpoints` 写入项目级用户意图后，对该 project 的每条 live session 独立执行路径翻译与 `setBreakpoints`；`set_breakpoints_muted` 同样 fan-out。实时下发失败按 session/file 记日志并继续，不回滚已经写入的项目意图。
- `set_breakpoints` IPC 回传**项目意图快照**（包括 disabled 行），不再回传某一适配器的 verified/remap 视图。适配器应用状态属于 session-local；禁止把它合并回项目级用户意图。改变回传口径前同步检查 `src/features/runner/store/debug/breakpointSlice.ts`。


### Build provider / orchestrator follow-up

- `DebugRequest` remains the IPC tagged union; dispatcher converts it once to `NativeDebugRequest`, `JavaDebugRequest`, or `ConfigDebugRequest`. Native providers only receive `NativeDebugRequest`, so Cargo target/source inputs and Go explicit `-o` output semantics stay within the native boundary.
- `DebugOperationService` owns attempt admission/history, operation cancellation runtimes, provider composition and background driving. `DapManager` retains live session and breakpoint ownership and offers only compatibility facade calls. Each driver resolves `ExecWorkspace` once and uses argv-based cancellable build execution where applicable.
- All non-terminal attempt failures use `AttemptTransition::Failed`; error codes must not choose different state-machine edges.
- Unsupported language/provider combinations fail explicitly; never fall back to another language provider.


### Operation lifecycle

`debug_start` / `debug_retry` admit an attempt and return `AcceptedAttempt`; build and DAP launch run in a detached operation task. The task reacquires the managed `AppStateWrapper` through the Tauri app handle and must not clone or mirror the application state. Every accepted attempt transition emits a `dap-attempt` snapshot, including terminal success/failure. Cancellation is sticky: a detached task must not advance a cancelled attempt into artifact/session states. `orchestrator.rs` only dispatches the wire target to native, config or Java drivers; shared transition/event/failure handling lives in `driver_support`, and each driver accepts its internal narrow request type.
