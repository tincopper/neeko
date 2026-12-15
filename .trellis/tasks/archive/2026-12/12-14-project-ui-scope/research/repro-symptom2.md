# 症状 2 的真实触发点（静态锁定，2026-12-14）

## 为什么初判漏了

第一轮 grep 只找了 `useBottomPanelStore.getState().openPanel(`，漏掉 debug store 内部的
**切片自调用** `get().openPanel(...)`（`panelSlice` 是同一 store 的切片，`get()` 就是
`DebugStore`）。补全后 debug 的 ensure 调用点不是 1 处，而是 **6 处**。

## 全量调用点（`openPanel` 语义 = 确保态）

| 调用点 | 触发时机 | 是否数据流回放 | 分类 |
|---|---|---|---|
| `runner/exec/launch.ts:154` | 用户点 Debug | 否（新起点） | `beginFlow` |
| `runner/store/debug/sessionLaunch.ts:106`（`registerSession`） | 会话建立（含 attach） | 否（新起点） | `beginFlow` |
| `runner/store/debug/sessionLaunch.ts:171` | adapter 缺失，启动失败 | 否（新起点 + 错误可见） | `beginFlow` |
| `runner/store/debug/sessionSlice.ts:76` | launch 失败 | 否（新起点 + 错误可见） | `beginFlow` |
| `runner/store/debug/sessionSlice.ts:111`（`setPanelError`） | 面板要显示错误 | 否（错误可见） | `beginFlow` |
| **`runner/store/debug/eventsSlice.ts:99`** | **每条 DAP stdout/stderr 输出** | **是** | **`openPanel`（尊重否决位）** ← 缺陷本体 |
| `runner/store/javaDebugStore.ts:103` | Java debug 启动失败 | 否 | `beginFlow` |
| `lsp/hooks/quickFixMenuActions.ts:86` | 用户点 `View Problem` | 否 | `beginFlow` |
| `shared/store/taskStore.ts:482` | 复用同 config 的运行中会话 | 否（用户点了 Run） | `beginFlow` |
| `shared/store/taskStore.ts:515` | 重跑已结束会话 | 否（用户点了 Run） | `beginFlow` |
| `shared/store/taskStore.ts:546` | 新建 run | 否（用户点了 Run） | `beginFlow` |
| `shared/store/taskStore.ts:652` | `openLspLogConsole`（复用） | 否（用户点击） | `beginFlow` |
| `shared/store/taskStore.ts:674` | `openLspLogConsole`（新建） | 否（用户点击） | `beginFlow` |
| `shared/store/taskStore.ts:746` | git console（复用） | 否（用户发起命令） | `beginFlow` |
| `shared/store/taskStore.ts:767` | git console（新建） | 否（用户发起命令） | `beginFlow` |

## 缺陷本体

`src/features/runner/store/debug/eventsSlice.ts:97-100`：

```ts
if (output.category === 'stdout' || output.category === 'debug' || output.category === 'stderr') {
  const owner = get().sessionsById[id]?.info.projectId;
  if (owner) get().openPanel(owner, 'console');   // ← 每条输出都"确保"面板打开
}
```

**每一条 DAP 输出行**都会给该会话所属项目下一次「打开面板」命令。于是一条仍在跑的
（或正在被 `stopSilent` 收尾的）B 项目会话，只要吐一行 stdout，就会把 B 的
`ownerByProject['B']` 重新写回 `'debug'` —— 用户之前的关闭被覆盖。

这与用户报告的时序**完全吻合**：`useDebugSessionLifecycle` 在切离 B 时异步 `stopSilent`，
停进程期间仍有输出事件到达 ⇒ B 的槽位被重新占用；用户切回 B 时看到面板又开着。

`console` 一侧同因：同一函数写的是同一格，只是 `panelTab` 不同。

## 结论

- 机制（`bottomPanelLocked` 否决位）**不变**。
- 分类只需一处降级：`eventsSlice.ts:99` 用 `openPanel`（尊重否决位），其余全部 `beginFlow`。
- 不需要手工复现（原计划 Step 0 的临时 `console.trace` 可以取消）：调用链是静态确定的，且
  `eventsSlice` 的测试可在不跑真机的前提下直接断言「输出不得重开面板」。

## 附带发现（本任务内一并处理）

`javaDebugStore.ts:103` 也走 `debug.openPanel(...)`，说明 Java 侧复用同一 debug store 切片。
改造 `panelSlice` 的签名时**不能**只改 debug 主路径，`javaDebugStore` 必须同步（tsc 会报，
但要在 implement 里显式检查，避免它被当成"顺手改"而漏掉测试）。
