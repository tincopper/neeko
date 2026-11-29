# Tasks → Agent/team 分发实施计划

## 实施原则

- 按 Red → Green → Refactor 执行；每个新增行为先写能失败的测试。
- 保持两个域的边界：`work_items` 不 import `agent::team`，`agent::team` 不 import `work_items`；跨域编排落 `src-tauri/src/app/`。
- 不直接修改 `TeamTask` schema，不新增 WorkItem 外键，不把工作项正文复制进团队库。
- 保留旧 `work_item_run_record` 的 single-only 入口；team 走独立的应用层命令。
- 使用已有工作区身份派生点和已有终端创建/接管端口，不手拼 workspace key、tab key 或 PTY 写入路径。

## Phase 0：实现前准备

- [ ] 复核 `prd.md`、`design.md` 和当前 `git diff`，确认工作树只有本任务规划文件。
- [ ] 阅读并按任务 `implement.jsonl` 注入的 backend/frontend/unit-test spec 工作。
- [ ] 对 `start_team_session`、`TeamSession`、`TeamSurface`、`MemberExecutor::deliver`、`WorkItemManager::record_run` 现有测试先跑窄集，记录基线。
- [ ] 不创建子任务：single 与 team 共享同一执行区、同一 WorkItem 指令和同一验收闭环，拆分后会产生跨任务接口漂移。

## Phase 1：后端通用初始提示能力

### 1.1 先写失败测试

- [ ] 在团队域测试中钉住内部 launch input 的 `initial_prompt` 可选、既有 `start_team_session` wrapper 缺省时保持旧行为；WorkItem 的 `work_item_team_dispatch` 能返回 team id + warning。
- [ ] 在执行层纯测试中钉住初始提示沿用既有 per-CLI `PtySubmit` 与“两笔写入 + CR”协议；正文原样保留，超出初始提示预算时拒绝且不截断。
- [ ] 在命令/组合测试中钉住：队长起队后初始提示投递失败时，错误包含 team id，团队仍可查询。
- [ ] 在 serde/IPC 测试中钉住新增响应/入参使用 camelCase，既有 `TeamSession` 五个线上键不漂移。

### 1.2 最小实现

- [ ] 新建 `src-tauri/src/agent/team/launch.rs`（或等价同级服务文件），把现有 `start_team_session` 的业务编排从命令函数抽出；命令层只接收参数并调用服务。内部服务返回 `TeamStartOutcome`（TeamSession + 可选 initial-prompt delivery warning）。
- [ ] 增加内部 `StartTeamInput` / `TeamStartOutcome`：保留既有项目、Workspace、配置和准入校验；增加 `initial_prompt: Option<String>`。
- [ ] 在写库前校验初始提示的非空/长度边界；不把提示写入 Team、TeamMember、角色 preamble 或 MCP 配置。
- [ ] 团队与队长启动成功后，使用 `TeamSurface.executor` / `MemberExecutor::deliver` 向队长发送初始提示；禁止直接访问 PTY writer。
- [ ] 无初始提示时保持现有 Team 面板链路的行为和返回形状。
- [ ] `start_team_session` Tauri wrapper 继续返回现有 `TeamSession`（兼容 Team 面板）；新增 `work_item_team_dispatch` 命令由 app 组合层调用内部 `TeamStartOutcome`，可表达“团队已创建但初始提示投递失败”。
- [ ] 将新模块通过 `agent/team/mod.rs` 以声明 + re-export 接入；不在 `mod.rs` 放业务函数。

### 1.3 验证与重构

- [ ] 运行团队 execution/bootstrap/commands 窄测试。
- [ ] 变异验证：删除初始提示投递、把提示改成单笔写入、去掉长度拒绝，新增测试必须转红。
- [ ] 检查命令层无 SQL、无 PTY 核心逻辑、无重复准入判据。

## Phase 2：WorkItem 通用 team Run 记录与刷新能力

### 2.1 先写失败测试

- [ ] 在 `work_items::manager` 测试中覆盖通用 `NewRun { mode: Team, ref.kind: Team }` 可落库/可读取。
- [ ] 覆盖 team run 的空 team id、空 label、未知 WorkItem、错误 ref 组合被拒；single-only 命令的 `team/flow` 拒绝测试保持不变。
- [ ] 覆盖按 run id 更新快照：状态、label 上限、capturedAt 更新，未知 run 返回 `NotFound`。
- [ ] 覆盖 team run 的 ref/team id 不匹配被拒，防止刷新错误记录。
- [ ] 覆盖删除 WorkItem 仍级联删除 team run，保持现有 schema 契约。

