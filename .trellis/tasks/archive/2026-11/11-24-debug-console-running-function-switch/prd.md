# Debug Console 多目标会话切换

## Goal

支持多个运行函数/调试目标同时处于 Debug 状态，并能在 Debug 面板中切换当前查看与操作的调试目标，不再由新启动目标覆盖旧目标。

## Background

- 普通 Run entry 通过 `useTaskStore.runTask` 启动，并作为独立 Console session 保存；Task Console 已提供多个运行项之间的 tab 切换（`src/shared/store/taskStore.ts:459`、`src/features/task/components/TaskConsolePanel.tsx:147`）。
- Debug Console 当前只持有一个 DAP session（`src/features/runner/store/debug/types.ts:77`）。新会话启动会复位状态并清除当前项目上一轮 Console 行（`src/features/runner/store/debug/sessionSlice.ts:144`、`src/features/runner/store/debug/shared.ts:49`）；DebugPanel 按项目展示共享的 Console 行缓冲（`src/features/runner/components/DebugPanel.tsx:69`）。
- Debug header 当前由 `DebugSessionBadge` 显示当前 session 配置名；没有 session 时显示 `No session`（`src/features/runner/components/DebugPanel.tsx:151`、`src/features/runner/components/DebugSessionBadge.tsx:75`）。
- 已确认交互：后台 session 的 stopped、output、error、terminated 事件只更新自身，不自动抢占当前选择；新创建的 session 自动成为当前选择。选择器直接替换现有 badge/`No session` 区域，不新增页面级 tab。

## Requirements

- 支持多个运行函数/调试目标同时运行各自独立的 DAP session。
- 在 Debug header 的现有 session 徽标/`No session` 位置提供多目标列表选择器；选择器切换当前面板上下文，不新增独立页面或面板 tab。
- 每个 Debug session 独立保留生命周期状态、调用栈、变量、选中帧、停点、错误、启动意图及 Console 输出；切换目标时显示并操作所选 session，不覆盖其他 session 的状态。
- Stop、Continue、Pause、Step、Rerun 等面板操作只作用于当前选中的 Debug session。
- 停止/结束一个 session 不影响其它 session；切换项目时按项目隔离显示 session，不能泄漏其他项目的上下文。
- 保持现有普通 Run entry 在 Task Console 的行为不变。

## Acceptance Criteria

- [x] 同一项目连续启动两个不同调试目标后，两个 session 均保持存活且都能从 header 选择。
- [x] 在 session 之间切换时，各自的状态、frames、variables、selected frame、stop location、breakpoints application context、errors、rerun intent 和 Console 输出正确恢复且互不覆盖；后台事件不得自动切换当前 session。
- [x] 所有 toolbar 控制仅作用于当前选中的 session；停止一个 session 不终止或清除另一个。
- [x] 新 session 启动失败、单个 session 自然结束/手动停止，以及无 session 状态下的选择器显示正确，既有 session 状态遵循各自生命周期保留。
- [x] 切换项目时列表和详细状态按项目过滤；离开项目会静默停止该项目所有 live session，但各 session 的终态、输出和 Rerun 信息仍可在回到项目后查看。
- [x] UI 选择器占用现有 `DebugSessionBadge` 区域；Debug 面板仍使用原有 Session/Console/Breakpoints 页面 tab，不增加新的页面 tab。
- [x] 覆盖 session 并发启动、事件归属、切换上下文、控制目标与项目隔离的测试通过。

## Confirmed Lifecycle Decision

- 多 session 并行仅限同一项目的当前工作周期。
- 切换项目时沿用现有 `useDebugSessionLifecycle` 语义：静默停止旧项目全部仍在运行的 Debug session，不让 DAP 进程在后台继续运行。
- 已停止/已结束 session 的独立状态与 Console 历史保留，用户返回项目后可以从 header 列表选择并查看；不会把它们重新标记为 live。

## 后续发现的 UI/UX 缺陷（同属本任务验收面）

以下四条在实现后的手测/评审中被发现，均已修复并附回归测试：

- [x] **会话名可区分同名目标**：显示名带包/类/crate 作用域（`Debug test: com.acme.ArrayTest#test1`、
  `Debug test: pkg/math.TestAdd`、`Debug test: neeko::parse_simple`），Run 与 Debug 只差动词。
  规则见 `.trellis/spec/frontend/session-naming.md`。
- [x] **徽标与 Console tab 用短名投影，全名在悬停/下拉**：徽标 `ArrayTest#test1`、Console tab
  `parse_simple`；`title` 是全名（不含执行命令），下拉项不截断。
- [x] **切换会话同步编辑器源码**：有帧时用停点帧；无帧（main 会话 `stopOnEntry: false`）时用
  会话的 `originSource` 打开发起调试的文件，且**不伪造停点**（不写 `location` / `navigateGoal`）。
- [x] **Run 会话名不再显示整行命令**：`RunPlan.label` 必填，`RunTaskOptions.name` 优先于配置名；
  Debug 面板 Application entries 直跑同样走 `mainSessionLabel('Run', …)`。

评审阶段修复的四个「同一事实多个派生点」（详见 `frontend/state-management.md` 同名章节）：

- [x] `stop()` / `control()` / `clearError()` / `resetSession()` 缺参目标统一走 `activeTargetId`
  （此前 title bar 的 Stop 点了没反应、control 跨项目泄漏）。
- [x] 删除全局 `pendingConsoleProjectId` 单槽，改为 `pushConsoleFor(projectId, …)` 显式归属
  （此前两个项目并发启动会盖错 bucket）。
- [x] Rust Run 的 crate 作用域改用「文件所属 crate」探测，与 Debug 同源
  （此前 workspace member 在两个面板显示不同 crate）。
- [x] 错误横幅读结构化 `projectErrors`，不再从 `projectDiagnostics` 反推最后一条 `err`。

## 验收遗留（归档时未完成，需真机环境）

以下两项需要真实 `dlv` / `lldb` / Java adapter，本机无法验证。**代码与单测已就绪**，
遗留的只是「真机上确认 adapter 行为符合假设」这一步。归档不改变它们的待办性质。

- [ ] **全功能手测**：同一项目启动两个不同 Debug 目标 → 互相暂停/继续/停止；后台 session
  停在断点时不抢选；切换选择恢复 frames/variables/console/error；项目切换停止全部 live
  但历史可看。
- [ ] **Java adapter 并行能力边界**：JDTLS / host 两条链路并行启动时，若 adapter 明确不允许
  并发，必须给出 **session 级错误**而不是偷偷替换旧会话。

若手测发现 adapter 侧限制，回滚口径见 `implement.md`「回滚点」：不得退化成「取 registry
第一条 session」，也不得留下「UI 显示两个 live、后端只有一条连接」的中间态。
