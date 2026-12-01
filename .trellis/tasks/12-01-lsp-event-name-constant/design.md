# 技术设计：事件名是地址，身份是数据

> 依赖 `prd.md`。本文讲**为什么这么修**：先把「事件名」这个抽象拆到底，再证明只有一个方案
> 从结构上消灭失败类别，最后给出可落地的形状与失败矩阵。

## 1. 今天的事实（不是设想）

```
后端                                        前端
────────────────────────────────────────────────────────────────────────
LspManager::set_app_handle                  LspSubscriptionBridge (render null)
  diag_bus.subscribe(                          subscribeToProject(activeProject.path)
    IpcTransport::new(ah)                        ├─ listen("lsp-session-" + path)
      .push_diagnostics(event.project_path)      ├─ listen("lsp-progress-" + path)
  )                                              ├─ listen("lsp-profile"(全局, 载荷过滤))
                                                 └─ listen("lsp-diagnostics-" + path)
LspSession (per project:language)                TauriLspTransport (per project:language)
  transport.push_session_event(project_path)       ├─ listen("lsp-diagnostics-" + path)
  transport.push_progress(project_path)            └─ listen("lsp-apply-edit-" + path)
  transport.push_apply_edit(project_path)
```

两点值得注意：

1. **传输端口 `LspTransport` 的签名本来就收 `project_path`**（`lsp/transport.rs:20-56`），
   它把路径当参数收，只是顺手用它拼了事件名。改成写进载荷**不需要动任何签名**。
2. **同一个 store 里已经并存着正确形态**：`LSP_PROFILE_EVENT` 是常量名，靠
   `event.payload.projectPath === projectPath` 过滤（`lspStore.ts:396`）。也就是说
   本任务不是引入新模式，是把另外 4 条通道对齐到 store 自己已经在用的那一种。

## 2. 失败机制（时序）

```
前端 listen("lsp-session-/Users/x/My Project")
  → Tauri IPC 参数反序列化：EventName::deserialize
    → is_event_name_valid("lsp-session-/Users/x/My Project") == false   // 空格
      → invoke 拒绝 ⇒ Promise reject
        → subscribeToProject 在 return unlisten 之前抛出
          → bridge 的 .then 不执行；无 catch ⇒ unhandled rejection（用户可见的前端错误）
          → subscribedRef.current 已赋值 ⇒ 永不重试
          → 该项目的 session/progress/diagnostics/applyEdit 四条通道全部不存在

后端 emit("lsp-session-/Users/x/My Project")
  → EventName::new 失败 ⇒ Err
    → 只进 log::error ⇒ 静默
```

「字符是否合法」取决于用户给目录起什么名字，所以**失败是数据相关的、静默的、且作用于整条通道**
—— 这正是最难排查的一类缺陷。

## 3. 第一性原理

### 3.1 两个东西被混同了

| 概念 | 是什么 | 字母表由谁决定 | 稳定性 |
| --- | --- | --- | --- |
| 事件名（地址） | 传输层的通道标识 | **传输层**（Tauri：字母数字 + `-` `/` `:` `_`） | 协议版本 |
| 项目路径（数据） | 领域实体属性 | 用户 + 操作系统（无界） | 用户随时可改 |

把数据塞进地址，等于让**地址的合法性取决于数据的内容**。只要数据是用户可控字符串，
这个依赖就永远不成立 —— 与「有没有做编码」无关：编码只是把「不合法」转成「合法但不可逆」，
依赖仍在（换传输层要重新编码一次，漏一个新字段就再犯一次）。

### 3.2 四条不变量

| # | 不变量 | 违反的后果（本仓已发生过） |
| --- | --- | --- |
| I1 | 事件名是**协议常量**，不由数据派生 | 名字合法性变成数据相关 → 静默失联（本任务） |
| I2 | 身份随**载荷**走，路由是消费方的事 | 身份被编码进地址后，任何新字段都要再编码一次 |
| I3 | 订阅生命周期 **≠** 项目生命周期（应用级单监听 + 过滤） | 订阅/退订竞态、监听泄漏、丢事件、失败不重试 |
| I4 | 双端一致性由**同一常量**保证，不靠两份算法对齐 | 哈希/转义实现漂移 → 静默死通道 |