### 2.2 最小实现

- [ ] 在 `WorkItemStore` 增加按 run id 查询/更新快照的最小 CRUD，不把 Team 类型引入 store。
- [ ] 在 `WorkItemManager` 增加通用 `update_run_snapshot` / `record_team_run` 所需的域方法；状态判定留给调用方传入的快照，不在 WorkItem 域复制 TeamTask 状态机。
- [ ] 保持 `src-tauri/src/work_items/commands.rs::work_item_run_record` 的 single-only 政策和错误文案不变。
- [ ] 不新增 `work_items → agent::team` 的 import；team 记录的跨域验证与状态投影由 Phase 3 应用层完成。

### 2.3 验证

- [ ] 运行 `cargo test work_item`。
- [ ] 变异验证：删除 mode/ref 配对检查、放宽 unknown run 更新、去掉 label 截断，测试必须转红。

## Phase 3：应用组合层的 WorkItem team dispatch

### 3.1 先写失败测试

- [ ] 为 `src-tauri/src/app/work_item_dispatch.rs` 的纯/依赖注入编排写测试：WorkItem 不存在、项目 id 不匹配、团队启动失败时不写 run。
- [ ] 成功路径断言：调用 team launcher 使用正确 project/workspace/lead/initialPrompt，返回 team id，并写入 `mode=team/ref.kind=team/running`。
- [ ] 初始提示投递失败断言：返回 team id 和可见 warning，记录状态明确为失败/降级语义，不伪造成功；团队仍可查询。
- [ ] run 写入失败断言：返回已启动团队的 session + warning，而不是丢失团队地址或让 UI 误以为未启动。
- [ ] refresh 断言：open tasks → running；全部任务显式 done → done；无任务仍 running；团队不存在 → unknown；不访问/复制 TeamTask body。
- [ ] 命令注册源码护栏覆盖新增 dispatch/refresh 命令与 `lib.rs` 注册项双向一致。

### 3.2 最小实现

- [ ] 新增 `src-tauri/src/app/work_item_dispatch.rs`：依赖 `AppStateWrapper`，协调 WorkItemManager、team launcher 和 TeamManager；不把规则塞进 Tauri wrapper。
- [ ] 新增薄命令文件/导出（按现有 app 命令组织）用于：
  - `work_item_team_dispatch`：校验 WorkItem/project 归属，调用 team launcher，写 team run，返回 session/run/warning；
  - `work_item_team_refresh`：按 run/team id 从 TeamManager 读取 task counts，调用 WorkItemManager 更新轻量快照；
  - 如需 `work_item_team_target`，只返回 TeamSnapshot 所需的项目/Workspace 定位字段，禁止返回任务明细。
- [ ] 用 `TeamManager::task_counts` 和团队域已有终态判据生成短状态；WorkItem 层不自造 `TeamTaskState` match。
- [ ] 所有同步 SQLite 读写按现有 manager 约定执行；跨 async/PTY/阻塞投递遵守 `spawn_blocking` 与统一终端端口规则。
- [ ] 在 `src-tauri/src/app/mod.rs` 做纯声明 + re-export，在 `src-tauri/src/lib.rs` 注册命令。
- [ ] 让返回载荷保持有界：只返回 TeamSession、WorkItemRun、warning/target 摘要，不返回 TeamTask/成员明细。

### 3.3 验证

- [ ] 运行 app/work-item/team 相关 Rust 测试。
- [ ] 变异验证：改成“record 成功就算 dispatch 成功”、把 deleted team 映射成 failed、用 WorkItem stage 推断 team done，测试必须转红。

## Phase 4：前端 API、Hook 与执行区接线

### 4.1 先写失败测试

- [ ] `src/features/agent-team/api/__tests__/teamApi.test.ts`：既有 `startTeamSession` 参数形状与返回不变；`workItemsApi` 测试单独钉 `work_item_team_dispatch` 的 WorkItem 指令与 Workspace 参数。
- [ ] 新增 `workItemsApi` 测试：dispatch/refresh 命令名、camelCase 参数、泛型返回值正确。
- [ ] 新增 `useRunTeamWorkItem` hook 测试：候选队长来自 `fetchLaunchableAgents('lead')`；无可用队长/无项目/无 Workspace 不发 dispatch；连点只发一次；成功/部分成功/失败 toast 与状态正确。
- [ ] 组件测试：`Dispatch to team` 可见且在能力满足时可点；选择队长；启动中禁用；失败原因可见；team run 出现在列表。
- [ ] `WorkItemRunRow` 测试 team Open、unknown disabled、single 既有 tab Open 行为不回归。
- [ ] Tasks/Team app 接线测试：team Open 先读取团队自身 project/worktree，再激活 Unit、打开 Team 面板；不使用当前激活项目替代。

