# Debug Console 多目标会话切换 · 技术设计

## 1. 已确认决策

- 同一项目内允许多个 DAP session 同时存活；新启动目标不再停止或覆盖旧目标。
- Debug header 的现有 `DebugSessionBadge` 区域承载 session 列表选择器，不新增 Debug 页面 tab。
- 选择器切换的是完整 session 上下文：状态、调用栈、变量、选中帧、停点、错误、Rerun 意图和 Console 输出。
- Stop / Continue / Pause / Step / Rerun 均以显式 `sessionId` 为目标。
- 后台 session 的 stopped / output / error / terminated 事件只更新自身，不抢占当前选择；新创建的 session 自动选中。
- 切换项目沿用现有生命周期：静默停止离开项目的全部 live session；前端保留它们的终态快照、输出和 Rerun 意图，返回项目后可查看但不会重新变成 live。
- 普通 Run entry 及 Task Console 不改行为。
- 本任务不做跨应用重启的 Debug 历史持久化，也不新增清理历史 session 的 UI；Console 行仍按 session 有界保留。

## 2. 当前问题与边界

当前前端把 `session`、`frames`、`variables`、`location`、`generation`、`error`、`lastLaunch` 和 Console 行作为全局单槽；`start` 在启动前复位该槽。Rust registry 虽然以 `sessionId -> ManagedSession` 保存多个条目，但 `launch_session` 先 `take_project`，因此同项目新启动会停止旧会话。事件 payload 已经带 `sessionId` 和 `projectId`，控制、栈、变量、求值 API 也已按 `sessionId` 寻址。

改动边界是：

1. 后端取消“每项目一个 live session”的启动替换策略，保留 registry 的按 ID 所有权与按项目批量清理。
2. 前端把所有会随调试上下文变化的状态迁移到 `sessionId` keyed record；页面只投影当前项目的选中 record。
3. 断点用户意图仍是项目级唯一真相，但实时下发和启动下发必须对该项目的每个 live session 分别执行；某个适配器的 verified/remap 结果不得覆盖项目意图或其他 session。
4. 无 session ID 的启动前诊断单独放在项目 pending/diagnostic 区，不借助全局可变 `consoleProjectId` 给后续 session 盖错归属。

前端的 session record 是 UI 的事件快照、栈/变量缓存与历史展示状态，不是后端资源所有权的影子副本。所有 Stop / Control / Stack / Variables / Evaluate 仍通过 API 询问后端；项目回到前台时通过 list API 补齐当前 live session。

## 3. 前端状态模型

### 3.1 Session record

在 `src/features/runner/store/debug/types.ts` 定义 session-local 状态，建议形态如下：

```ts
interface DebugSessionRecord {
  info: DapSessionInfo;
  createdSeq: number;
  frames: StackFrameDto[];
  variables: VariableDto[];
  selectedFrameId: number | null;
  location: StopLocation | null;
  locationSeq: number;
  generation: StopGeneration | null;
  childrenByRef: Record<number, VariableDto[]>;
  expandedRefs: Record<number, boolean>;
  loadingRefs: Record<number, boolean>;
  varErrors: Record<number, string>;
  consoleLines: ConsoleLine[];
  error: string | null;
  lastLaunch: DebugLaunchIntent | null;
}
```

`DebugSessionSlice` 增加：

```ts
sessionsById: Record<string, DebugSessionRecord>;
selectedSessionIdByProject: Record<ProjectId, string | null>;
launchingProjects: Record<ProjectId, boolean>;
projectDiagnostics: Record<ProjectId, ConsoleLine[]>;
```

`createdSeq` 只负责前端确定性排序，不能把 Rust `HashMap` 枚举顺序当成最近启动顺序。`selectedSessionIdByProject` 是 UI 选择，不是后端资源镜像；选择动作必须校验 session 存在且归属项目。旧项目记录保留，项目切换不删除。

禁止继续保留 `session`、`frames`、`variables`、`location`、`generation`、`consoleLines`、`lastLaunch` 等第二份 root alias。所有消费侧迁移到 session selector，避免切换后出现两个真相。

### 3.2 Selector 与 hook

在 `src/features/runner/store/debug/sessionSelectors.ts`（或等价的 runner 内部公开选择模块）集中定义：

- `sessionsForProject(state, projectId)`：按 `createdSeq` 排序，包含 live 与终态记录。
- `selectedSessionIdForProject(state, projectId)`：验证当前 id；无效时回退该项目最近记录或 `null`。
- `selectedSessionForProject(state, projectId)`：返回当前 record。
- `isLiveDebugSession(info)`：继续沿用现有 live 判定。

`useVisibleDebugSession` 改为只投影当前项目选中 record 的 `info`；新增 runner 内部 hook 返回完整选中 record，供 `DebugPanel`、Frames、Variables 使用。编辑器跨 feature 仍只通过 `useStopLocation` 消费停点，不直读 debug slice。

