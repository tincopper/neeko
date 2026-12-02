# 技术设计：失败必须即时、可归属、只报一次

> 依赖 `prd.md`。本文讲**为什么这么修**：先把「一次失败」在协议层应留下什么痕迹拆到底，
> 再给出三处缺陷的修法与它们之间的依赖顺序。

## 1. 今天的事实：一次失败经过的每一站

```
后端                                              前端
────────────────────────────────────────────────────────────────────────────
lsp_transport → ensure_session_async
  → get_or_create_session（无负缓存）
    → check_plugin_installed = false
    → install_plugin_server → Ok(false)（无安装方式）
    → spawn `lua-language-server` → ENOENT → Err
  ← emit_session_error(...)  ← 这一条是**对的**：chip 靠它显示 error
  ← Err(AppError::Lsp("..."))

TauriLspTransport.send()
  invoke rejects → catch:
    ├─ console.error
    ├─ addNotification("LSP Connection Error")        ← 每次失败一条
    └─ handlers(JSON.stringify({ id: null, error }))  ← 不可归属
                                                       │
LSPClient.receiveMessage(msg)                          │
  requests.findIndex(r => r.id == value.id)  ← dist:652 │
  null ≠ 1 → 匹配失败 → warn "non-existent request"    │
  pending request 继续挂 → setTimeout(15s) → timeoutRequest → reject
                                                       │
client.initializing（connect 的 .then 第二个参数）      │
  ← 没有任何 catch  ← unhandledrejection               │
                                                       ↓
                       全局 handler → reportFrontendError → [Frontend Error] toast
```

**关键**：chip 那条链路（`emit_session_error` → store → `LspStatusSection`）本来就是对的 ——
error 态、Retry、View Logs 都在。用户看不到它，是因为 toast 把注意力抢走了，而 toast 来自
另外两条**错**的路径。

## 2. 第一性原理：请求-响应完备性

LSP 客户端对每个请求起一个计时器（`requestInner` 里 `setTimeout(() => this.timeoutRequest(req))`）。
所以：

> **任何「失败但不响应」的服务器侧路径，在客户端都等价于「服务器挂死」。**

由此得到三条可判定的不变量：

| # | 不变量 | 违反的后果 |
| --- | --- | --- |
| **I1 完备性** | 每个请求必须得到恰好一个响应（result 或 error），或被显式取消 | 退化为超时；错误原因丢失；用户等待 15s |
| **I2 归属** | error 响应必须携带**原请求 id**（`id: null` 只对解析错误 / 通知合法） | 客户端匹配不到 → 等同 I1 违反；dist 会打 `non-existent request` 警告 |
| **I3 一次可见** | 一次失败场景只产生一条用户可见信号，且落在为此设计的面上（chip + View Logs） | 每文件 / 每请求一条 toast → 用户开始忽略所有 toast（信噪比归零） |

再加两条属于「记忆」的：

| # | 不变量 | 违反的后果 |
| --- | --- | --- |
| **I4 记忆** | 同一 (project, language) 的创建失败在显式重试前不重复探测 / spawn | 每次 hover / didOpen 都起一次真实进程（成本 + 日志噪声） |
| **I5 可恢复** | 失败不得永久粘住：显式重试或新会话起点必须能重新尝试 | 用户装了服务器、点了 Retry 仍然坏 → 只能重启应用 |

## 3. 三处缺陷与修法

### D1 · 错误响应按请求 id 归属（I1 + I2）

```ts
// 今天
const errorResponse = JSON.stringify({ jsonrpc: '2.0', id: null, error: {...} });

// 之后
const id = messageIdOf(message);          // number | string | null（注意 id === 0）
if (id == null) {
  // 通知没有响应通道：合成只会让客户端 warn "non-existent request null"
  this.reportSendFailure(err);
  return;
}
this.reportSendFailure(err);
for (const h of this.handlers) {
  h(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err) } }));
}
```

`messageIdOf` 必须把 `id: 0` 当合法值（`??` / `typeof` 判据，不能用 falsy 判断）。

**为什么不是「在客户端拦截超时」**：超时是症状，原因在服务器侧响应缺失；拦截只会让下一个
调用方再踩一次。

**为什么不是「让后端在 Err 时自己发一条 error 响应」**：后端已经用 `emit_session_error`
把原因送到 chip；再在 IPC 返回值里塞一条 JSON-RPC 响应会让「命令返回值」同时承担两种语义
（传输失败 vs 协议响应），且通知路径仍无 id。归属知识在前端 transport 手里（它知道 message
的 id），就该在那一层补全。