### 4.2 最小实现

- [ ] `src/features/agent-team/api/teamApi.ts` 保持既有 Team 面板 wrapper；如内部 service 需要 wire 变更，先保证现有 `startTeamSession` 的兼容键集合。
- [ ] `src/features/agent-team/index.ts` 暴露需要跨域消费的队长能力 hook/类型，避免 WorkItems 直接导入 Team 内部实现。
- [ ] `src/features/work-items/api/workItemsApi.ts` 增加 `work_item_team_dispatch` / refresh wrapper；不在 API 层做错误翻译或状态判定。
- [ ] 新建 `src/features/work-items/hooks/useRunTeamWorkItem.ts`：
  - 接收 WorkItem、lead id、project/workspace 地址和宿主 `onOpenTeam`；
  - 复用 `renderWorkItemInstruction`；
  - 调用 app team dispatch；
  - 处理 team session、run warning、记录刷新与 in-flight 闩；
  - 不写 TeamTask 镜像。
- [ ] `WorkItemRunsSection.tsx` 接入队长候选与 team hook；删除无条件 disabled；Flow 继续 disabled 并保留独立原因。
- [ ] `WorkItemRunRow.tsx` 对 `ref.kind === 'team'` 显示 team Open；`unknown` 明确置灰；不渲染团队成员/任务明细。
- [ ] 将 team refresh 绑定详情打开和手动 Refresh，禁止自动轮询。
- [ ] 通过 `TasksPanel` → `WorkItemDetailPane` → `WorkItemDetail` → `WorkItemRunsSection` 透传跨域回调，保持组件职责单一。
- [ ] 在 `TasksPanelWrapper` / `src/app/hooks/` 增加 team panel opener：复用 `WorkspaceSession` / `useActivateUnit` 的身份和顺序，成功后 `useTeamStore.openTeam` + `useDockStore.activateView(panelView('team'))`。

### 4.3 验证与重构

- [ ] 运行 work-items、agent-team、app 相关 Vitest 窄集。
- [ ] 变异验证：把候选改成前端按 command 筛选、用 active project 落键、隐藏 warning、自动轮询或把 unknown 映射 failed，测试必须转红。
- [ ] 检查无 feature 内部越界 import、无直接 `invoke`、无重复工作项指令渲染函数。

## Phase 5：跨层验收

- [ ] 手动验证：创建 Local WorkItem → Run with agent → 当前 Workspace 终端启动 → single run Open。
- [ ] 手动验证：创建 Local WorkItem → 选择队长 → 新团队创建 → 队长收到标题/正文/ID/阶段等上下文 → 队长在 MCP 创建 TeamTask → Team 面板可见。
- [ ] 手动验证：切换项目/linked worktree 后从 team run Open，团队仍落在原项目/Workspace。
- [ ] 手动验证：删团队后刷新 run，显示 `unknown`；不显示 `failed`，不复制板明细。
- [ ] 手动验证：团队创建/启动/投递/记录任一步失败时，用户看到实际错误或部分成功警告。
- [ ] 收尾只运行一次 `pnpm check:quick`；Rust 变更另运行 `cargo test` 相关窄集及项目要求的全量门禁。
- [ ] 更新必要 spec：记录 `initialPrompt`、WorkItem team dispatch 的组合根边界、team run 快照语义和失败形态。
- [ ] 完成 `task.py validate`，让用户审阅规划后再执行 `task.py start`。

## 风险与回滚点

1. **队长启动后提示投递时序**：如果 CLI 尚未准备输入，复用已有 PTY 两笔写入仍可能失败；记录 warning 并保留团队，后续可增加“队长会话 ready”信号，不回退到直接写 PTY。
2. **跨域返回部分成功**：团队/PTY 已创建后无法可靠回滚；所有结果必须带 team id 或可查错误，避免假装原子事务。
3. **WorkItem run 与 Team 状态短暂不一致**：run 是快照，不是权威；打开详情/手动刷新回团队域读，不能通过前端本地镜像补偿。
4. **命令注册遗漏**：新增命令必须与 Rust 声明测试、`lib.rs` 注册和前端 API 测试同一 diff 完成。
5. **范围膨胀**：复用已有团队、Flow、TeamTask source badge、外部 Provider 写回均留到后续任务。