### 3.3 启动前输出与错误

启动前没有 `sessionId`，因此：

- 每个项目同一时刻只允许一条启动链，使用 `launchingProjects[projectId]` 防止重复启动；启动完成后即可再次启动另一个目标，两个已创建 session 并行运行。
- `beginLaunch(projectId)` 创建项目 pending 上下文；`pushLaunchConsole(projectId, ...)` 写入 pending 行。
- 启动成功得到 `DapSessionInfo` 后，将 pending 行转入新 record；如果 DAP 事件先于 IPC 返回创建了 placeholder record，则按 `sessionId` 合并元数据和 pending 行。
- 启动失败不修改任何旧 record；pending 行保留在 `projectDiagnostics`，错误只归项目诊断。
- session 已存在后所有输出必须使用 `pushSessionConsole(sessionId, ...)`，不能再通过全局 `claimConsole` 推断归属。

### 3.4 Session transition 语义

- 注册新 session：写入 `sessionsById`，选择该 session，打开 Debug panel；不会 reset 其他 record。
- 非当前 session 的事件：只更新目标 record，不修改 `selectedSessionIdByProject`，不改变当前页面 tab。
- 当前 session 的 output/error：保留现有打开 Console 的用户体验，但不能改变 session 选择。
- `continued`：使该 record 的当前停点代际失效，清除有效停点与变量展开上下文；不会触碰其他 record。
- `stopped`：只为该 `sessionId` 开始新代际并刷新栈/变量；刷新函数捕获 `sessionId`，所有 await 后校验 record 仍存在且 generation 相同。
- `terminated` / 手动 stop / 项目切换 stop：更新该 record 的终态并使 generation 失效；保留最后的 frames、variables、selected frame、location 快照和 Console，供终态查看。`useStopLocation` 仍只在 session 状态为 `stopped`/`starting` 时向编辑器提供有效停点，因此终态不会继续画黄线或抢光标。
- 选择终态 record 时 toolbar 全部按终态禁用；历史 frames/variables 可见但不再发起 live DAP 请求。
- Stop 等动作在调用前捕获当前 `sessionId`，await 后不得重新读取“当前选择”决定目标。

## 4. Rust DAP 契约

### 4.1 Registry 与启动

涉及 `src-tauri/src/dap/launch.rs`、`manager.rs`、`sessions/registry.rs`：

- 删除 `launch_session` 开始处的 `take_project` + `shutdown`。新 session 握手成功后独立插入 registry；启动失败不得修改已有 session。
- registry 新增按项目返回 `Vec<Arc<DapSession>>` 的快照方法，保留 `take_project` 作为项目切换/关闭的批量清理能力；所有 `info()` / `shutdown()` await 都在 registry 锁外。
- `first_for_project` 只服务单 session 语义，应删除并将断点同步改为项目 fan-out。
- `DapManager::list_sessions(project_id)` 与 `dap_list_sessions(project_id)` 返回指定项目当前 registry 快照。前端用它补齐 live session；终态历史仍由前端本次应用生命周期持有。
- `dap_get_session` 若完成迁移后无生产调用方则删除命令、manager 方法、前端 wrapper 和孤立测试；不要保留仅为兼容的无调用 API。
- `DapSessionInfo`、`DapEventPayload` 的 `sessionId`/`projectId` wire 字段保持不变。

### 4.2 Session 事件与生命周期

`events.rs` 已经从每个 `DapSession` 发出带身份的 payload，不需要另造事件名。前端按 `sessionId` 路由：

- `stopped`、`continued`、`output`、`session` 和状态事件均只写对应 record。
- 非终止事件可在启动响应前创建最小 record；IPC 返回后补齐 `projectPath`、`configName`，不能用旧 session 覆盖它。
- 终止事件不创建未知 record，避免迟到旧事件凭空造历史。
- 后端显式 stop 仍按 ID `take` 后走唯一 `ManagedSession::shutdown`；项目切换由前端枚举该项目 live IDs 调用 `dap_stop_session`，或在已有批量清理入口中复用同一逻辑。其他项目不受影响。

### 4.3 断点 fan-out

断点用户意图继续由 `BreakpointStore` 按 project/file 保存，磁盘格式不变。变化只在应用层：

- `set_breakpoints` 不再只接受/使用一个 `active_session_id`。它先写入项目全量意图，再获取该项目 live session 快照，对每个 session 独立执行 source translation 和 `setBreakpoints`。
- `set_breakpoints_muted` 的 `sync_to_session` 改为 `sync_to_sessions`，每个 session 都收到 effective 全集；一个 session 失败不能阻断其他 session。
- 每个 session 使用自己的 adapter kind、执行单元根和翻译上下文；不得复用另一个 session 的适配器路径或 verified 结果。
- 适配器下发失败写入对应 session Console/日志并继续 fan-out；项目用户意图已经写入，不因为单个适配器失败回滚。IPC 返回口径应改为项目意图快照或明确的逐 session best-effort 结果，不能让前端把一个 session 的回显合并成全项目真相。
- 前端 `breakpoints` / gutter 继续展示项目级用户意图（enabled + muted）；适配器 verified/remap 属 session 应用状态，至少不能写回 `breakpoints[projectId]` 覆盖其他 session。若实现本轮需要展示 remap，单独以 `sessionId` keyed application map 保存，禁止复用项目意图 map。
- 启动路径 `launch_session` 已经从项目断点快照为新 session 构造适配器载荷，移除项目级替换后仍需保留这一独立执行。