### 3.3 候选方案与判据

| 方案 | I1 | I2 | I3 | I4 | 结论 |
| --- | --- | --- | --- | --- | --- |
| A 路径哈希后缀（FNV-1a 16 hex） | ✗ | ✗ | ✗ | ✗ 需双份实现 + 向量互锁 | 治症状：名字仍随数据变，只是变得「总是合法」 |
| B 非法字符替换 `_` | ✗ | ✗ | ✗ | ~ | 更差：`My Project` 与 `My_Project` 撞名 → 跨项目串诊断 |
| C 换成 `projectId` 后缀 | ✗ | ✗ | ✗ | ✓ | 字母表问题消失，但**派生**仍在（两端各派生一次）；且路径是 LSP 域主键，`projectId` 要穿透 9 个 command + `diag_bus`（只知 path）⇒ 大改动换小收益 |
| E 后端分配频道 + 注册命令 | ✗ | ✗ | ✗ | ✓ | 新增可变路由表 + 往返 + 新的静默失败模式（表未命中） |
| **D 常量名 + 载荷身份** | ✓ | ✓ | ✓ | ✓ | **唯一从结构上消灭该类别** |

D 之所以同时满足 I1–I4：名字里**没有任何插值**，所以 I1 由「不存在的代码」保证；
身份在载荷里，所以 I2 天然成立；订阅不再按项目建立，所以 I3 可成立；
双端只需要对齐**字面量**（已有护栏），I4 无需算法。

### 3.4 D 在本仓不是新设计

| 通道 | 形态 | 出处 |
| --- | --- | --- |
| DAP | `dap-event` / `dap-session-status` + `sessionId` | `src-tauri/src/dap/events.rs`、`eventsSlice.ts:55` |
| 文件变更 | `file-changed` + `project_id` / `workspace_key` | `common/file/watcher/types.rs:36-43` |
| Git | `git-status-snapshot` + `workspace_key` | `shared/types/git.ts:253` |
| LSP profile | `lsp-project-profile` + `payload.projectPath` | `lspStore.ts:396` |

仓库里唯一不这么做的，就是本任务要改的 4 条 LSP 通道。

## 4. 新协议形状

### 4.1 事件名与载荷

| 事件（常量） | 载荷（新增字段加粗） | 消费方 |
| --- | --- | --- |
| `lsp-diagnostics` | `{ **projectPath**, uri, diagnostics, version }` | `lspStore`、`TauriLspTransport` |
| `lsp-progress` | `{ **projectPath**, languageId, token, kind, message, percentage }` | `lspStore` |
| `lsp-session` | `{ **projectPath**, languageId, status, message, progressPct }` | `lspStore` |
| `lsp-apply-edit` | `{ **projectPath**, languageId, edit }` | `TauriLspTransport` |
| `lsp-project-profile`（不变） | `ProjectLanguageProfile`（已含 `projectPath`） | `lspStore` |

`projectPath` 用 camelCase，与同一载荷里的 `languageId` / `progressPct` 一致（DAP 用
`sessionId` 同理）。值就是后端 `session.project_path` / `DiagnosticEvent.project_path` 原样，
**不做归一化**：前端 store 的键、`lsp_list_sessions` 的比对、事件过滤用的是同一个字符串，
归一化只会制造第四个形态。

### 4.2 后端：只动 4 个 emit 点

```rust
// 今天
let event_name = format!("{}{}", LSP_DIAG_EVENT_PREFIX, project_path);
let payload = serde_json::json!({ "uri": uri, "diagnostics": diagnostics, "version": version });
self.app_handle.emit(&event_name, payload)

// 之后
self.app_handle.emit(LSP_DIAG_EVENT, diagnostics_payload(project_path, uri, diagnostics, version))
```

- `LspTransport::push_*` 的签名**不变**（它本来就收 `project_path`）；
- 4 个载荷抽成**纯函数**（`diagnostics_payload` / `progress_payload` / `apply_edit_payload` /
  `session_payload`），单测直接断言「`projectPath` 在场且等于入参」—— 这是本任务在 Rust 侧
  唯一的可测面（`IpcTransport` 需要 `AppHandle`，不可单测；纯函数把契约从不可测处搬到可测处）；
