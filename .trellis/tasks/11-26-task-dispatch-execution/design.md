# Tasks → Agent/team 分发技术设计

## 1. 目标与边界

本任务把 Local WorkItem 的执行桥接补成可用闭环：

```text
WorkItem 详情
  ├─ single → 当前 Workspace 的任务终端 → WorkItemRun(session)
  └─ team   → 新团队 + 队长 PTY(initialPrompt) → WorkItemRun(team)
                         └─ 队长经 MCP 创建 TeamTask / spawn / wait
```

`WorkItem` 是人的工作意图，`TeamTask` 是队长运行时拆出的执行单元。二者不合并、不互相加外键。跨域编排放在 `src-tauri/src/app/`，因为 `work_items` 和 `agent::team` 都不能反向依赖对方；前端跨域动作经过 `src/app` wrapper / hook 接线。

创建 WorkItem 不自动派活。用户必须在详情明确选择 Agent 或队长 Agent。

## 2. 事实与调用契约

### 2.1 单 Agent

保留现有链路：

```text
WorkItemRunsSection
  → useRunSingleWorkItem
  → getAgent
  → renderWorkItemInstruction
  → buildAgentPromptCommand
  → createTaskTerminal(active Workspace)
  → work_item_run_record(single/session)
```

`renderWorkItemInstruction` 是 single 与 team 共用的意图渲染函数。它只输出标题、id、stage、priority、assignee、labels、body 等工作项字段，不输出团队步骤。

### 2.2 Team

采用已有设计裁决：把可选 `initial_prompt` 放在团队域的内部 launch service 上，复用既有 `start_team_session` 的建队/起队长流程；WorkItem 通过应用层的 `work_item_team_dispatch` 调用这个 service，不增加直接写 `TeamTask` 的 `team_dispatch`，也不由 WorkItem 直接调用 `TeamManager::create_task`。现有 Team 面板仍使用 `start_team_session` 的兼容 wrapper；它不需要知道 WorkItem。

```text
WorkItemRunsSection
  → useRunTeamWorkItem
  → fetchLaunchableAgents('lead') / selected lead agent
  → renderWorkItemInstruction(item)
  → work_item_team_dispatch IPC
  → app::work_item_dispatch
       ├─ resolve WorkItem + project / Workspace identity
       ├─ team::launch::start_team(initialPrompt)
       │    ├─ existing endpoint / project / workspace / admission checks
       │    ├─ create_team_with_lead
       │    ├─ start_member(lead) → PTY + MCP identity + role preamble
       │    └─ deliver initialPrompt through MemberExecutor
       ├─ record team WorkItemRun (or partial-success warning)
       └─ return TeamSession + run + warning
  → openTeam(teamId) + open leader terminal through existing app callbacks
```

`initialPrompt` 是一次性的用户工作项上下文，追加/投递到队长启动会话的**用户输入通道**；它不替代角色 preamble。角色 preamble 仍由 `plan_member_spawn` 根据已落库队长成员生成，保证队长知道自己是队长、拥有 MCP 工具和任务板规则。前端 WorkItem 路径调用的是 `work_item_team_dispatch`，因此可以拿到 team id、run 和部分成功 warning；不把这类部分成功压缩成现有 `start_team_session → TeamSession` 的二值结果。

后端不应把 WorkItem 指令塞进 `Team::name`、`TeamTask`、角色 preamble 或 MCP 配置：这些字段各自有稳定语义和长度/安全判据。

## 3. 后端边界与数据流

### 3.1 团队 launch service 与 `work_item_team_dispatch`

`agent/team/launch.rs` 提供内部 `start_team(input)`；`agent/team/commands.rs::start_team_session` 继续是既有 Team 面板的薄兼容入口，传入 `initial_prompt = None` 并返回原有 `TeamSession`。新增 `app::work_item_dispatch::work_item_team_dispatch` 调用同一个 service，传入 WorkItem 指令作为 `initial_prompt`，从而保留部分成功结果。

团队 launch service 继续保持以下顺序：

