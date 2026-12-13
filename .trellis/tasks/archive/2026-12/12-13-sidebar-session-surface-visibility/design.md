# Design — 中心与右侧会话列表展示

## 1. 设计边界

本任务把“会话是否进入左侧列表”定义为前端对两份既有事实的组合投影：

1. `live_sessions` 快照回答会话身份、标题、状态和工作区；
2. `editorStore.editorLayout` 回答该会话当前是否由中心 / dock tab 承载。

不把 tab surface 写进 `SessionView`，也不把主会话关系加入 Rust 数据模型。Terminal 的 `Stopped` 恢复条目仍由后端现有契约负责。

## 2. Surface 判据

在 `src/shared/store/editorTabSelectors.ts` 增加面向 live-session 的纯派生读取面，基于所有 workspace tab 空间生成三类结果：

- 中心承载的 `SessionRef[]`：`groups.left`、`groups.right`、`pinnedTabIds` 中可解析出的 chat / terminal session；
- dock 承载的 `SessionRef[]`：`docked.left`、`docked.right` 中可解析出的 session；
- 稳定的 surface key：供 Zustand 订阅，避免每次渲染创建新数组。

每个 tab 的会话身份继续遵守现有映射：

- `agent-chat` 使用 `data.sessionId`；恢复中的 chat 额外保留 `sourceSessionId` 作为旧行映射；
- `terminal` 使用 `data.ptySessionId`；
- `file`、`diff` 等 tab 不产生 live-session ref。

左侧过滤的核心判据：

```text
listed(session)
  && team-member exclusion
  && (
       session 没有当前 tab
       || session 存在中心 tab
       || session 是既有可恢复条目
     )
  && !(session 只存在于 dock tab)
```

在实现上，`sessionsByUnit` 消费一份由 editor selector 派生的 `dockedOnly` 判据：

```text
hidden = dockedRefs.contains(sessionRef) && !centerRefs.contains(sessionRef)
```

这样同一会话同时存在于中心与 dock 时由中心优先；没有当前 tab 的停止 / 恢复条目不会因为没有 surface ref 被误删。

## 3. 共享 selector 与 hook 组合

`src/shared/selectors/liveSessionSelectors.ts` 保持纯函数，不直接读取 Zustand。为避免每个侧栏宿主各自组合：

- `useSessionsByUnit` 同时订阅 live session 快照与 editor surface key；
- `sessionsByUnit` 接受可选的隐藏 session 身份集合或等价 surface 输入；默认输入保持现有语义，方便既有纯函数测试；
- `WorktreeRowList` 不再绕过 hook 直接从 `useLiveSessionsStore` 分组，改用共享 `useSessionsByUnit`；
- `ProjectGitSection`、`ConnectionProjectCard`、`useTeamFreeWorktrees` 和 `UnitSessionList` 继续消费同一份 `Map`。

`selectLatestSessionForUnit` 增加同源的 surface 排除输入，或由调用方先应用同一份 `dockedOnly` 过滤；不能让右侧会话被种类入口重新激活。

`useUnitsWithActiveSession` 对 active refs 求交时必须忽略 dock-only ref。`useActiveSessionRefs` 本身仍保留中心与 dock 的完整“当前观察面”语义，供编辑器 / 团队当前态等既有消费者使用；左侧父行另用 surface 过滤后的集合。

## 4. Agent Chat 关闭语义

当前 Agent Chat cleanup handler 在 `src/features/agent-chat/utils/agentChatTabCleanup.ts` 中只拿到 tab，不知道 tab 原本属于中心还是 dock。扩展 tab cleanup 上下文：

```ts
interface TabCleanupContext {
  surface: 'center' | 'docked-left' | 'docked-right' | 'pinned';
}
```

`editorStore.closeTab` 在同一个状态变更前，根据 `editorLayout` 读取被关闭 tab 的 surface，再把上下文传给 cleanup handler。surface 读取必须发生在 tab 移除前，避免关闭后无法判断归属。

Agent Chat 的行为：

- 中心 tab 关闭：保留 live session 身份，不调用会注销它的取消路径；清理必须避免让现有恢复链失去 `sessionId` / native session 依据；用户之后可从左侧行重新接回 / 恢复；
- dock tab 关闭：沿用取消并注销的既有语义，右侧辅助会话不会转成左侧主会话行；
- React 视图卸载本身仍不结束会话，只有真正的 tab close cleanup 执行 surface 相关处理。

如果现有 cleanup 注册不是全局稳定安装，则在 Agent Chat 公开启动路径补齐一次性注册，确保中心 / dock 关闭语义不会依赖某个视图是否已经被懒加载过。

## 5. Terminal 兼容性

Terminal 的 PTY cleanup 和后端 `close_and_notify → Stopped` 不改。`Stopped` 行在没有当前 tab 时仍可作为恢复入口；dock-only 的 live session 只在其 dock tab 存在期间被 surface 过滤。

这样保留了既有：

- 关闭中心 Terminal 后左侧仍能点回来；
- 选择后台运行时 tab 消失但 PTY 继续运行；
- 终端自然退出时后端注销条目。

## 6. 数据流

```text
editorStore.tabs + editorLayout
        │
        ├─ selectCenterSessionRefs / selectDockedSessionRefs
        │
        └─ stable surface key
             │
liveSessionsStore.sessions ── useSessionsByUnit ── sessionsByUnit
                                                     │
                 ProjectGitSection / WorktreeRowList / ConnectionProjectCard
                                                     │
                                           UnitSessionList → SessionList
```

恢复入口仍沿用：

```text
左侧行 → useActivateSession
        → sessionTab / planSessionActivation
        → activate existing tab or recreateSessionTab
```

surface 过滤只影响左侧投影和候选选择，不改变 `SessionView` 身份，也不新增 IPC 载荷字段。

## 7. 关键取舍

- **不把 surface 写入 live session**：surface 是前端布局事实，后端不需要知道会话当前显示在哪个 pane。
- **无 tab 的恢复条目保留**：这是现有 Terminal / live-session 恢复契约的一部分；若未来要求“右侧关闭后也不保留恢复行”，需要另加关闭来源字段，本任务不扩展该语义。
- **中心优先**：同一 session 偶然被多个 tab 承载时，中心 tab 仍提供左侧入口，避免 dock 视图遮蔽主工作面。
- **active 与 listed 分离**：右侧 tab 可以是用户当前正在看的 surface，但这不等于它应该成为左侧列表行；两个 selector 不合并。

## 8. 回滚

按独立切片回滚：

1. surface selector / `useSessionsByUnit` 过滤；
2. 左侧候选、高亮和 WorktreeRowList 接线；
3. Agent Chat close cleanup surface 上下文。

任何切片回滚都不需要迁移 Rust 数据库或修改 live-session wire 契约。Agent Chat cleanup 变更回滚后，左侧 surface 过滤仍可保留；只会恢复既有的 chat close 生命周期。