**顺带修错误可读性**：`lsp-client` 把 `value.error`（普通对象）直接 reject，消费侧
`err instanceof Error` 恒 false、`String(err)` 得到 `[object Object]`。`annotateLspRequestErrors`
（已有的 `request` 包装点）把非 Error 的 JSON-RPC 错误统一转成
`new Error(\`LSP <method> failed: <message>\`)`，超时映射保持不变。

### D2 · initialize 失败必须被观察，且死 client 不得被复用（I3 + I5）

`client.initializing` 是公开字段（`index.d.ts:299`），`connect()` 把 initialize 的 rejection
接到它。今天没有任何 handler：

```ts
const client = new LSPClient({...});
const transport = new TauriLspTransport(projectPath, languageId);
client.connect(transport);            // ← 返回值与 initializing 都被丢弃
```

之后：

```ts
client.connect(transport);
void client.initializing.catch((err) => {
  // 状态栏 chip 已由后端 `lsp-session` error 事件驱动 —— 这里只落日志（按 key 节流）。
  console.error(`[LSP] initialize failed (${languageId}):`, err);
  // 死 client 不能留在池里：否则该 (project, language) 到池条目 idle 销毁前永远失败，
  // 用户点 chip 的 Retry 也无法复活它（initializing 已 rejected，request() 恒 reject）。
  pool.invalidate(key);
});
```

**池失效语义（`IdleRefCountedCache.invalidate`）**：立即销毁该条目并删除（取消 idle 计时器），
`onDestroy` 照常调用（`transport.destroy()`）。持有旧 client 的视图失去 LSP（它本来就已死），
新打开的文件拿到新 client。

**但失效必须同时改掉「按 key 归还」——`acquire` 返回句柄。**

```ts
// 今天（按 key 归还）：失效删条目 → 下一个 acquire 建**新条目**
pool.release(clientKey(path, lang))     // ← 查的是当前条目，可能是新的！
```

顺序一旦交错就是真实缺陷：文件 A 失败 → 条目 E1 被删 → 文件 B 打开建 E2 → **A 卸载时
`release(key)` 把 E2 减到 0** → 15s 后 E2（B 正在用）被销毁 = 波浪线静默消失。
根因与上一个任务同形：**身份不能用一个派生字符串（key）表达，归还必须绑定到本次取到的那一份**。

```ts
const handle = pool.acquire(key, create);   // CacheHandle<T> { value, release }
handle.release();                            // 只释放这一份；条目已失效时 no-op
```

`CacheHandle.release` 幂等，且持有条目引用 —— 失效条目（`dead`）的归还直接返回，永远不会
碰到同 key 的新条目。`lspClientManager` 的 `acquireLspPlugin` 因此返回
`{ extension, release }`，`releaseLspClient(projectPath, languageId)` **删除**（它正是按 key
归还的入口）。

> **为什么不是「保留死 client 让后续请求快速失败」**：快速失败只是把等待换成错误，
> 用户装了服务器 / 点了 Retry 之后仍然坏 —— 违反 I5，且比超时更难解释。

> **为什么不是「失败后立即重建 client」**：重建要立刻再跑一次 initialize，而服务器仍然
> 不可用（D3 的冷却还没过）→ 变成新的重试风暴。失效 + 下次打开再建是正确节奏。

### D3 · 后端创建失败冷却（I4）

`get_or_create_session` 的慢路径对失败没有任何记忆。新增 `lsp/creation_failure.rs`：

```rust
/// 创建失败的负缓存：同 key 在冷却窗口内不重复探测 / spawn。
pub(crate) struct CreationFailureCache {
    entries: Mutex<HashMap<String, CreationFailure>>,   // { message, at }
}

impl CreationFailureCache {
    /// `now` 由调用方传入 —— 判据是纯函数，测试不依赖真实时钟。
    pub fn lookup(&self, key: &str, now: Instant) -> Option<String>;
    pub fn record(&self, key: &str, message: &str, now: Instant);
    pub fn clear(&self, key: &str);
}

pub(crate) const CREATION_FAILURE_COOLDOWN: Duration = Duration::from_secs(30);
```

接入点（`manager.rs::get_or_create_session`）：

