# Design — 删除 worktree 前先清掉该单元的 live sessions

## 0. 一句话

新增一条**组合根命令** `delete_unit_sessions(workspace) -> u32`（复用 `delete_session` 的终止编排），
把「关 tab → 拆会话 → 删 worktree」的顺序写进 live-sessions 域的**一个** util，本地与远端两侧栏
都调它。

## 1. 为什么不是「把 remove_worktree 变成一个大事务」

三种候选，逐条给淘汰理由：

| 方案 | 形态 | 淘汰理由 |
| --- | --- | --- |
| A | 把 `remove_worktree` 命令搬到 `src-tauri/src/app/`，函数体里先拆会话再删树（一个 IPC） | `tools/guards/checks/check_workspace_identity.py::scan_write_command_wiring` 的扫描范围是 `src-tauri/src/git/commands/`。命令搬走后「写命令必须 status 收口」这条判据**静默失去覆盖**（判据不会报错，只是再也看不到它）—— 正是仓库最忌讳的「看起来存在的门」。要搬就得同时扩护栏范围 + 给 `app/` 的命令建台账，爆炸半径远超收益 |
| B | git 命令注入 `WorkspaceTeardown` 端口（trait 定义在 `common/`，实现放组合根） | 依赖倒置正确，但为**唯一一个**调用点引入 trait + `AppStateWrapper` 接线 + 两个单测假件；YAGNI |
| **C（选）** | 新增独立命令 `delete_unit_sessions`，前端按顺序调用；git 命令**一行不改** | 命令层各自薄（红线 6）、`git/commands` 的护栏覆盖原样保留、拆除语义只有一份（复用 `delete_session`）。代价是顺序由调用方保证 —— 用「一个 util + 两侧栏共用 + 顺序断言」把它收拢 |

选 C 还有一个正面理由：**「拆掉一个单元的全部会话」本身就是一条可复用的域动作**（团队空间回收、
无人单元的回收都会用它），它不该被埋在「删 worktree」这条路径里。

## 2. 后端

### 2.1 新命令（`src-tauri/src/app/session_lifecycle.rs`）

```rust
/// 拆除一个单元的全部 live sessions（结束进程 → 摘条目 → 删持久化行）。
#[tauri::command]
pub async fn delete_unit_sessions(
    workspace: WorkspaceSession,          // 地址（不是目标）：projectId + worktreePath
    state: tauri::State<'_, AppStateWrapper>,
    app_handle: tauri::AppHandle,
) -> Result<u32, AppError>;
```

签名取**地址对象**而不是 `(project_id, worktree_path)` 两散参：单元归属判据就是地址本身
（`check_workspace_session_addressing` 的既有口径）。`src-tauri/src/app/` 在该护栏的豁免名单里，
但形状仍按同一套走，避免「豁免 → 又长出一个散签入口」。

### 2.2 编排本体（可脱离 `AppStateWrapper` 直测）

```rust
pub(crate) async fn delete_unit_sessions_in(
    registry: &Registry, router: &TerminalRouter, chat: &AgentChatManager,
    app: Option<&tauri::AppHandle>, workspace: &WorkspaceSession,
) -> Result<u32, AppError>
```

四步，顺序不可换：

1. `let key = workspace.key();`
2. 快照过滤：`registry.snapshot()` 里 `entry.workspace.key() == key` 的 `session_id` 集合
   （**不用**前端的 `isListedSession` 口径 —— 未命名 / 无输入 / 已停止的条目也要清）。
3. **归属门（必须在任何删除动作之前）**：集合里任一条 `SessionAttribution::TeamMember` ⇒
   `Err(AppError::Conflict(...))`，一条都不动。文案独立于 `team_member_refusal()`：
   那条说的是「这条会话删不掉」，这条要说「这棵树里还有团队成员会话，先去关团队」。
4. 逐条 `delete_session(registry, router, chat, app, id)`（**复用**既有编排：归属探测 →
   `TerminalRouter::close_session` 或 `Chat` 的 `Cancel` + `unregister` → `unregister_and_notify`），
   累计真正删掉的条数返回。