- `diag_bus` 订阅者、`LspManager`、`LspSession`、`server_request.rs` **一行不改**。

### 4.3 前端：LSP 事件流 hub

新增 `src/features/lsp/lspEventStream.ts`（**特征根**的基础设施模块，与 `idleRefCountedCache.ts`
同类；形态照 `shared/hooks/useFileChangedEvent.ts`，但非 React hook —— 消费方是 store 与
transport 类）：

```ts
export type LspEventName =
  | typeof LSP_DIAG_EVENT | typeof LSP_PROGRESS_EVENT
  | typeof LSP_SESSION_EVENT | typeof LSP_APPLY_EDIT_EVENT
  | typeof LSP_PROFILE_EVENT;

/** 同步订阅；`payload.projectPath` 过滤是**单一收口**（G3）。 */
export function subscribeLspProjectEvent<T extends { projectPath: string }>(
  event: LspEventName,
  projectPath: string,
  cb: (payload: T) => void,
): UnlistenFn;

/** 测试用：清空模块级状态（照 `__resetLspClientPoolForTests` 先例）。 */
export function __resetLspEventStreamForTests(): void;
```

内部状态（每个事件名一份）：

```
{ refCount, generation, sharedUnlisten, subs: Set<{ projectPath, cb }> }
```

- `refCount 0 → 1` 时 `listen(常量)`；`1 → 0` 时 `safeUnlisten` 并清空 `subs`；
- **代际守卫**：`listen` 是异步的，resolve 时若已换代（stop 后又 ensure）则就地注销，
  不覆盖新监听（照 `useFileChangedEvent` 的 `generation` 写法）；
- 分发：`payload?.projectPath === sub.projectPath` 才调用 —— 过滤只在这里发生，
  `lspStore` / `TauriLspTransport` 里不再有 `projectPath` 比较（DRY）；
- `listen` 失败：`console.error` + 重置该事件状态（不留下 `refCount > 0` 的假活状态，
  否则后续订阅永远不重试 —— 正是今天 `subscribedRef` 的缺陷形态）。

**为什么泛型约束 `{ projectPath: string }` 重要**：新增一个 LSP 事件时若载荷漏带
`projectPath`，订阅处直接 `tsc` 报错。I2 从纪律变成类型（G5）。

### 4.4 订阅生命周期同步化

`subscribeToProject(projectPath): UnlistenFn`（不再是 `Promise<UnlistenFn>`）：

```
今天：bridge → await listen×3（IPC 往返）→ 拿到 unlisten → 才能「先订阅后拉取」
之后：bridge → subscribeToProject(path) 同步返回 unlisten → 拉取初始态
```

I3 的推论，全部是**删代码**：

| 今天的机制 | 为什么存在 | 之后 |
| --- | --- | --- |
| 「必须先订阅、后 `lspListSessions`」的顺序契约 | `listen` 有往返窗口 | 消失（应用级监听早已就绪；项目切换不再建立监听） |
| bridge 的 `cancelled` 标志 + `.then` 判活 | 同上 | 消失（同步返回，卸载直接 `unlisten()`） |
| `subscribedRef` 失败不重试 | 赋值在成功之前 | 消失（订阅不可能因名字失败） |
| `TauriLspTransport` 的 `destroyed` + in-flight 注销分支 | `destroy()` 可能早于 `listen` resolve | 消失（同步订阅） |
| `safeUnlisten` 在 store 里的 4 次调用 | 逐个释放 listen 句柄 | 收敛为 1 次（复合 unlisten） |

## 5. 失败矩阵

| 条件 | 行为 |
| --- | --- |
| 项目路径含空格 / 点 / `\` / `$` / `#` … | 与普通路径**无差别**（名字是常量） |
| 事件到达但 `payload` 为 null / 缺 `projectPath` | hub 丢弃（类型外的运行时兜底，`console.warn` 一次）；store 既有的 malformed 诊断防御保留 |
| 同一项目被订阅两次 | 第二次只增加 refCount 与 subs，**不新增 IPC listen** |
| `destroy()` 早于首个事件 | 同步订阅 ⇒ 已持有的 unlisten 立即生效，之后零回调 |
| `listen` 本身失败（IPC 异常） | `console.error` + 状态重置（后续订阅会重试），不产生未处理 rejection |
| A 项目的事件到达时只订阅了 B | hub 过滤丢弃；B 的回调零调用（AC4） |
| 后端 emit 失败（窗口已关） | 仍只记日志（不变，事件是尽力而为） |
| 会话重启（starting → ready） | 载荷新增 `projectPath`，其余语义逐字不变 |

