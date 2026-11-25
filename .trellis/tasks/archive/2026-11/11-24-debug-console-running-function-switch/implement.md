# Debug Console 多目标会话切换 · 实施计划

> 任务复杂，完成 PRD/design 审阅前不开始实现。`task.py start` 后按下列顺序执行；每个阶段先补测试，再实现，相关用例确认 Red → Green。

## 1. 迁移盘点与类型/selector 契约

- [x] 扫描 runner、editor、Java、Debug 面板所有 root 单槽读写：`session`、`frames`、`variables`、`selectedFrameId`、`location`、`generation`、`consoleLines`、`error`、`lastLaunch`、`backendLabel`、`zeroTestReported`。
- [x] 在 `store/debug/types.ts` 定义 `DebugSessionRecord`、`sessionsById`、`selectedSessionIdByProject`、`launchingProjects`、项目级启动诊断和按 session ID 的动作签名。
- [x] 新增纯 selector：按 project 派生 session 列表（createdSeq 稳定排序）、校验 selected ID、返回选中 record 和 live 状态；补空值/无效选择/跨项目用例。
- [x] 迁移 `sessionVisibility.ts` / `useVisibleDebugSession` / `useStopLocation` 的接口定义和测试，编辑器停点输入仍只有 `useStopLocation` 一个公开门面。

## 2. Rust 启动与 registry 多会话

- [x] `sessions/registry.rs` 增加 project session snapshot；删除 `first_for_project`；`take_project` 保持批量所有权回收且 await 都在锁外。
- [x] `launch.rs::launch_session` 删除启动前 project-wide take/shutdown；确认启动/握手失败时新建资源正确 drop，不影响既有会话。
- [x] `manager.rs` / `commands.rs` 将 `dap_list_sessions` 改成必填 `project_id` 的项目过滤查询；移除无人消费的 `dap_get_session`、manager `active_for_project` 及注册调用。
- [x] Rust `FakeAdapter` registry 测试覆盖同项目多 session 与项目隔离；尚缺专门的双 launch 存活用例和单个启动失败不影响已有会话用例。
- [x] `dap-domain.md` 已同步：同一项目允许多条 session 并行、每条保存自己的 `ExecTarget`。

## 3. 前端 session record 与 lifecycle/actions

- [x] 重构 `sessionSlice.ts`：start/startWithConfig/debugEntry/Java entry 创建 record；成功后自动选择新 record；失败写项目诊断且保留其他 records；rerun intent 附属于创建它的 session。
- [x] Stop / Control / Rerun / set error / reset helpers 显式接受并捕获 `sessionId`；`stopSilent` 改为项目级 batch helper，结果写回每条 record。
- [x] 将 `stackSlice.ts` 的 refresh/select/evaluate、`variableSlice.ts` 的展开状态全部迁入 record；每个异步链捕获 session ID + generation + selected frame，并在 await 后验证该 record 上下文。
- [x] `eventsSlice.ts` 对 `DAP_EVENT` / status event 按 payload `sessionId` 更新；事件先到时创建非终止 placeholder；非选中事件不能切换 selection/tab；终止事件仅更新既有 record并保留快照。
- [x] `consoleSlice.ts` 改为 session-local console buffer + 项目级 pending diagnostic；保留 sys 相邻去重及每 session 有界上限，删除可变全局 `consoleProjectId` 的隐式归属。
- [x] 对 session launch/事件到达/状态事件乱序、旧事件迟到、同 frameId/ref 跨 session 冲突、stop 与 terminated 竞态补 node 环境 store tests。

## 4. 断点项目意图与 session fan-out

- [x] Rust `SessionRegistry` 暴露按项目 Arc 快照；`breakpoints/service.rs` 的实时 set 与 mute sync 对每个 session 独立翻译/下发，单 session 错误不阻断余项。
- [x] `set_breakpoints` 移除 `active_session_id` IPC 入参；返回项目持久化用户意图，不再把某一 adapter 的回显当项目事实。
- [x] 各 session 使用自身 `kind()` 与创建时捕获的 execution target/root，不按 project 根猜路径。
- [x] 前端 `breakpointSlice.ts` 不再把 verified/remap 合并回 project `breakpoints`；project store 保留用户断点意图。
- [x] Rust 双 FakeAdapter 实时/mute fan-out 专测通过（`set_breakpoints_fans_out_to_every_live_session`、`mute_sync_fans_out_to_every_live_session`）；单 adapter 路径测试保持通过。