失败路径：单条 `delete_session` 返回 `Err` 时**中止并把错误上抛**（不吞、不继续删下一条）。
`delete_session` 今天只在团队成员时返回 `Err`，而第 3 步已经把它挡在外面，因此这条分支是
「防御未来新增的拒绝理由」而不是可观测常态（单测钉住它）。

### 2.3 幂等与持久化

- 单元里没有条目 ⇒ 返回 `Ok(0)`，不 bump 版本、不 emit（`delete_session` 本身就是幂等 no-op）。
- 持久化行由 `unregister_and_notify` → `Registry::unregister` 删除（既有契约），
  因此「重启后孤儿行复活」被同一条路径修好，不需要额外 GC。

## 3. 前端

### 3.1 唯一实现（`src/features/live-sessions/utils/sessionRowActions.ts`）

```ts
/** 拆除一个单元的全部会话：关掉该单元的 tab 空间 → 后端结束进程并摘条目。 */
export async function deleteUnitSessions(workspace: WorkspaceSession): Promise<number> {
  closeAllEditorTabs(workspace.key);              // 关 tab + 销毁 PTY 缓存 + 清 tabs[key]
  return deleteUnitLiveSessions(workspace);       // 新 IPC
}
```

顺序与 `deleteSession` 完全一致（先撤视图、再删条目），因此不需要第三条顺序规则。
经 `src/features/live-sessions/index.ts` 门面导出（跨 feature 只允许走门面）。

`closeAllEditorTabs` 取代现有的 `cleanupTerminalsForTabKey`：后者只销毁缓存、不清
`editorStore.tabs[key]`，session 删掉后那些 tab 就是**死面板**。

### 3.2 IPC 端口（`src/features/live-sessions/api/liveSessionsApi.ts`）

```ts
export function deleteUnitLiveSessions(workspace: WorkspaceSession): Promise<number> {
  return invoke<number>('delete_unit_sessions', { workspace });
}
```

### 3.3 两个调用点

| 位置 | 改动 |
| --- | --- |
| `src/features/project/hooks/useWorktreeListActions.ts`（`performRemove`） | `cleanupTerminalsForTabKey(...)` → `await deleteUnitSessions(unit)`；其后 `removeWorktree` / 槽位作废 / 删分支**原样**（失败即中止，槽位不作废） |
| `src/features/connection/hooks/useConnectionWorktreeActions.ts`（`remove`） | 改为 `async`：`await deleteUnitSessions(unit)` → `await removeWorktree(...)`；失败 `console.error` + 不继续（`useWorktreeRowState.removeResetDelayMs = 800` 的 spinner 语义不变） |

两侧栏都只写「调 util」一行，顺序只有一处。

## 4. 数据流

```
用户确认删除（DeleteConfirmDialog / ConfirmDialog）
        │
        ▼
useWorktreeListActions.performRemove / useConnectionWorktreeActions.remove
        │  ① deleteUnitSessions(unit)
        │      ├─ closeAllEditorTabs(unit.key)        前端：关 tab + 销毁 PTY 缓存
        │      └─ invoke('delete_unit_sessions')      后端：归属门 → delete_session × N
        │                                              （结束进程 → 摘条目 → 删持久化行 → bump 版本 → emit）
        │  ② invoke('remove_worktree')                git worktree remove --force（幂等）
        │  ③ 槽位作废 / 激活态回落 / 删分支 / 刷新     原样
        ▼
```

版本 bump 触发现有 credit-pull（`useLiveSessionsBridge` 挂起等待 → 拉快照），侧栏自动少掉那些行；
不需要新事件名（红线 5）。

## 5. 不变式（实现时不许破坏）

1. **顺序**：关 tab → 拆条目 → 删 worktree。任一步失败，后续不执行。
2. **归属门在最前**：团队成员会话 ⇒ 整体拒绝，注册表与磁盘一个字节都不变。
3. **一条终止逻辑**：不新增「怎么停」的实现，只调用 `delete_session`。
4. **身份只比 key**：注册表过滤用 `entry.workspace.key() == workspace.key()`，
   前端不拼前缀、不比路径（红线 12）。