---

## 实现结果（2026-11-26）

全部阶段已落地。落地清单与**与原计划的偏差**如下（偏差三条都记了理由）。

### 后端

| # | 落点 | 内容 |
| --- | --- | --- |
| 1 | `src-tauri/src/agent/team/launch.rs`（新，369 行） | `start_team(&AppStateWrapper, StartTeamInput) -> TeamStart`：把 `start_team_session` 的编排原样搬出（顺序逐条不变），加 `initial_prompt`（16 KiB 闸门 + 400ms 静置 + `MemberExecutor::deliver`）；`canonical_project_root` / `no_endpoint` 一并搬入并 `pub(crate)` |
| 2 | `src-tauri/src/agent/team/commands.rs` | `start_team_session` 变成 12 行装配（`initial_prompt: None`，返回值不变）；删掉搬走的函数与两个用例 |
| 3 | `src-tauri/src/work_items/store.rs` | `get_run` / `update_run_snapshot`（**只写快照三列**，`mode`/`ref`/`created_at` 是记录身份） |
| 4 | `src-tauri/src/work_items/manager.rs` | `run` / `refresh_run`（判据留在调用方：本域不认识 TeamTask） |
| 5 | `src-tauri/src/app/work_item_dispatch.rs`（新，624 行） | `project_team_run`（纯投影）+ `work_item_team_dispatch` + `work_item_team_refresh` + 14 条测试 |
| 6 | `src-tauri/src/lib.rs` | 两条命令注册（源码级注册护栏覆盖） |

### 前端

| # | 落点 | 内容 |
| --- | --- | --- |
| 1 | `features/work-items/types.ts` | `DispatchWorkItemToTeamParams` / `TeamRunTarget` / `WorkItemTeamDispatchResult` / `TeamRunRefreshResult` |
| 2 | `features/work-items/api/workItemsApi.ts` | `dispatchWorkItemToTeam` / `refreshWorkItemTeamRun` |
| 3 | `features/work-items/hooks/useRunTeamWorkItem.ts`（新） | 队长候选（后端准入表）+ 项目/Workspace 地址 + 派活 + 部分成功 + 同步闩 |
| 4 | `features/work-items/hooks/useTeamRunSnapshots.ts`（新） | 逐条刷新 + `allSettled` + 代际守卫（不轮询） |
| 5 | `features/work-items/hooks/usePromptCapableAgents.ts`（新） | 从执行区抽出（那条 300 行红线） |
| 6 | `features/work-items/components/WorkItemRunsActions.tsx`（新） | 动作行（三档入口 + 两个下拉 + 各自理由）抽出 |
| 7 | `features/work-items/components/WorkItemRunsSection.tsx` | 接两档 + team 快照显示 + `onOpenTeam` 透传（278 行，回到红线内） |
| 8 | `features/work-items/components/WorkItemRunRow.tsx` | `teamTarget` + [Open team]（未注入/团队已删 ⇒ 置灰 + title） |
| 9 | `WorkItemDetail` / `WorkItemDetailPane` / `TasksPanel` | `onOpenTeam` 透传 |
| 10 | `app/dock/wrappers/TasksPanelWrapper.tsx` | `WorkspaceSession.of(团队自己的项目/工作树)` → `activateUnit` → `openTeam` → `activateView(panel:team)` |
| 11 | `features/live-sessions/index.ts` | 门面补 `useActivateUnit`（跨域动作的唯一序列） |

### 与原计划的三处偏差（都写在这里，避免审计当成漏项）

1. **`work_item_team_dispatch` 的载荷不含 `terminalId`**。原设计想让它带回队长 PTY 句柄，
   但前端没有任何消费点（[Open team] 走团队面板，队长会话在花名册的「打开会话」里接管）。
   按「不留无人消费的字段」删掉了 —— `TeamSession.terminalId` 仍然存在（Team 面板要用）。
2. **`start_team_session` 没有新增 `initialPrompt` 入参**。计划里写的是「给它加可选入参」，
   实现时改成「编排抽到 `launch.rs`，两个入口各自决定传不传」：Team 面板不需要这个入参，
   而在命令线上多一个它永远传 `null` 的键，等于把一个内部概念暴露成 IPC 契约。
3. **前端 `Dispatch to team` 不传 `teamName`**。团队名预算 64 字符且**拒绝**超长（不是截断），
   把工作项标题塞进去会让长标题在建队前失败 —— 交给后端按工作区目录名派生。

