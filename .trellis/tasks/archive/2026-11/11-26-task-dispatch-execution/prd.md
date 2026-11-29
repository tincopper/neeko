# 修复任务创建后的 Agent/team 分发执行

## Goal

用户在 Tasks 中创建本地工作项后，可以打开详情，明确选择一个 Agent 直接执行，或选择队长 Agent 创建一个新团队并把工作项交给队长拆分执行。详情中的执行记录显示真实的启动结果、状态和错误，并能回到对应的终端或团队面板。

本任务聚焦 Local WorkItem 的执行桥接。GitHub/GitLab/Linear 等外部工作项继续遵循现有 Provider 能力边界，不在本任务中扩大写入能力。

## Scope decisions

- 同时保证 `Run with agent` 和 `Dispatch to team` 两条路径可用。
- `Dispatch to team` 每次创建一个新团队，用户选择队长 Agent；本期不支持复用已有团队，避免引入团队选择、容量复用和归属冲突策略。
- 工作项创建本身不自动启动进程。执行是用户在详情中的明确动作，避免保存工作项时产生意外终端或团队。
- 复用既有 `start_team_session`，增加可选的 `initialPrompt` 上下文前置；不新增 `team_dispatch` 命令。队长继续通过现有 MCP `task_create` / `team_spawn` / `team_wait` 机制拆分和驱动 `TeamTask`；Tasks 面板不直接写团队任务，也不复制团队板。
- 不实现 Flow 引擎，不做外部 Provider 写回，不改 `TeamTask` 数据模型。

## Confirmed facts

- [src/features/work-items/components/WorkItemRunsSection.tsx:39](/Users/tomgs/RustroverProjects/neeko/src/features/work-items/components/WorkItemRunsSection.tsx:39) 目前只有 `Run with agent` 接通；`Dispatch to team` 被禁用，并显示依赖团队侧接线的原因。
- [src/features/work-items/hooks/useRunSingleWorkItem.ts:1](/Users/tomgs/RustroverProjects/neeko/src/features/work-items/hooks/useRunSingleWorkItem.ts:1) 的单 Agent 链路已具备：读取 Agent 配置、渲染工作项指令、创建终端 tab、写入 `WorkItemRun`。
- [src-tauri/src/work_items/commands.rs:161](/Users/tomgs/RustroverProjects/neeko/src-tauri/src/work_items/commands.rs:161) 的 `work_item_run_record` 当前只允许 `mode = single` 且 `ref.kind = session`，`team` 记录没有合法写入口。
- [src-tauri/src/agent/team/commands.rs:138](/Users/tomgs/RustroverProjects/neeko/src-tauri/src/agent/team/commands.rs:138) 已有 `start_team_session`，可以完成项目/工作区校验、创建团队、启动队长 PTY 并返回团队与会话标识，但入参没有工作项上下文。
- [src-tauri/src/agent/team/mcp/schema.rs:127](/Users/tomgs/RustroverProjects/neeko/src-tauri/src/agent/team/mcp/schema.rs:127) 规定团队任务由队长通过 `task_create` 写入任务板；因此 WorkItem 不应直接写入 `TeamTask`，应通过队长会话上下文驱动。
- [src-tauri/src/agent/team/execution.rs:1219](/Users/tomgs/RustroverProjects/neeko/src-tauri/src/agent/team/execution.rs:1219) 的团队成员启动路径已经具备 MCP 凭证、角色 preamble、PTY 与工作区归属处理；新增桥接应复用该路径。
- [src/features/work-items/components/WorkItemDetail.tsx:179](/Users/tomgs/RustroverProjects/neeko/src/features/work-items/components/WorkItemDetail.tsx:179) 只在 Local WorkItem 分支渲染执行区；外部 Provider 详情不应在本任务中伪造执行能力。
- [src-tauri/src/lib.rs:241](/Users/tomgs/RustroverProjects/neeko/src-tauri/src/lib.rs:241) 是 Tauri 命令的单一注册入口；新增团队分发命令必须在域模块、注册入口、前端 API 同步接线。
- `WorkItemManager::record_run` 已支持 `RunMode::Team` 的领域数据形状，当前缺的是独立的生产写入方；`TeamManager` 已提供团队和任务计数读取，可用于刷新轻量快照。

## Requirements

### R1. Local WorkItem 可直接派给 Agent

