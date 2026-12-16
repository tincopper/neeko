# 实施计划：Debug 面板四项优化

> 纯前端改动（`src/features/runner/**` + `src/styles/motion/animations.css`），后端零改动。
> 遵循 TDD：每个阶段先写失败测试，确认 Red，再实现转 Green。

## 1. 会话去重 + 历史删除

- [x] 在 `store/debug/types.ts` 增加 `deleteSession: (sessionId: string) => void`（`DebugSessionSlice`）。
- [x] 在 `store/debug/sessionSelectors.ts`（或 shared）增加 `isTerminalSessionStatus(status)`。
- [x] `store/debug/sessionLaunch.ts::registerSession`：`select === true` 时剔除同项目同名终态旧记录。
- [x] `store/debug/sessionSlice.ts` 实现 `deleteSession`（仅终态；清理选中槽位）。
- [x] 测试（先红）：
  - 同项目同名新会话注册 → 旧终态被移除；live 会话保留；不同名/不同项目不动。
  - `deleteSession`：移除终态记录并把选中回退到剩余最新；live 会话 no-op。
- [x] `components/DebugSessionBadge.tsx`：新增 `onDeleteSession`，终态项渲染删除按钮（阻止冒泡）。
- [x] `components/DebugPanel.tsx`：注入 `deleteSession`。
- [x] 测试（先红）：`DebugSessionBadge.test.tsx` 删除按钮仅终态可见、点击调用删除且不选中。

## 2. 构建/启动进度

- [x] `store/debug/types.ts`：新增 `DebugLaunchProgress`、`buildProgressByProject`、`beginBuild`、`endBuild`。
- [x] `store/debug/consoleSlice.ts`：实现 `beginBuild` / `endBuild`（幂等 delete）。
- [x] `store/debug/sessionSelectors.ts`：`isProjectLaunchBusy(state, projectId)`。
- [x] `store/debug/sessionSlice.ts`：`start` / `startWithConfig` / `rerun` 门控改用 `isProjectLaunchBusy`。
- [x] `store/javaDebugStore.ts`：`startJavaDebug` 门控改用 `isProjectLaunchBusy`。
- [x] `exec/nativeDebug.ts`：入口忙检查 + `beginLaunch` + `beginFlow('console')` + `beginBuild` + try/finally `endBuild` + 成功路径 `reset:false`。
- [x] 测试（先红）：`nativeDebug.test.ts` 忙时拒绝重入、构建中 `buildProgressByProject` 存在、结束后清除、成功路径 `reset:false`。
- [x] `components/DebugLaunchProgress.tsx`：新组件（spinner + label + elapsed + 不确定条）。
- [x] `src/styles/motion/animations.css`：新增 `debug-build-slide` keyframes + `.debug-build-indeterminate`。
- [x] `components/DebugPanel.tsx`：渲染进度条（build 优先，其次 launching），`canRerun` 纳入构建态。
- [x] `components/DebugRunButton.tsx`：busy 时禁用启动按钮并显示 spinner。
- [x] 测试：`DebugPanel` 展示进度条 + 文案；`DebugRunButton` busy 禁用（如已有测试文件，补充；否则并入组件测试）。

## 3. Console 清理

- [x] `store/debug/types.ts`：新增 `clearConsole(projectId, sessionId?)`。
- [x] `store/debug/consoleSlice.ts`：实现 `clearConsole`（项目诊断 + pending + 目标会话 consoleLines）。
- [x] `components/DebugConsolePane.tsx`：新增 `onClear` prop 与 Clear 按钮。
- [x] `components/DebugPanel.tsx`：注入 `onClear`。
- [x] 测试（先红）：
  - `consoleSlice.test.ts`：清理当前项目 + 选中会话，不动其他项目/会话与 `projectErrors`；无非选中时只清项目级；空 `sessionId` 回退选中。
  - `DebugPanel.test.tsx`：有行时显示 Clear 按钮，点击后空态出现、数据清空。

## 3.5 终态粘滞（跑完仍显示 Running）

- [x] Rust 测试先红：`termination_during_handshake_is_sticky_against_later_status_updates`
      （`FakeAdapter::start_terminated_on_configuration_done`）。
- [x] `DapSession::set_status` 终态粘滞 + 返回 `bool`；`handle_stopped`/`handle_continued` 拒绝后
      提前返回；`finish_terminated` 唤醒 `stopped_waiters`。
- [x] 前端 `eventsSlice` 终态粘滞守卫 + 测试（迟到的 session-status running、continued、stopped）。
- [x] `cargo test --lib dap::` 全绿（174 passed）。

## 3.6 回头修正：Clear 布局 + 重复启动防护

- [x] Clear 按钮从 `DebugConsolePane` 独立行移入 `DebugPanel` 标题栏（console 页签且有输出时显示）。
- [x] `exec/launch.ts::debugTarget` 项目级单飞集合覆盖 preflight→构建→启动；启动链忙时早退，不覆盖日志；
      移除 `debugTarget` 中与语言入口重复的 `beginLaunch`。
- [x] 启动链进行中隐藏旧终态会话输出（只显示 `projectDiagnostics`），避免旧输出 + 新构建行混排。
- [x] `registerSession` 对同 id「终态→live」重建 record，不继承旧 consoleLines。
- [x] 测试：双击单飞、串行重跑仍独立构建、终态 console 隐藏、sessionId 复用重置；同步 state-management spec。

## 3.7 用户澄清后的纠正（重复提交校验 + 运行不退出）

- [x] 撤掉 `DebugPanel` 启动中隐藏旧终态 console 与 `registerSession` 同名终态自动删除（不再「最新覆盖上一轮」）。
- [x] `submissionKey`（`debugTarget` 派生，经 planDebug → startWithConfig → registerSession 落 record）+
      `hasLiveSubmission` / `hasLiveSessionForConfig` 双校验；`runNativeDebug` / `debugJava` / `start` /
      `startWithConfig` 在构建/写日志前拒绝重复提交；`rerun` / Java replay 先停旧 live 再重提交。
- [x] `earlyTerminalSessionIds` 墓碑：`eventsSlice` 对未知 session 的终态事件记墓碑，`registerSession`
      消费并落 `terminated`，修复测试跑完 UI 仍 Running。
- [x] 后端 `finish_terminated` 先落终态/广播再清理 Delve 产物。
- [x] 测试：重复提交拒绝、历史保留、早期终态墓碑、nativeDebug submissionKey 拒绝；更新 useRunActions 期望带 submissionKey。

## 4. 验证与收尾

- [x] 跑受影响单测确认 Green：`pnpm vitest related <changed files>`。
- [x] 检查事项：`isProjectLaunchBusy` 未遗漏入口；`DebugRunButton` 测试夹具补齐新字段默认可空。
- [x] 收尾一次性 `pnpm check:quick`（静态检查 + 相关单测）。
- [x] 同步必要 spec 文档（如 `frontend/session-naming.md` 或 debug 相关说明有涉及则补）。
- [x] `python3 ./.trellis/scripts/add_session.py --title ...` 记录会话；不主动提交代码。

## 回滚点

- 每个阶段独立：1（store 去重/删除 + badge）→ 2（进度状态 + nativeDebug 编排 + UI）→ 3（console 清理）。
- 若进度条动画/样式触发护栏，可退回 `animate-pulse` 不新增 keyframes，功能不受影响。