5. **不新增事件名**、不新增状态副本（注册表仍是唯一事实，红线 17）。
6. IPC 载荷是 `u32`（红线 4 无关紧要，但也不许顺手返回条目列表）。

## 6. 护栏 / 文档影响

| 判据 | 影响 |
| --- | --- |
| `check_workspace_identity`（写命令 status 收口） | **不变**：`git/commands/worktree.rs` 的 `remove_worktree` 一行不改 |
| `check_workspace_session_addressing` | `src-tauri/src/app/` 已是豁免目录；前端新入口在 `liveSessionsApi.ts`（B 判据只扫 `gitApi.ts`），且形状是地址对象 |
| `check_gate_topology` / 台账 | 未新增门、未新增脚本 → 无需登记 |
| `.trellis/spec/backend/agent-chat-transports.md` | 「销毁单元 ⇒ 注销」那行从**声明**变成**有实现**：补一句入口名与顺序 |
| `.trellis/spec/frontend/state-management.md` | 侧栏单元删除的收口清单补「会话条目 + tab 空间」 |

## 7. 风险与回滚

| 风险 | 缓解 |
| --- | --- |
| 用户在确认弹窗里点的「删除」现在会不可逆地结束进程（此前只是断掉前端缓存，进程仍活） | 与既有 `delete_live_session` 同一语义；agent 原生 transcript 仍在磁盘（History 可恢复），弹窗文案已含「不可撤销」的既有措辞 |
| 误删：worktree 删除失败但会话已拆 | 顺序是用户明确要求的；失败时 toast 报错，槽位不作废，History 仍能找回 transcript |
| 远端（WSL/SSH）删除从 fire-and-forget 改 await 后 spinner 行为变化 | `removeResetDelayMs = 800` 未改，仍按父级异步刷新窗口控制 |
| 回滚 | 两个前端 hook 回退到 `cleanupTerminalsForTabKey` + 直接 `removeWorktree`；新命令无人调用（可保留） |

---

## 8. 追补：改名改为「会话跟着搬」（2026-11-23 二轮）

第一轮把改名按删除口径处理（先拆会话再改名）。用户明确要求：**改名后 agent 继续跑、会话跟着搬到新名下**。
本节记录这次迁移的落点与顺序。

### 8.1 为什么要四件事同时做

单元身份 = `WorkspaceKey` = `projectId` + **路径**。改名换了路径，于是四份以 key 为索引的状态同时失效：

| 状态 | 位置 | 不迁移的后果 |
| --- | --- | --- |
| 会话条目 + 持久化行 | `Registry.sessions[i].workspace` / `session_cursors.worktree_path` | 侧栏没有行能挂它（按 key 等值分组），重启后原样复活成孤儿 |
| tab 注册表 + 布局 | `editorStore.tabs[key]` / `editorLayout[key]` | tab 不可达；且 tab 自身 `scope.session` 仍是旧地址 → 再 `addTab` 会落回旧 key |
| 终端缓存 | `terminalCache` / `wsl` / `remote` 的 `cache` / `rebuildCallbacks` / `wrapperRefs`（键 = `{key}\u0001{tabId}\u0001{paneId}`） | 视图重建时按新 key 查不到条目 → **新建 PTY**（旧 PTY 变成看不见的泄漏，agent 会话被复制一份） |
| 激活态 / 槽位 | `workspaceStore.byProject[pid].activePath` / `projectStore.statuses[key]` | 激活态指向不存在的单元；旧槽位留着一份永不更新的快照 |

少做任何一件都是僵尸形态（后端说会话在新单元、前端 tab 还挂在旧 key）。用户视角的判据很简单：
**改名后原来的会话还在侧栏同一个位置、点开还是同一个正在跑的 agent**。

### 8.2 后端：`Registry::move_unit` + 命令

```rust
// live_sessions/registry.rs —— 只改 map，落盘在锁外（模块不变量 4）
pub fn move_unit(&self, from: &WorkspaceSession, to: &WorkspaceSession) -> usize;
```