保留并验证现有单 Agent 行为：用户在详情选择有效 Agent 后，启动当前 Workspace 的终端，把 `renderWorkItemInstruction` 生成的工作项上下文作为指令前置，并写入 `single/session` 执行记录。Agent 不存在、无命令、无项目、终端配额不足或记录写入失败时显示可读错误。

### R2. Local WorkItem 可派给新 team

详情面板提供队长 Agent 选择和可用性状态。用户确认后，系统必须在当前项目和当前 Workspace 单元创建新团队、启动队长会话，并把与单 Agent 相同的工作项指令投递给队长；队长继续使用现有 MCP 机制拆分和分发团队任务。

### R3. 执行记录与执行域保持单向引用

团队执行记录保存 `mode = team`、`ref.kind = team`、团队 id 和轻量快照。WorkItem 域不复制 `TeamTask`、成员、会话正文或团队板，不向 `TeamTask` 增加 WorkItem 外键。保留现有 single 专用 `work_item_run_record` 的政策闸门，增加单独的 team run 记录入口；该入口只记录已经由团队 launch service 成功创建并启动的团队引用。

### R4. 状态与错误诚实可见

团队创建、队长启动、工作项上下文投递、执行记录写入任一步失败都必须保留实际错误或部分成功警告。已创建但队长未启动的团队保持可查询；已启动但记录失败时不得伪造一条成功记录。团队不存在时，手动刷新后的记录显示 `unknown`，不得改写成 `failed`。

### R5. 可回到执行目标

单 Agent 记录可以打开仍存在的终端 tab。团队记录可以打开对应团队面板，并按团队自身保存的项目与 Workspace 身份定位；切换项目或 Workspace 后不得用当前激活项目替代团队身份。目标不存在时按钮置灰并说明原因。

### R6. 手动刷新快照

打开详情和点击刷新时，team run 重新向团队域读取轻量状态，并更新 WorkItemRun 的快照；不自动轮询，不把快照当作完成判定。团队完成只在任务板明确全部完成时显示 `done`，未完成或尚未有任务时保持运行态。

### R7. 边界与兼容

不得改变现有 TeamTask 数据模型或团队板的任务创建权；不得实现 Flow；不得把外部 Provider 写操作或自动回写 GitHub/Linear 纳入本任务。单 Agent、已有团队面板、团队 MCP 与 Local WorkItem CRUD 的既有行为保持兼容。

## Acceptance Criteria

- [x] 创建 Local WorkItem 后，打开详情即可选择有效 Agent，启动带工作项上下文的当前 Workspace 会话。
      （既有 `useRunSingleWorkItem` 未改，回归用例仍绿。）
- [x] Agent 缺失、无命令、无项目、终端配额不足和记录落库失败均有可见、可理解的错误反馈，且不会留下虚假的成功记录。
- [x] 详情中的 `Dispatch to team` 不再无条件 disabled；队长候选来自后端 `team_launchable_agents(role=lead)`，选择有效队长后通过 `work_item_team_dispatch` 调用 `team::launch::start_team`，创建新团队并启动队长会话。
- [x] 队长收到与单 Agent 相同的工作项指令（同一个 `renderWorkItemInstruction`），且团队上下文包含队长已有的项目根、Workspace 和 MCP 身份；队长能通过现有 MCP 继续拆活。
- [x] 团队分发写入 `WorkItemRun(mode=team, ref.kind=team)`，记录包含可寻址的团队 id 与轻量状态快照；不会复制 TeamTask 或成员明细。
- [x] 团队创建、队长启动、上下文投递、执行记录写入任一步失败时，UI 显示实际错误或部分成功警告；已创建但队长未启动的团队保持可查询。
      （建队前失败 → `Err`；投递/记录失败 → 成功 + `warning`，团队 id 照常返回。）
- [x] 执行记录列表按创建时间显示 team 状态；手动刷新时团队任务全部显式完成才显示 `done`，团队被删除后显示 `unknown` 而不是 `failed`。
- [x] team 执行记录的 Open 动作可激活正确项目/Workspace、打开 Team 面板；跨项目/Workspace 操作不会把终端或团队错误落到当前激活项目。
- [x] 新增前后端单元/组件测试覆盖成功路径、无效队长、团队启动失败、上下文投递失败、team 记录失败、团队被删除以及 IPC 命令注册；相关现有测试保持通过。