1. 读取 `team_surface`，无端点先拒绝；
2. 校验 `project_id`；
3. 用 `(project_id, workspace_worktree)` 解析并校验 Workspace；
4. 阻塞池中 canonicalize `project_path` 和校验 TeamConfig；
5. `plan_team`；
6. 写入团队与队长成员；
7. `start_member` 起队长；
8. 如果有 `initial_prompt`，通过已存在的团队成员投递端口向队长 PTY 写入一条**完整工作项上下文**；
9. 返回内部 `TeamStartOutcome`（`TeamSession` + 可选 delivery warning）。既有 `start_team_session` wrapper 在无初始提示时只返回 `TeamSession`；WorkItem dispatch 将 warning 和 team id 一起返回。

投递复用团队已有的 `MemberExecutor::deliver` / `delivery::route` 两笔 PTY 写入协议和 per-CLI `PtySubmit`。不能从 command 层直接拿 PTY writer，也不能复制一套 shell/终端输入逻辑。

建议把“启动后投递初始上下文”封装为 team execution 的小型编排函数或应用组合层调用；其失败必须带有 `team_id`，因为此时团队已落库、可能已启动，不能假装整次动作没有发生。推荐返回结构化部分成功错误文本：团队可查询、队长可能已启动、上下文未投递。

`initial_prompt` 需要入口长度校验。它来自 WorkItem 的正文，不能复用 `team_send` 的 2 KiB 模型消息上限并静默截断。若超过可接受的 PTY/IPC 预算，拒绝并告诉用户缩短正文或使用共享区；单次 Tauri JSON 仍遵守 2MB 边界。

### 3.2 Team Run 写入

不放宽现有 `work_item_run_record` 的 single-only 政策。新增一个专用命令/manager facade，例如：

```rust
work_item_team_run_record(
  work_item_id,
  team_id,
  run_state,
  label,
) -> Result<WorkItemRun, AppError>
```

它只接受由成功 team dispatch 产生的 `team_id`，构造：

```text
mode = Team
ref = { kind: Team, id: team_id, sub: None }
snapshot = { state: Running, label: bounded team label, capturedAt: now }
```

校验包括：工作项存在、team id 非空、team 存在、label 按现有 `RUN_LABEL_MAX_CHARS` 截断。Team run 的写入口不能允许任意前端伪造完成状态或任意 ref；它要么由 dispatch 结果驱动，要么由后端专用 team refresh 入口驱动。

### 3.3 Team 快照刷新

执行记录保存的是轻量缓存，不复制 TeamTask。新增 team refresh 路径按 `team_id` 读取：

- team 不存在 → `unknown`，保留最后已知时间/记录语义，不转 `failed`；
- `task_counts.open > 0` → `running`；
- `task_counts.total > 0 && task_counts.open == 0 && task_counts.done == task_counts.total` → `done`；
- 新团队还没有 TeamTask → `running`（队长尚未完成拆分，不能把“暂无任务”当完成）；
- `failed` / `blocked` 任务存在时使用 `failed` 或由团队域定义的短标签，但不改变 TeamTask 的权威状态。

这份“完成投影”必须调用团队域已有的 `task_counts` / view 判据，不能在 WorkItem 域复制 TeamTask 状态规则。刷新只在打开详情和手动点击刷新时发生，不自动轮询。

### 3.4 前端跨域接线

`WorkItemRunsSection` 继续只负责执行区展示和动作触发，不直接 import `agent-team` 内部 store 或终端实现。通过 props 注入：

- `onOpenTeam(teamId)`：由 app wrapper 负责 `fetch/openTeam`、选择团队所属项目/Workspace、`activateView(panelView('team'))`；
- `onDispatchTeam` 或 team executor hook：负责候选 Agent、工作区地址、`startTeamSession`、记录和刷新；
- `onOpenRun` 根据 `ref.kind` 分流。`session` 保留现有 tab 逻辑，`team` 调注入的团队打开动作。

Team run 的 Open 按团队自身地址落键。若只保存 team id，打开动作必须先读 `team_list` / `team_snapshot` 得到 `projectId` 与 `workspaceWorktree`，然后复用已有 `useActivateUnit` / `TeamPanelWrapper` 口径；不从当前激活项目或 `projectPath` 前缀猜身份。

队长终端接管继续使用 `openExistingTerminalTab`，不能把后端 PTY session id 当 WorkItem run 的 `ref.id`。Team run 的 `ref.id` 是 team id；队长终端 id 仅用于当次打开。

## 4. 失败语义

