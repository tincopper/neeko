# 技术设计：Debug 面板四项优化

## 1. 会话去重与历史删除（前端 store + DebugSessionBadge）

### 数据事实

- 会话记录全部在前端 `useDebugStore` 的 `sessionsById: Record<sessionId, DebugSessionRecord>`（内存态，无持久化）。
- `sessionsForProject` 按 `createdSeq` 升序返回项目全部记录；`DebugSessionBadge` 下拉全量展示。
- 每次调试生成新的 `sessionId`，旧终态记录永不回收 → 同名测试重跑/重复点击累积多条 `Ended`。

### 设计

- **终态判定**：`status === 'terminated' || status === 'ended'`（与 `isLiveSession` 互斥）。在 `store/debug/shared.ts` 增加 `isTerminalSessionStatus`（或 `sessionSelectors`）供复用。
- **不覆盖历史**：`registerSession` 不自动删除/覆盖旧终态记录（用户可手动删除）；同名旧记录是被
  **重复提交校验**真正避免掉第二次执行后才不会产生，而不是让最新覆盖上一轮。
- **删除（用户动作）**：`DebugSessionSlice.deleteSession(sessionId)`：
  - 仅当记录存在且为终态时删除；live 会话 no-op（不产生孤儿后端会话）。
  - 从 `sessionsById` 移除；若 `selectedSessionIdByProject[projectId] === sessionId` 则置为 `null`（selector 自动回退到剩余最新记录或 `null`）。
  - 不改动其他项目/会话；不调用后端（终态会话已不在 Rust 注册表或已停止）。
- **UI**：`DebugSessionBadge` 新增可选 prop `onDeleteSession?: (sessionId: string) => void`。下拉项内终态行渲染 Trash 图标按钮（`aria-label` 含完整会话名），`onPointerDown` / `onClick` 阻止冒泡，避免触发 Radix Select 选中；点击只调用 `onDeleteSession`。`DebugPanel` 从 store 取 `deleteSession` 注入。新增 `TrashIcon`（已有 `TrashIcon` 别名）。

### 边界

- 同名 live 会话重复（理论不应发生，构建锁阻止重复启动）：不自动删除 live；由用户 stop 后再启动即被去重。
- 删除下拉当前选中项：Radix Select 的 `value` 变为回退会话 id（由 `useSelectedDebugSession` 派生），不出现空指针。
- 删除后迟到事件：`eventsSlice` 对未知 session 的终态事件已有 `return` 守卫；非终态事件可能重建占位（极端竞态），可接受。

## 2. 构建/启动进度（store + DebugPanel + runNativeDebug）

### 状态

在 `DebugConsoleSlice` 新增：

```ts
export interface DebugLaunchProgress {
  label: string;
  startedAt: number;
}
buildProgressByProject: Record<string, DebugLaunchProgress>;
beginBuild: (projectId: ProjectId, label: string) => void;
endBuild: (projectId: ProjectId) => void;
```

放进 console slice：它属于启动期反馈，与 `pendingLaunchLinesByProject` 同生命周期域。

### 互斥 / 门控

- 新增纯函数 `isProjectLaunchBusy(state, projectId)` = `!!launchingProjects[projectId] || !!buildProgressByProject[projectId]`（放 `sessionSelectors.ts`）。
- `sessionSlice` 的 `start` / `startWithConfig` / `rerun` 与 `javaDebugStore.startJavaDebug` 的门控统一改用它，确保构建期不会被第二个入口穿透。
- `runNativeDebug` 入口先检查 `isProjectLaunchBusy` → 忙则直接返回（不再二次构建/二次启动）。
- `DebugRunButton` 订阅 `buildProgressByProject` / `launchingProjects`：busy 时禁用启动按钮并显示 spinner，避免重复点击。

### runNativeDebug 流程

1. `if (isProjectLaunchBusy(debug, projectId)) return;`
2. `beginLaunch(projectId)`（清空上一轮 pending/diagnostics，作为新会话启动缓冲）
3. `beginFlow(projectId, 'console')`（打开面板 → 进度可见）
4. `beginBuild(projectId, label)` 并 `pushConsoleFor(projectId, 'sys', label)`
5. `try { build = await hooks.build(...) } catch { failDebugSession; return } finally { endBuild(projectId) }`
   - 构建完成即清除进度条；随后 `parse` / workspace 校验失败仍走原失败路径。