## 5. Java 与语言扩展状态

`src/features/runner/store/javaDebugStore.ts` 当前的 `backendLabel`、`zeroTestReported` 是 session 状态，必须改成 `sessionId -> value`；`hostFallbackProjects` 保持项目级记忆。

- `startJavaAttach` / `startJavaDebug` 的 backend label 在 session 建立后写入对应 ID；建立前的 host/JDTLS 标注放入 pending launch，成功后迁入 record。
- `DebugHooks.inspectConsoleLine` 增加不透明 `sessionId` 上下文；Java 的“0 tests found”闩锁按 session 记录，终止动作调用 `stop(sessionId)`。
- `DebugPanel` / `DebugVariablesPane` 读取当前 selected session 的 Java backend label；`Retry JDTLS` 只清除项目 fallback 记忆并写项目诊断，不把其他 session 的 label 清空。
- Go/Rust 等无 session-local 专属状态的语言不新增全局分支。

## 6. UI 结构

`DebugSessionBadge` 扩展为纯展示的 session selector：

- 继续占用 Debug header 当前 badge/`No session` 区域。
- 使用现有 `src/ui/Select.tsx` 或等价 Radix 选择原语，列表项包含状态点、配置名和必要的短标识；支持键盘、`aria-selected`、空列表 placeholder。
- 不新增页面级 tab；现有 `Frames & Variables` / `Console` / `Breakpoints` 保持不变。
- `DebugPanel` 传入当前项目 session 列表、selected id 和 `onSelectSession`；选择动作只改变 project-local selected id。
- `DebugFramesColumn`、`DebugVariablesPane`、Console pane 从选中 record 读取数据；后台 record 更新不会串入当前视图。
- Toolbar 的 `control/stop/rerun` 显式带 selected `sessionId`；Rerun 生成新 record并自动选中，旧 record保留。
- error 横幅优先显示 selected record 的 session error；无 session ID 的启动诊断显示项目诊断。跨项目均不显示。

## 7. 项目切换与编辑器停点

- `useDebugSessionLifecycle` 改为枚举所有 `sessionsById`，对离开项目的 live record 逐个静默 stop；不要只 stop 一个全局 `session`。
- `useStopLocation` 从当前项目 selected record 投影 `{location, locationSeq, status}`；编辑器两个消费者仍只读该 hook，保持单一门控。
- `useEditorViewSnapshot` 的停点恢复改读 selected record 的公开 selector；断点仍读 project intent。检查并迁移所有 `s.session` / `s.location` / `s.frames` 直接读取。
- 返回项目时 selected id 仍按 project 保留；如果后端没有 live session，列表展示保留的终态历史，不能伪造 running。

## 8. 关键风险与处理

- **Java/JDTLS 多连接能力**：registry 能多存不等于 adapter 一定允许同项目多 session；FakeAdapter 覆盖 Neeko 路由，Java 需要至少一个真实契约/失败路径测试，不能默认为单 JDTLS 连接可无限复用。
- **启动事件早于 IPC 响应**：必须先按 session ID 建 placeholder，再补元数据；测试乱序，否则旧单槽问题会复现。
- **同一项目不同 worktree**：断点翻译必须使用各 session 的执行上下文；如现有 `DapSession` 没有足够上下文，应在 registry/session 创建时补最小字段，而不是在消费侧按 project 根猜路径。
- **终态快照与有效停点不同**：历史 location 可以保留，但公开停点 hook 必须按状态过滤，避免编辑器把终态当 live。
- **资源释放**：项目切换 stop 必须覆盖全部 live IDs，且 stop 与 terminated 竞态幂等；重复 stop 的 NotFound 不能删除或污染另一条 record。
- **应用重启**：不承诺恢复终态历史；启动时只通过 list API 发现后端仍存活的 session。

## 9. 回滚边界

- 前端可先保留旧 session 单槽的 UI 组件样式作为 presentation fallback，但不得恢复全局 session 状态；状态迁移完成前不切换后端启动策略。
- 后端可独立回滚“移除 `take_project`”与多 session list，但必须同时回滚前端 selector 的“同项目多个 live record”验收，避免前端显示无法控制的历史。
- 断点 fan-out 若发现某 adapter 不支持并行，应保留项目用户意图和 Console 诊断；不得恢复“下发到 registry 第一条 session”的隐式选择。