| 阶段 | 结果 | UI 语义 |
| --- | --- | --- |
| 无项目 / 无 Workspace / 无队长准入 | 无团队写入 | 明确错误，不写 run |
| 建队前校验失败 | 无团队写入 | 展示后端拒绝原因 |
| 团队写入成功、队长启动失败 | 团队可查询、无有效执行上下文 | 显示部分成功/队长未启动；不写“已运行”假记录，允许在 Team 面板处理 |
| 队长启动成功、初始上下文投递失败 | 团队和队长已存在 | 显示 team dispatch 失败及 team id；不隐藏团队，不伪造完成 |
| 初始上下文成功、run 记录失败 | 团队/队长仍运行 | 显示“团队已启动但记录失败”，刷新后以真实库内容为准 |
| team refresh 找不到团队 | 运行记录保留 | `unknown`，不得变 `failed` |
| TeamTask 未完成 | 运行记录快照 | `running` / 真实短标签，不由 WorkItem 阶段或成员 idle 推断 done |

不在 team dispatch 事务中自动回滚已创建团队或 PTY。现有团队两相位契约把“已落库但执行失败”定义为可查询、可清理状态，强行回滚会丢失用户可处理的诊断对象。

## 5. 关键文件变化

### 后端

- `src-tauri/src/agent/team/types.rs`：如需，仅增加 `StartTeamSession` 内部初始提示值对象；不改 TeamTask。
- `src-tauri/src/agent/team/commands.rs`：`start_team_session` 增加可选 `initial_prompt`，复用 execution/delivery 投递。
- `src-tauri/src/agent/team/execution.rs` / `delivery.rs`：复用或抽出启动后投递的领域动作，保持 PTY 两笔协议。
- `src-tauri/src/work_items/commands.rs` / `manager.rs`：新增 team run 专用记录与快照刷新 facade；single-only 入口保持不变。
- `src-tauri/src/lib.rs`：注册新增 work-item team record/refresh 命令，并保持命令源码注册护栏。
- `src-tauri/src/app/`：仅在需要同时协调 WorkItem、Team、Terminal 的地方增加组合编排/适配，不把跨域逻辑放入任一域内部。

### 前端

- `src/features/agent-team/api/teamApi.ts`：保持既有 Team 面板的 `startTeamSession` wrapper；不让 WorkItem 直接复用它的二值返回处理部分成功。
- `src/features/work-items/api/workItemsApi.ts`：`work_item_team_dispatch` / team refresh 薄 wrapper。
- `src/features/work-items/hooks/useRunTeamWorkItem.ts`：队长选择、当前 Workspace 地址、分发、错误/部分成功、记录刷新。
- `src/features/work-items/components/WorkItemRunsSection.tsx`：team 入口与候选选择，移除无条件 disabled。
- `src/features/work-items/components/WorkItemRunRow.tsx`：team ref 的 Open 回调与 disabled 原因。
- `src/app/dock/wrappers/TasksPanelWrapper.tsx` 或新的 app hook：连接 Team 面板打开、项目/Workspace 激活与终端接管。
- `src/features/work-items/utils/workItemInstruction.ts`：保持单一意图渲染点；如需补充项目/Workspace 字段，在同一函数追加稳定字段。

## 6. 兼容与回滚

- 保留旧 `work_item_run_record` 的 single-only 校验，现有 single 数据与 UI 不变。
- 新增 team run 命令不影响已有 `work_item_run` schema；team 记录复用现有 `mode/ref/snapshot` 列。
- `Dispatch to team` 可由能力判定置灰：无项目、无 Workspace、无可当队长 Agent 时展示原因；Flow 入口继续置灰。
- 如 team 桥接不稳定，可临时将 team 入口回退为 disabled，single 与已建团队数据不受影响。

## 7. 设计取舍

- **initialPrompt 而不是直接写 TeamTask**：保持“只有队长创建 TeamTask”的授权不变量，避免新增写入方、TeamTask 外键和双真相。
- **team run 独立写入口而不是放宽 single 命令**：single 的 `session` 指针政策和 team 的启动/准入政策不同，分开能让错误组合在入口被拒。
- **组合根协调而不是 work_items 依赖 agent/team**：避免循环依赖和跨域私有实现泄漏；对应现有 `app::unit_rename`、`app::team_executor` 模式。
- **不把 TeamTask 明细镜像回 WorkItem**：避免 IPC 大载荷、状态漂移和红线 17 影子副本；详情需要时回团队域读取。