## 5. Java 与语言 hook session 化

- [x] `javaDebugStore.ts` 将 backend label / zero-test latch 按 session ID 保存；project-level host fallback 保持原槽。
- [x] Java attach/JDTLS 启动将 backend label 与启动前输出放入 pending launch，拿到 `DapSessionInfo` 后绑定该 ID；失败路径不覆盖其他 session label。
- [x] `DebugHooks.inspectConsoleLine` 接受 opaque session context，零用例 verdict 只 stop 对应 ID。
- [x] Java session-local 状态测试：`store/__tests__/languageSessionState.test.ts` 覆盖两个 session 的 label/latch 独立与单 session 复位。

## 6. Debug header selector 与 panes

- [x] `DebugSessionBadge` 改为受控 session selector，显示配置名与状态，不改变其占据区域；空列表保留 `No session`；组件测试覆盖多 session、终态状态和选择回调。
- [x] `DebugPanel` 使用 project session list/selected record，后台事件不抢选；新 session 自动选中；项目切换 selector 只显示当前项目记录。
- [x] `DebugFramesColumn` / `DebugVariablesPane` / Debug Console 使用当前 record；终态 record 的 toolbar 控制被禁用。
- [x] Toolbar callbacks 显式传 selected sessionId；Rerun 保存门校验 workspace key，重放对应 record launch intent。
- [x] `DebugPanel.test.tsx` / `DebugPanel.variables.test.tsx` 已迁移到 session record；selector 独立测试通过。

## 7. 生命周期与跨域消费

- [x] `useDebugSessionLifecycle` 在项目切换时枚举旧项目所有 live session 并静默停止，记录保留；新生命周期测试覆盖一个项目 N sessions。
- [x] `useEditorViewSnapshot.ts` 改用当前项目 selected session selector；`useStopLocation` 投影当前项目 selected session 的有效 stop，测试已迁移。
- [x] 更新 editor stop reveal/highlight 与 `runner/__tests__/architecture.test.ts` 护栏，保持停点跨域唯一输入面及单 store 实例。
- [x] `DebugRunButton` 使用 `useVisibleDebugSession`（当前项目选中 session）判定活跃态；普通 Run entry 路径未改。
- [x] `rg` 复查生产代码不再读 root session/frames/console 状态；剩余旧字段引用集中在待迁移测试和注释。

## 8. 验收与收尾

- [x] 定点 Rust：`dap::sessions` 3、`dap::launch` 20、`dap::breakpoints::service` 8，全部通过。
- [x] 定点前端：runner + editor 全目录 174 文件 / 1810 用例通过。
- [ ] 全功能手测（需真机 dlv/lldb/Java adapter；归档时登记为遗留，见 prd.md「验收遗留」）：同一项目启动两个不同 Debug 目标；互相暂停/继续/停止；后台 session 停在断点时不抢选；切换选择恢复 frames/variables/console/error；项目切换停止全部 live 但历史可看。
- [ ] 手测 Java JDTLS / host 并行 session 的能力边界（同上，遗留），若 adapter 明确不允许并行，保留产品需求但给出明确 session 级错误而不得偷偷替换旧会话。
- [x] `pnpm check:quick` 通过（28/28 护栏 + lint_fe + lint_rust_all_targets + 改动文件单测）；Rust 侧以定点 `cargo test` 补足。
- [x] 完成后同步 `.trellis/spec/backend/dap-domain.md` 与相关前端 state/testing spec，仅记录实现确认的不变量；再跑 task validation、记录 session 并按 Trellis 流程归档。不要主动提交代码。

## 回滚点

- 后端可在单独步骤回滚 launch 替换策略，但回滚时必须同步取消“同项目两个 live session”验收，不允许留下 UI 显示两个 live 而只一条后端连接。
- 断点 fan-out 的失败策略不可回退成取 registry 第一条 session；若某 adapter 不支持并发，应给对应 session 报错并保留其余会话。
- 任何阶段不得清除用户已有断点意图、Console 历史或未提交工作区改动。