- 过滤 `entry.workspace == *from`（`WorkspaceSession` 的 `PartialEq` 是**按分量逐字比较**，地址必须已是身份形态）；
- `from == to` ⇒ 0（幂等）；
- 有变化才 `bump()`，然后**持 persist 闸门逐条 `write_entry`**（`save_cursor` 的 `ON CONFLICT DO UPDATE` 已包含
  `project_id` / `worktree_path`，因此持久化行会跟着走）；
- 成员会话（`TeamMember`）一并搬：它们仍在同一棵树里；写门照样跳过（不落库）。

```rust
// live_sessions/lifecycle.rs —— 通知只此一份（spec 的五处入口表 +1）
pub fn move_unit_and_notify(registry, app, from, to) -> usize;

// live_sessions/commands.rs —— 红线 6：拆参数 + 透传
#[tauri::command]
pub async fn move_unit_sessions(
    workspace: WorkspaceSession,   // 旧地址（= git worktree list 给出的身份串）
    new_path: String,              // 改名后的新路径（未归一，C 类目标）
    state, app_handle,
) -> Result<String, AppError>;     // 返回**后端铸造**的新身份串
```

命令体内归一只有一个入口：`CheckoutPath::resolve_async(&target, &new_path)`（与 `canonical_worktree_path`
完全同源 —— 后者也是 `resolve_project` 的 target + `CheckoutPath`）。`target` 取
`state.project_context(&workspace.project_id)?.0.to_exec_target()`（≡ `resolve_project` 的 target）。
**不调 `resolve_project(`**：`check_workspace_session_addressing` 的 A2 判据禁止「签名收了 `workspace`
却按 project 取根」，而这条命令的地址是**旧**地址（目录已改名，不能再拿来解析）。

### 8.3 前端：一次调用 + 一次迁移

```ts
// live-sessions/utils/sessionRowActions.ts（门面导出）
export async function moveUnitSessions(
  workspace: WorkspaceSession,   // 旧单元
  newPath: string,               // renameWorktree 用的派生新路径
): Promise<WorkspaceSession> {
  let next: WorkspaceSession;
  try {
    const canonical = await moveUnitLiveSessions(workspace, newPath);   // 后端归一 + 搬会话
    next = WorkspaceSession.of(workspace.projectId, canonical);
  } catch (err) {
    // 归一 / 搬家失败 ⇒ 绝不留旧 key 的孤儿：按删除口径拆掉（best-effort），再把错误上抛
    await deleteUnitSessions(workspace).catch(() => undefined);
    throw err;
  }
  moveWorkspaceTabs(workspace.key, next.key);   // tab 空间 + 终端缓存一起搬
  return next;
}
```

`moveWorkspaceTabs(fromKey, toKey)` 落 `features/terminal/components/terminalTabCleanup.ts`
（与 `closeAllEditorTabs` 同住，都是「tab 空间级」动作）：

1. `rekeyTerminalsForSession(from, to)`：三个后端的 `cache` / `rebuildCallbacks` / `wrapperRefs`
   中，键以 `terminalAddressPrefix(from)` 开头的条目按前缀替换搬到新前缀（tab / pane 分量不变）。
   先收集再写，避免边遍历边改；目标键已存在时保留既有条目并 `console.warn`（正常路径不可能发生）。
2. `useEditorStore.getState().moveTabSpace(fromKey, toKey)`：
   - `tabs[from]` → `tabs[to]`，每条 tab 的 `scope.session` 改指新地址（否则 `tabSpaceKeyOf` 仍推导出旧键）；
   - `editorLayout[from]` → `editorLayout[to]`；
   - `navigateGoal.tabKey === from` ⇒ 清掉（那份意图已不可兑现）；
   - 目标键**已有**空间时（理论退化：曾存在同名单元且残留 tab）合并 tab 注册表，并把只在其中一份布局里
     出现的 id 补进左组（**可达性优先于分屏细节**，退化路径上不保证保留分屏）。

### 8.4 调用点

