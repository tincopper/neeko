# Design — dock-only 会话事实的持久化

## 1. 判据放置：为什么它是「条目上的一列」而不是「布局派生」

12-13 的实现把 `dockedOnly` 当成 `editorLayout` 的派生值。这在「app 一直在跑」的假设下成立，
但布局是**纯内存**的（`editorStore` 不持久化，`uiStateStore` 只存面板可见性/尺寸），
而「重启后侧栏该列哪些行」是**跨进程边界**的问题 —— 派生值的输入在进程重启时就没了。

把这条事实放到会话条目上，与 `SessionAttribution` 是同一类决定（`entry.rs` 的原话：
「它必须是持久在条目上的一列，而不是从别处推导」）。归属同样只有起进程的一侧 100% 知道；
`docked_only` 同样只有**知道 tab 归属的一侧**（前端）100% 知道。

于是本任务把 12-13 的判据从「布局两表求差」改成「一个字段」，数据流变成单向写回：

```text
编辑器布局（前端唯一事实：tab 在中心还是 dock）
  │  editorTabSelectors.selectSessionSurfaceEntries(state)   ← 纯函数，只算「有 tab 承载」的会话
  ▼
sessionSurfaceSync（preRender 全局 owner，载荷变化才发）        ← 去抖 key，不做后端状态记账
  │  invoke('sync_live_session_surfaces', { entries })
  ▼
Registry::apply_surface_entries                                 ← 内存置位 + 写穿 store + 真变化才 bump
  │
  ▼
SessionView.dockedOnly → snapshot → liveSessionSelectors（唯一判据）→ 左侧列表 / 计数 / 高亮 / 种类入口
```

**写回规则（整条链的核心，一句话）**：只写「当前被某个 tab 承载」的会话；**没有 tab 的会话
保持上次的值**。这一条同时长出四个行为：

| 场景 | 载荷里有没有它 | `docked_only` | 左侧 | 符合 |
| --- | --- | --- | --- | --- |
| 只在 dock | ✅ true | 1 | 不列 | R1/R2 |
| 中心（含 dock 同开） | ✅ false | 0 | 列 | R3 |
| 中心 tab 被关闭（没有 tab） | ❌ | 保持 0 | 列（恢复入口） | R3 |
| dock tab 被关闭（没有 tab，terminal 进程已回收） | ❌ | 保持 1 | 不列 | R5 |
| 应用启动（一个 tab 都没有） | ❌ | 保持库里的值 | 按上次事实 | R4 |

## 2. 后端改动

### 2.1 `SessionEntry`（`src-tauri/src/live_sessions/entry.rs`）

新增字段 `pub docked_only: bool`（`SessionEntry::new` 默认 `false`）。文档写清：这是
「前端写回的事实」，本域不推导、不参与状态机转移。

### 2.2 持久化投影（`src-tauri/src/live_sessions/cursor.rs`）

- `ResumeCursor.docked_only: bool`。
- `ResumeCursor::from_entry`：拷贝 `entry.docked_only`。
  **不**进 `with_creation_fields_of`：它不是创建期定格字段（模型/模式/开始时刻那种），
  投影自条目当前值即真值。
- `into_entry`：拷贝回运行时条目（重启后 `Stopped` 行仍带该事实）。

### 2.3 SQLite（`src-tauri/src/agent/chat/session_store.rs`）

四处同改（列清单是唯一事实源，漏一处会静默错位）：

1. `CREATE TABLE` 增 `docked_only INTEGER NOT NULL DEFAULT 0`；
2. `ADDED_COLUMNS` 追加 `("docked_only", "INTEGER NOT NULL DEFAULT 0")`（老库幂等补列）；
3. `CURSOR_COLUMNS` 加 `docked_only`，`row_to_cursor` 对应下标；
4. `save_cursor` 的 INSERT 列/占位 + `ON CONFLICT DO UPDATE` 列表（投影列，必须更新，
   否则下次任何写穿都会把标记冲掉）。

`is_restorable` **不**接入该字段：行仍要回填（其它消费者与恢复链条不变），只是左侧不列。