6. 成功路径：`startWithConfig(projectId, config, { originSource, reset: false })`
   - `reset: false` 保留 pending 构建日志，`completeLaunch` 将其并入新会话 `consoleLines`；失败则留在项目诊断中。
   - 注意 `startWithConfig` 入口门控：此时 `buildProgress` 已清除且 `launchingProjects` 未置位，它自己会在同步段立即置位（`setLaunchingFor(projectId, true)` 在首个 `await` 前），无竞态窗口。
7. `endBuild` 幂等（delete key）。

### 进度 UI

- 新组件 `DebugLaunchProgress.tsx`：`Loader2` + label + 已用秒数（1s interval）+ 不确定进度条（`h-0.5` 轨道 + 1/3 宽滑块动画）。
- 动画 keyframes 落 `src/styles/motion/animations.css`（`debug-build-slide`），遵循 styles 分层。
- `DebugPanel` 派生 `progress`：
  - 有 `buildProgressByProject[projectId]` → 用其 `label/startedAt`；
  - 否则 `launchingProjects[projectId]` → `{ label: 'Starting debug session…' }`（组件内 mount 时间兜底）。
  - 渲染位置：错误横幅之后、页签主体之前，跨页签可见。
- `canRerun` 纳入 `isLaunching || !!buildProgress`。

## 3. Console 清理

- `DebugConsoleSlice.clearConsole(projectId, sessionId?)`：
  - 目标会话 = `sessionId ?? selectedSessionIdForProject(get(), projectId)`；
  - 清空：`projectDiagnostics[projectId] = []`、`pendingLaunchLinesByProject[projectId] = []`、目标会话 `consoleLines = []`（无目标会话时只清项目级）；
  - 不动 `projectErrors`（横幅是结构化错误，不属于 console 行）、不动其他项目/会话。
- `DebugConsolePane` 新增 prop `onClear: () => void`；在输出区域顶部渲染子工具条（右侧 Clear 按钮，TrashIcon + 文案）。`DebugPanel` 注入 `() => clearConsole(projectId, selectedSessionId)`。
- 清理后 `projectConsoleLines.length === 0` → 面板自然回退 EmptyHint 空态。

## 5. 终态粘滞（Debug 会话跑完仍显示 Running）

- 根因：`configurationDone` 后进程立刻退出，`exited`/`terminated` 事件早于 `run_handshake` 尾部
  `set_status(Running)`；`tokio::spawn` 事件任务与握手任务竞争，一旦 terminated 先执行，随后被
  Running 覆盖；`terminated_emitted` 已置位 ⇒ 无第二次终止事件 ⇒ 前端永远 Running。
- 后端 `DapSession::set_status` 改为终态粘滞并返回 `bool`：终态后拒绝非终态写入（不广播）。
  `handle_stopped` / `handle_continued` 写入被拒即提前返回（不广播迟到事件）；`finish_terminated`
  唤醒等待中的 `stopped_waiters`，避免 stopOnEntry 握手白等 15s。
- 前端 `eventsSlice`：`updateStatus` 对已终态记录直接忽略；`stopped`/`continued` 分支在终态后
  提前返回（防 Tauri 事件乱序）。
- 测试：`dap/session.rs` `termination_during_handshake_is_sticky_against_later_status_updates`
  （`FakeAdapter::start_terminated_on_configuration_done`）；前端 `eventsSlice.test.ts` 终态粘滞 2 条。

## 影响面

- 前端：`src/features/runner/store/debug/{types,sessionLaunch,sessionSelectors,consoleSlice,sessionSlice}.ts`、`store/javaDebugStore.ts`、`exec/nativeDebug.ts`、`components/{DebugPanel,DebugSessionBadge,DebugConsolePane,DebugRunButton}.tsx`、新增 `components/DebugLaunchProgress.tsx`、`src/styles/motion/animations.css`。
- 后端：`dap/session.rs`（终态粘滞 + 唤醒等待者）、`dap/testing.rs`（FakeAdapter 快速退出夹具）；
  构建进度仍为前端不确定态，不新增 IPC/事件。
- 测试：`store/debug/__tests__/{sessionSlice,consoleSlice}.test.ts`、`exec/__tests__/nativeDebug.test.ts`、`components/__tests__/{DebugSessionBadge,DebugPanel}.test.tsx` 及必要的 `DebugRunButton` 测试。