| 位置 | 改动 |
| --- | --- |
| `useWorktreeListActions.rename` | `renameWorktree` → `moveUnitSessions(oldUnit, newFullPath)`（拿回 canonical）→ 旧槽位作废 / 激活态改指新身份 / `onRefreshGit` |
| `useConnectionWorktreeActions.rename` | 同两步（远端无槽位作废，父级 refresh 收敛），失败 `console.error` |

顺序不变量：**先 `git worktree move`（树到位）→ 再归一 + 搬会话**。反过来会在旧路径上搬，而旧路径马上不存在。

### 8.5 已知缺口（登记不修）

- **团队的 `workspace_worktree` 不跟着改**：团队行的地址是团队域的事实（`agent::team`），改名后它仍指旧路径。
  下次为该队起成员时 `resolve_workspace` 会失败并报明确错误（不会静默跑错目录）。修它需要团队域的
  「换工作区」入口，属另一件事。
- **agent 原生 transcript 的文件名**（各 CLI 把 cwd 编码进路径）保持不变 —— 那是 CLI 的事实，不由我们改写。

---

## 9. 追补：团队的 `workspace_worktree` 跟随改名（2026-11-23 三轮）

§8.5 登记的第一个缺口现在做掉：worktree 改名后团队的**注册地址**也要改。

### 9.1 为什么它必须改、而且必须由组合根做

`(project_id, workspace_worktree)` 是团队行的**工作区身份**（`agent::team` 的唯一事实）。改名后它仍指旧路径 ⇒
下次为该队 `team_spawn` 时 `resolve_workspace` 解析一个不存在的目录（报错而非静默跑错，但不该发生）。

两侧的依赖边界决定了落点：

- `live_sessions` **零依赖** `agent::team`（模块文档明确写着），所以搬家命令不能留在 `live_sessions::commands`；
- `agent::team` 也不该认识 live sessions；
- 组合根同时认得两边 → 新建 `app/unit_rename.rs`，把「单元搬到新地址」做成**一次**跨域事务。

同一把锁内完成团队侧更新是团队域自己的事：`TeamManager::retarget_workspace` 用 `lock_writing()`
（写库 → 镜像 → 审计，顺序既有），`WriteGuard` 的 Drop 照旧推代数 + 发一次脉冲（前端团队列表因此自动刷新）。

### 9.2 契约

| 层 | 形态 |
| --- | --- |
| 命令（组合根） | `app::unit_rename::move_unit(workspace: WorkspaceSession, new_path: String) -> Result<String, AppError>`（wire 名从 `move_unit_sessions` 改为 `move_unit` —— 它搬的不只是会话） |
| 步骤 | ① `project_context` 拿 target → ② `CheckoutPath::resolve_async` 归一（唯一归一入口）→ ③ `lifecycle::move_unit_and_notify` 搬会话 → ④ `team_manager.retarget_workspace(old_identity, new_identity)`（`spawn_blocking`）→ 返回身份串 |
| 失败策略 | ①② 失败 ⇒ 上抛（前端按删除口径收尾，绝不留旧 key 孤儿）；③ 失败 ⇒ 同；**④ 失败只 `log::warn!`**：会话搬家是用户可见的主事实，团队登记是次要事实 —— 让一次团队写库失败把已经成功的会话搬家回滚成删除，代价不对称 |
| 团队匹配判据 | `workspace_worktree.as_deref() == Some(from)`，两侧都是 `CheckoutPath::identity()` 字符串（建队时用 `repo` 身份落库、工作树行也产出身份渲染）—— 逐字比较，不做路径归一 |
| 审计 | 新类别 `EVENT_RETARGET_WORKSPACE = "retarget_workspace"`（非生命周期事件，与 `rename_team` 同族）；前端 `memberEvents.KIND_TEXT` 补一行文案（该映射是开集 + 兜底，缺文案不会空白） |
| 幂等 | `from == to` / 没有团队命中 ⇒ 0（团队侧仍会因 `WriteGuard` 推一次代数与脉冲 —— 那是结构事实） |

### 9.3 前端

无新交互：`rename` 仍只有一次 IPC（名字换成 `moveUnit`），团队列表靠既有脉冲刷新。