### 测试账

- Rust：`cargo test --lib` **3497 passed / 11 ignored**；其中 `work_items::` 67、`app::work_item_dispatch` 14、`agent::team::` 517。
- 前端：`npx vitest run` **8223 passed（877 文件）**；`check:quick` **29/29** 护栏通过。
- 变异验证（三次，都转红后还原）：
  - `project_team_run` 把空板算成 `done` ⇒ 3 条红（含「团队已删必须 unknown」）；
  - `update_run_snapshot` 的前置（`refreshing_a_run_whose_team_is_gone_reports_unknown`）同上；
  - `TasksPanelWrapper` 用**当前激活项目**替代团队自己的项目 ⇒ wiring 两条红。

### 已知缺口（诚实记账，不是本轮范围）

- `work_item_team_dispatch` 的**建队后**失败路径（队长启动失败 / 投递失败）没有 Rust 单测：
  它需要一个真 `TeamSurface`（端点 + 凭证 + 执行者），而本仓没有 `tauri::test` 先例。
  命令级 `project_environment` 预检同属这一类（`team-domain.md` §2.4 已记过同样的缺口）。
  这两条靠手动验收：建队失败 → toast 原文；投递失败 → 「team … is open but the context could
  not be delivered」（团队仍在团队面板可查）。
- 队长刚起来时输入框可能还没就绪 ⇒ 首条上下文有概率丢失（400ms 静置是经验值）。丢失时
  Run 记为 `failed` + `warning`，用户可在团队面板补一句话。真正的解法是「队长 ready 信号」，
  属另一个域（会话可观测性）。

---

## 追加修复（2026-11-27）：Run with agent 打开的是**空白终端**

### 复现证据

`~/.neeko/neeko.log`（用户点「Run with agent」那一刻）：

```text
[PTY] Task command mode: pi -p 'Complete the work item below, …
[PTY] Shell spawned, PID: Some(68110)
```

PTY 起来了、`pi` 也启动了 —— 但 `-p` 是 pi 的 **headless/print** 形态：不画 TUI、跑完才输出、
工具审批无人应答。用户看到的是一块空白终端（截图里的红框），于是报告「根本打不开对应的 agent」。

### 根因

`buildAgentPromptCommand` 在没有 `interactive_prompt_args` 时**回落到 `prompt_args`**（headless）。
内置配置里只有 `opencode` 声明了交互式形态（`--prompt`）；`pi`（`-p`）、`claude`（`--bare -p`）
都会落到 headless。而「Run with agent」的语义是**开会话**（US-RUN-1），不是一次性问答。

### 修法（两种启动形态，数据驱动）

| 形态 | 判据 | 落点 |
| --- | --- | --- |
| `prefill` | `interactive_prompt_args` 非空（opencode） | 一条命令：`opencode --prompt '<指令>'`（既有行为，不变） |
| `typed` | 没有交互式 prefill（pi / claude / 其它） | 先开 TUI（`buildAgentCommand`），再把指令作为**第一条用户消息**打进去 |

`typed` 的写入是三笔，顺序即契约（与团队投递同一条实测结论）：

```text
pi\r                                  ← 拉起 TUI
ESC[200~ <工作项指令> ESC[201~        ← bracketed paste（多行原样，不在第一个换行处提交）
\r                                    ← 单独一笔提交
```

### 落地清单

| # | 落点 | 内容 |
| --- | --- | --- |
| 1 | `shared/utils/agentPromptCommand.ts` | 新增纯函数 `planAgentSessionLaunch` + `AgentSessionLaunch`；判据只看 `interactive_prompt_args`，不按 CLI 名分支 |
| 2 | `shared/types/tab.ts` + `shared/store/editorStore.ts` | `TerminalTabData.initialPrompt`（`clear` 合并规则：一次性） |
| 3 | `features/terminal/api/taskTerminal.ts` | `taskCommand` 与 `initialPrompt` 二选一（两个都给时 `taskCommand` 赢） |
| 4 | `features/terminal/utils/agentAutoLaunch.ts`（新） | `scheduleAgentAutoLaunch` + `pasteIntoAgent`（三笔写入 + 150ms）；从 `TerminalViewBase` 抽出（那条 537 行基线只许缩小） |
| 5 | `features/terminal/components/TerminalView.tsx` | 读 `initialPrompt` → 下传 → 投递成功后 `updateTab(..., { initialPrompt: undefined })` 清标记 |
| 6 | `features/work-items/hooks/useRunSingleWorkItem.ts` | 改用 `planAgentSessionLaunch`（不再无条件拼 headless 命令） |