```
key = session_key(path, lang)
if is_alive(key)                       → clear(key); return Ok(key)     // 活会话 ⇒ 旧失败过期
gate.lock()
if is_alive(key)                       → clear(key); return Ok(key)
if let Some(msg) = failures.lookup(key, now) → return Err(Lsp(msg))     // 零探测 / 零 spawn
... 原有慢路径 ...
  任一 Err 返回点                       → failures.record(key, &err.to_string(), now)
  成功                                → failures.clear(key)
```

**清除点必须是显式动作，而且要在「早退」之前**：

| 入口 | 为什么 | 注意 |
| --- | --- | --- |
| `close_session` | 用户 Stop | — |
| `close_session_for_restart` | 用户点 chip Retry / Restart All | **必须在函数开头清**：失败时根本没有 session，现有实现 `let Some(session) = ... else { return }` 会直接返回，清缓存不能放在它后面 |
| `close_sessions_for_project` / `stop_all_sessions_for_project` | 项目停用 / 停止全部 | 停用即「下次激活重新试」 |
| 项目驱逐（`evict_project` 调用点） | 项目被移除 | 防止 key 复活（与证据驱逐同点） |

**为什么是 30s**：要足够长以吞掉「一个文件打开 + 若干 hover/didOpen」的突发（毫秒级到秒级），
又要足够短，让「用户刚装好服务器、直接再开文件」在可接受时间内自愈。显式 Retry 立即清缓存，
所以真正的救援路径不依赖这个数字。**它是常量，不是配置**（YAGNI；要调时改一处 + 用例）。

**为什么不做「按失败种类区分冷却」**：没有第二种失败种类需要不同节奏；先做一个数字，等出现
真实反例再加维度（YAGNI）。

## 4. 前端失败上报：一次一条（I3）

`send()` 的 catch 里今天无条件 `addNotification`。之后：

```
失败 → console.error（每次都记，诊断面）
     → 通知：仅当该 transport 尚未报过本 episode（成功后复位）
成功响应 → failureReported = false（下一个 episode 重新可报）
```

粒度 = transport 实例 = (projectPath, languageId) —— 与「失败场景」同粒度，且 transport 在池里
跨文件存活，所以连开 5 个文件只报 1 次。

> 通知不是 toast：它是通知中心条目（`notificationStore`）。用户可见的 toast 只来自
> `reportFrontendError`（全局 unhandledrejection 兜底）。修完 D1/D2 后那条路径不再被触发，
> **不加白名单过滤**（G5：兜底必须保持兜底）。

## 4b. 上报层：`[object Object]` 不得存在（R7）

2026-12-02 真机追加：JSON-RPC 错误是**普通对象**（`{code, message}`），`reportFrontendError` 的
`String(error)` 把它变成 `[object Object]` —— 用户完全无法判断发生了什么。

两条同时做：

1. **归一化**（`errorMessageOf`）：`Error` 取 `.message`；字符串原样；对象有 `message` 取它
   （这正是 JSON-RPC 的真实原因）；否则有界 `JSON.stringify`（循环引用退化为 `String`）。
2. **无内容则只落日志**（`isUninformativeMessage`）：`''` / `[object Object]` / `{}` /
   `null` / `undefined` 不弹 toast。

判据是「能不能据此采取行动」而不是错误种类 —— 与 `isBenignWarning` 同一理由（一条看不出
内容的提示只会训练用户忽略所有提示）。**不是全局白名单**：真源头必须给出可读原因，
上报层只做最后一道归一并拒绝无内容的展示。

## 4c. 同一次失败只留一条信号（R8）

2026-12-02 真机：同一次「服务器没装」弹出**两条内容逐字相同**的通知：

| 标题 | 来源 | 处置 |
| --- | --- | --- |
| `LSP Connection Error` | `TauriLspTransport.send()` 的 catch 自己 `addNotification` | **删除**：chip 已是常驻用户面，transport 没必要再报一次 |
| `Frontend Error` | 全局 `unhandledrejection`（某个 LSP invoke 未处理） | 保留日志，**不弹 toast**（域级豁免） |

两条同时做：

1. `send()` 失败只 `console.error`（带 project/language 上下文），不再进通知中心。
   原先的 episode 去重表随之删除（它服务的对象就是那条通知）。
2. `lspApi` 所有 invoke 经 `lspInvoke` 包装：错误变 `[lsp-ipc] <command>: <原因>`。
   前缀由 `errorReporting.isLogOnlyError` 消费 —— **日志可归属，toast 不重复**。

**为什么不是「全局 unhandledrejection 一律不报」**：那是最后一道防线，堵住它等于把真错误
一起静音。豁免只针对**已有专属用户面的域**（前缀显式声明），且日志仍在。