### 2.4 `Registry::apply_surface_entries`

```rust
/// 前端写回的「surface 事实」：只接受有 tab 承载的会话。
/// 未注册 / 值未变的条目跳过；有任何变化 ⇒ 逐条写穿 + bump 一次。
pub fn apply_surface_entries(&self, entries: &[(String, bool)]) -> bool
```

- 内存置位在单次锁内完成（`mutate` 的既有形态），只收集「真的改了」的 id；
- 出锁后经 `persist_entry`（持闸门、重新投影，防止并发写者用旧快照覆盖）逐条写穿；
- 有变化才 `bump()`，与其它生产者同口径；`notify_if_changed` 由命令层调用。

### 2.5 命令（`src-tauri/src/live_sessions/commands.rs` + `lib.rs`）

```rust
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSurfaceEntry { session_id: String, docked_only: bool }

#[tauri::command]
pub fn sync_live_session_surfaces(
    entries: Vec<SessionSurfaceEntry>, state: State<'_, AppStateWrapper>, app_handle: AppHandle,
) -> Result<bool, AppError>  // 返回是否产生变化（前端不使用返回值）
```

- 保持极薄（红线 6）：只有参数形状 + 调度 + `notify`；
- 注册进 `lib.rs` 的 `neeko_invoke_handler!`（命令清单是单一事实源）；
- 不新增事件名（红线 5）：复用 `SESSIONS_EVENT` 版本号通道。

### 2.6 wire（`view.rs`）

`SessionView` 加 `pub docked_only: bool`（camelCase ⇒ `dockedOnly`），`from_entry` 直接拷贝；
补一条与 `view_serializes_*` 同族的形状用例。

## 3. 前端改动

### 3.1 类型（`src/shared/types/liveSessions.ts`）

`SessionView.dockedOnly: boolean`，注释写清：**写者**是 layout 观察者（`sessionSurfaceSync`），
**读者**是左侧判据；不要用它做视觉状态。

### 3.2 判据收敛（`src/shared/selectors/liveSessionSelectors.ts`）

- `isDockedOnlySession(session)`：改为读 `session.dockedOnly`，签名从 `(session, dockedOnly)`
  变成 `(session)` —— 名字保留，因为它是这条语义的唯一命名；
- `sessionsByUnit(sessions)` / `selectLatestSessionForUnit(sessions, workspaceKey, kind)` /
  `unitsWithListedActiveSession(refs, sessions)` 去掉 `dockedOnly` 参数；
- 三个函数的文档更新：判据来自字段（谁写、为什么跨重启有效），并删掉「`selectDockedOnlySessionRefs` 的产物」
  这类过期引用。

### 3.3 订阅面（`useSessionsByUnit` / `useUnitsWithActiveSession`）

删掉 `editorStore` 订阅与 `parseSessionRefsKey(selectDockedOnlySessionRefsKey)` 依赖：
快照一变就重算（字段在快照里），布局不再参与左侧派生。少一个订阅面也顺手修掉
「拖动 tab 后左侧停在旧结果」那类只能靠布局订阅兜住的问题。

### 3.4 布局侧派生（`src/shared/store/editorTabSelectors.ts`）

- **删除** `selectDockedOnlySessionRefs` / `selectDockedOnlySessionRefsKey`（不再有消费者，
  留着就是第二个判据）；
- **新增**（写回载荷的唯一派生点）：

```ts
export interface SessionSurfaceEntry { sessionId: string; dockedOnly: boolean }
/** 有 tab 承载的会话 → 是否只由 dock 承载（同一会话中心优先、按 sessionId 去重）。 */
export function selectSessionSurfaceEntries(state: EditorTabSpaceState): SessionSurfaceEntry[]
/** 同一份载荷的原始值快照（JSON），供订阅去抖，不产生新对象。 */
export function selectSessionSurfaceKey(state: EditorTabSpaceState): string
```

实现复用现有 `sessionRefsOfTab` / `DOCK_SLOTS` 的遍历（中心 = `groups.left` / `groups.right` /
`pinnedTabIds`，dock = `layout.docked[slot].tabIds`）。