### 测试账（追加）

- `agentPromptCommand.test.ts` +4：headless 的 CLI（`pi -p` / `claude --bare -p`）必须走 `typed`；
  声明了交互式形态才拼命令；空数组 = 不能收初始提示；多行原样保留。
- `useRunSingleWorkItem.test.ts` +1（并修正 fixture）：无交互式 prefill ⇒ **断言 `taskCommand` 为
  `undefined`** + `initialPrompt` 带标题与正文。
- `taskTerminal.test.ts` +2：`initialPrompt` 落进 tab data；两个都给时 `taskCommand` 赢。
- `TerminalViewBase.initialPrompt.test.tsx`（新，3 条）：`pi\r` → bracketed paste → 单独 `\r` →
  回调一次；有 `taskCommand` / 无 `tabAgentId` 时**零写入**。
- 变异验证（两次，转红后还原）：`planAgentSessionLaunch` 恒返回 `prefill` ⇒ 4 条红；
  `pasteIntoAgent` 去掉 bracketed paste ⇒ Base 用例红。
- 全量：`npx vitest run` **8233 passed（878 文件）**；`pnpm check:quick` **30/30**。

### 未做（记录在案）

- 编辑器工具栏的 AI 动作（`useFileEditorState.sendAfterBoot`）**刻意**继续用 headless
  `prompt_args`：那是「一次性问答」语义（不去占一个 TUI），与「开会话」不是同一档。
- 已有的 `single` 执行记录不会因终端退出而更新状态（没有 terminal-exit → run 快照的同步链路）；
  本次修的是「点下去看得见 agent」，状态闭环仍属后续。

---

## 追加（2026-11-27）：执行区（Runs）的层级与密度重排

> 用户反馈「这个界面太丑了，然后交互也不好用」。诊断是**层级 + 密度**，不是配色。

| 问题（截图可见） | 修法 |
| --- | --- |
| 五个同色同高控件平铺，换行后看不出谁配谁 | **一组 = 一个动作 + 它的选择器**（`role="group"` + 共用一条边框 `rounded-r-none` / `rounded-l-none border-l-0`） |
| 按钮文字长（`Run with agent` / `Dispatch to team`） | 可见 `▶ Run` / `⇥ Dispatch` / `Flow`，`aria-label` 保持完整（可见文字是名字前缀，label-in-name 成立 → 既有用例零改） |
| 每档理由各占一整段正文 | 收成**一行元信息**：`ul aria-label="Unavailable reasons"` + `flex-wrap` + `text-micro`，每句 `li`、`·` 分隔、超长 `truncate` + `title`；文案本身也缩短 |
| 记录是两行浮块 + `gap-1`（一条 ~90px） | **一个块**：`divide-y` + 外框；行是**单行**，元信息 `shrink-0`、只有摘要 `flex-1 truncate` |
| 右侧 `size="sm"` 实心 Open 比摘要还重 | 降到 `variant="ghost" size="xs"`（`h-7`） |
| `toLocaleString()` 19 字符且随时区变宽 | `formatCapturedAt` → 固定宽度 `MM/DD HH:mm`（`tabular-nums`，ISO 在 `title`） |
| 标题只有 `Runs` | `Runs (N)`（空列表不显示计数） |

### 测试账（追加）

- 新增 `components/__tests__/WorkItemRunsActions.test.tsx`（7 条）：两个 group / 可见文字是名字前缀 /
  三档可见（Flow 恒置灰 + title）/ 理由同容器三句 / 点击与选择器回调 / 无项目置灰。
- `WorkItemRunsSection.test.tsx` +3：列表 `divide-y` 且无 `gap` / 行 `items-center` 非 `flex-col` /
  标题带计数。
- `runFreshness.test.ts` 改写 1 + 新增 1：`MM/DD HH:mm` 固定形状（按本地分量算期望，与时区无关）
  + 非法时间占位符 `—`。
- 有意识改写的存量断言（2 处，都是文案随排版收紧）：`'· Stale'` → `'stale'`；
  `Run flow…` 仍是可访问名（可见文字变 `Flow`）。
- 变异验证（2 次，转红后还原）：列表去掉 `divide-y` 改回 `gap-1` ⇒ 「一个块」红；
  去掉两个 `role="group"` ⇒ 分组用例红。
- `pnpm check:quick` **30/30**；`npx vitest run src/features/work-items src/app` **786 passed**。