## 5. 失败矩阵

| 条件 | 今天 | 之后 |
| --- | --- | --- |
| 服务器二进制不存在（Lua 事故） | 15s 超时 toast × N 文件 | 立即 error 响应（带原因）→ 请求 reject；chip error；通知 1 条/episode |
| 服务器存在但 spawn 后秒退 | 同上（15s） | 同左（立即），后端冷却避免重复 spawn |
| initialize 返回 error | 15s 超时 | 立即 reject → `initializing` catch → 日志；池失效 |
| 服务器在会话中途崩溃 | 在途请求 15s 超时 | 立即 reject（后端 emit 失败 / Err） |
| 通知（didOpen/didChange）失败 | 合成 `id:null` → 客户端 warn | 零响应；仅日志 + 通知去重 |
| 用户在冷却窗口内点 Retry | 无冷却概念 | 清缓存 → 重新尝试（真实原因写回 chip） |
| 用户装好服务器后直接开文件（<30s） | 立即重试（本来就会） | 命中冷却 → 仍报旧错；30s 后自愈 或 点 Retry |

## 6. 兼容与回滚

- 无持久化状态；无协议版本变更（error response 形态是 JSON-RPC 标准）。
- 三个修复彼此独立，可分别回滚：D1（transport）、D2（client manager + pool）、D3（后端 + manager）。
- **D1 与 D2 建议同 commit**：只修 D1 会让 initialize 立即失败并立刻变成 unhandled rejection
  （比 15s 更快地 toast），必须同时有 D2 的 catch 才真正消除 toast。

## 7. 测试策略（Red 优先）

| 层 | 用例 | 断言面 |
| --- | --- | --- |
| transport | `a_failed_request_rejects_with_its_own_id` | handler 收到 `id === 原 id` 的 error 响应 |
| transport | `id_zero_is_attributed` | `id: 0` 同样归属（falsy 陷阱） |
| transport | `a_failed_notification_synthesizes_nothing` | 通知失败 ⇒ 零 handler 调用 |
| transport | `a_failure_is_reported_once_per_transport` | 3 次失败 ⇒ 1 条通知；成功后失败 ⇒ 2 条 |
| transport | `json_rpc_errors_surface_as_errors` | `annotateLspRequestErrors` 后 `instanceof Error` 且含原因 |
| client manager | `initialize_failure_is_observed` | 无 unhandled rejection |
| client manager | `initialize_failure_invalidates_the_pool_entry` | 下次 acquire ⇒ 新 client；旧 transport `destroy` 被调用 |
| pool | `invalidate_destroys_immediately_and_release_becomes_noop` | refCount 0 / >0 两种路径 |
| backend | `cached_failure_expires_after_the_cooldown`（纯） | `lookup(key, now)` 两侧 |
| backend | `a_failed_creation_is_not_retried_within_the_cooldown` | 第二次调用：`attempt_diag` 的 Arc 未换代（`Arc::ptr_eq`）、错误文案逐字相同 |
| backend | `an_explicit_restart_clears_the_failure_cache` | 重启后再调用会重新尝试（Arc 换代） |
| backend | `a_successful_creation_clears_the_failure_cache` | 成功一次后缓存为空 |

## 8. 诚实边界

1. **冷却会短暂掩盖「用户刚装好服务器」**：30s 内仍返回旧错误。取舍已写明（Retry 立即清、
   30s 自愈）。若真机反馈刺眼，改一个常量即可。
2. **不解决「服务器根本不可安装」**：Lua 缺 `lua-language-server` 且插件没有安装方式 ——
   这是插件数据/安装策略问题（`installer::install_hint` 已给出修法提示），另立任务。
3. **`lsp-client` 的 `initialize` 不走 `request()`**，所以 `annotateLspRequestErrors` 覆盖不到它；
   D2 的 catch 是它唯一的观察点。
4. **`pool.invalidate` 的瞬时双实例**：旧 client 已 `transport.destroy()`（send 变 no-op），
   新 client 与它并存期间后端会话仍是同一个（后端 `initialize` 返回缓存 capabilities，文档
   登记表按 uri 去重）。这是可接受的最小代价。
   **注意**：并存期间旧句柄的 `release` 必须是 no-op（`CacheHandle` 的身份绑定）——
   按 key 归还的写法会把新条目减掉（见 §3 D2 的缺陷链），用例
   `stale_release_does_not_release_a_new_entry_for_the_same_key` 钉住这一点。