### 3.5 写回者（新文件 `src/features/live-sessions/utils/sessionSurfaceSync.ts`）

`installSessionSurfaceSync(): () => void`

- 订阅 `useEditorStore` **与** `useLiveSessionsStore`：布局变化是主触发；快照变化用来补
  「tab 先有 sessionId、条目后注册」这类时序（后端相等即 no-op，不会成环）；
- 用 `selectSessionSurfaceKey` 去抖：载荷没变就不发 IPC（每次文件编辑都会触发 store 通知）；
- 载荷 = 全量「有 tab 承载的会话」，无本地后端状态记账（红线 17）；
- 失败 `reportFrontendError` 并清空去抖 key，让下一次变化重发（best-effort，不阻塞 UI）；
- 启动期载荷为空 ⇒ **绝不发「全部 false」**（那会把库里的标记擦掉）。

API wrapper 落在 `src/features/live-sessions/api/liveSessionsApi.ts`（域内 `api/` 是公开面）。

### 3.6 安装点（`src/app/bootstrap/globalOwners.ts`）

加一条 `preRender` owner（id `sessionSurfaceSync`）。必须 `preRender`：写回不能依赖某个视图
是否被懒加载过（与 `agentChatTabCleanup` 同一条理由）。

### 3.7 消费者清理（`src/app/hooks/useDockBarOpenTab.ts`）

删掉手抄的 `selectDockedOnlySessionRefs` + `isDockedOnlySession(candidate, dockedOnly)` 过滤，
`selectLatestSessionForUnit` 去掉第 4 个实参 —— 判据已经在 selector 里。

## 4. 不变量与失败模式

1. **启动不写**：没有 tab ⇒ 空载荷 ⇒ 不产生任何 IPC。这是本设计最重要的一条（否则等于每次启动擦标记）。
2. **相等即 no-op**：`apply_surface_entries` 对相同值不写、不 bump。避免 `写回 → 快照 → 再写回` 的自激环。
3. **写失败只降级**：标记不落盘 ⇒ 下次布局/快照变化重发；最坏退化成今天的表现（重启后多一行）。
4. **不删行**：`docked_only = 1` 的行照样回填进注册表，只是左侧不列。恢复链条（`useActivateSession`）、
   conversation 面板、团队语义都不受影响。
5. **不做本地记账**：前端没有「后端现在是什么标记」的副本；载荷是「我认为的事实」，后端负责落库。

## 5. 兼容与迁移

- **老库**：`add_missing_columns` 补列，默认 0 ⇒ 历史行照旧列出（与今天一致）。
- **老前端 + 新后端**：多一个 wire 字段，无影响。
- **新前端 + 老后端**（不该出现，但降级要安全）：`dockedOnly` 为 `undefined` ⇒ 判据按 `false`
  处理（`isDockedOnlySession` 用 `session.dockedOnly === true`）。

## 6. 备选方案与取舍（为什么不是它们）

| 方案 | 结论 |
| --- | --- |
| A1 · 只加恢复门禁（`is_restorable` 读该列，不加 wire 字段） | 只修「重启」，「关掉 dock terminal 立刻回左侧」仍在；且左侧判据依旧是布局派生，双份实现留着 |
| B · 前端把 surface 分类快照存 `uiStateStore` | 不动后端，但那是布局的镜像（红线 17 同族），会话删除/改名/迁移都会让它漂移，还要额外清理 |
| C · 重启后不恢复任何侧栏行 | 最简，但直接推翻 12-13 的 R3（中心 tab 关闭后的恢复入口），需要产品改口径 |

选 A2（wire 字段 + 前端写回）：判据唯一、跨重启一致、顺带覆盖 R5，且不需要给 Terminal 新增
一个 surface 感知的关闭清理（那条路要么杀进程语义不一致，要么再造一份 surface 判断）。

## 7. 回滚

单 commit 回滚。新增列对旧代码是「多一列被忽略」，回滚不需要数据迁移；
回滚后行为退化为「重启后 dock 会话重新出现在左侧」。