## 6. 兼容与回滚

- **无持久化状态**：事件名不进磁盘，不存在迁移。
- **双端必须同 diff**：名字变更只在运行时暴露，`lspEventConstant.test.ts` 逐字互锁
  （Rust 声明抠出来与 TS 常量比）+ 覆盖集完整性用例（后端新增 `LSP_*` 字符串常量漏镜像即红）。
- **回滚单位**：S1（后端）+ S2（hub）是契约，S3–S5 是消费方；任一步独立可 revert，
  但**不能只回滚一半的契约**（名字两端必须同值）。回滚整任务 = revert 单个 commit。

## 7. 测试策略（Red 优先）

| 层 | 用例（先写、先红） | 断言面 |
| --- | --- | --- |
| Rust 载荷 | `diagnostics_payload_includes_project_path` 等 4 条 | 纯函数返回的 JSON 含 `projectPath` 且等于入参 |
| Rust 常量 | `event_names_match_frontend_mirror`（改） | 4 个字面量；无 `_EVENT_PREFIX` |
| hub | `one_ipc_listener_per_event_regardless_of_subscribers` | `listen` 调用次数 = 事件种类数 |
| hub | `weird_paths_never_reach_the_event_name` | 5 条畸形路径 ⇒ 监听名仍是常量（AC3） |
| hub | `events_for_another_project_are_dropped` | A 的载荷不触发 B 回调（AC4） |
| hub | `unlisten_releases_the_ipc_listener_when_last_subscriber_leaves` | refCount 归零即注销 |
| hub | `a_failed_listen_does_not_wedge_future_subscriptions` | 失败后重置，可重试 |
| store | 既有 35 处 `emit(captured, PREFIX+PROJECT, …)` 改写为 `emit(captured, LSP_X_EVENT, { projectPath: PROJECT, … })` | 语义不变（burst / token / 清理用例全绿） |
| transport | `diagnostics` / `applyEdit` 过滤 + `destroy` 后零回调 | 替代被删除的 in-flight 竞态用例 |
| bridge | 挂载即订阅（无 flush）、卸载后零回调 | AC6 |
| 护栏 | `tools/guards/tests/test_check_event_constants.py` 新增 A4 用例 | `EVENT_PREFIX` 出现即红 |

## 8. 诚实边界（不修 / 不承诺）

1. **非活动但存活的 LSP 会话，其事件仍会跨 IPC**：常量通道意味着后端无法按「谁在听」筛选，
   序列化发生在事件系统内部。量级 = 存活会话数 − 1（通常 0–2），对照 `git-status-snapshot`
   已是全局全量快照，这个代价本仓已接受。若要优化，正确方向是后端按订阅状态抑制 emit
   （需要新的订阅命令 + 状态），**不属于本任务**。
2. **路径仍是 LSP 域的主键**（`session_key = path:language`）。本任务只把它从**地址**里赶出去，
   不改域内键。把域键换成 `projectId` 是另一件事（会牵动 9 个 command + `diag_bus`），
   且不再有收益 —— 名字已经不依赖它了。
3. **终端事件保持 per-session 名字**：`terminal-output-{uuid}` 的插值对象是 opaque UUID，
   字母表有保证，且高频流需要 per-session 频道避免唤醒无关监听者。规则写成「只允许插值
   opaque id」，而不是「禁止插值」。
4. **护栏只能拦「派生形态」**（`*_EVENT_PREFIX`），拦不住有人内联写
   `format!("lsp-x-{path}")`。真正的保证来自：名字常量被两端互锁测试覆盖（新增名字必须两端
   声明）+ 载荷类型约束。这一点在 spec 里写明，不假装护栏是全能的。
