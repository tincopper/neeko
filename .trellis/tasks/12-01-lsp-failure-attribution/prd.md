# LSP 失败必须即时、可归属、只报一次

> 真机反馈（2026-12-01 21:59）：打开 Lua 项目里的文件，每次弹
> `[Frontend Error] LSP request timed out (language server did not respond in time)`，
> 恰好 15 秒后出现。

## 动机：一次「服务器不可用」被拆成了三个缺陷

日志（`~/.neeko/neeko.log`，项目 `/Users/tomgs/workspaces/lua_space/openresty-1.31.9.1`）：

```
21:58:12.635 [installer] check binary=lua-language-server found=false
21:58:12.635 [instance]  lua-language-server not found in project env, attempting auto-install for: lua
21:58:12.635 [instance]  No auto-install method for lua, skipping
21:58:12.635 [instance]  Spawning server: language=lua binary=["lua-language-server"] ...
                         ← 无后续：spawn 失败
21:58:27.637 [Frontend][unhandledrejection] LSP request timed out (language server did not respond in time)
timeoutRequest@.../@codemirror_lsp-client.js:2919
                         ← 恰好 +15s
```

后端**已经**把失败送出来了：`manager.rs` 的 build 失败分支会 `emit_session_error(...)`
（状态栏 chip 据此显示 error + Retry + View Logs）。用户看不到它，因为前端在三处把失败丢了：

| # | 缺陷 | 机制 |
| --- | --- | --- |
| **D1** | **错误响应不可归属** | `tauriLspTransport.send()` 在 `invoke('lsp_transport')` 失败时合成 `{ jsonrpc, id: null, error }`。失败的是一次**请求**（`initialize`，id=1），而 `id: null` 对请求非法 —— `@codemirror/lsp-client` 的 `receiveMessage` 按 `r.id == value.id` 匹配（dist `index.js:652`），匹配不到 ⇒ 该请求继续挂到自己的 `timeout`（15s）才由 `timeoutRequest` 抛出裸 `Request timed out`。**任何** `lsp_transport` 失败都退化成 15s 超时，而不是立即、带原因的失败 |
| **D2** | **初始化失败无人接管** | `lspClientManager.acquireLspPlugin` 里 `client.connect(transport)` 的返回值被丢弃，`client.initializing`（`index.d.ts:299`，公开字段）没有任何 `catch`。dist `connect()` 把 initialize 的 rejection 接到 `this.init.reject` ⇒ **unhandled rejection** ⇒ 全局 handler 弹 `[Frontend Error]`。且失败的 client 被池复用（`idleRefCountedCache`），该 (project, language) 直到池条目 idle 销毁前永远失败 —— 用户点 chip 的 Restart 也不会让它复活 |
| **D3** | **失败不被记住** | `ensure_session_async` 在**每条** `lsp_transport` / `lsp_request` 上调用 `get_or_create_session`，而后者对失败没有任何负缓存：每次都要重新 `check_plugin_installed` → 探测 → spawn → 失败。一个文件的 didOpen + 若干次 hover 就是若干轮真实进程尝试 |

三者叠加的结果：**一次「服务器没装」被放大成「每个文件一次 15 秒等待 + 一条 toast + 一轮 spawn 尝试」**。

### 关键认识：请求-响应完备性

LSP 是请求-响应协议。客户端对每个请求启动一个超时计时器；**服务器侧任何「失败但不响应」的路径
都会退化成超时**，而超时与「服务器挂死」在客户端不可区分。所以失败处理的正确性判据不是
「有没有记日志」，而是：

> **每个请求必须得到恰好一个响应（result 或 error），或被显式取消。**

当前实现有三处违反它：D1（响应存在但不可归属 ≡ 没有响应）、D2（initialize 的失败没人接）、
D3（失败不记忆，导致重复的真实进程成本）。

## 目标

| # | 目标 |
| --- | --- |
| G1 | 请求失败**立即** reject，且错误消息带真实原因（不再是 15s 超时） |
| G2 | 失败**只报一次**：一次失败场景一条用户可见信号，落在 chip + View Logs（已存在的面），不刷 toast |
| G3 | 失败**可恢复**：显式重试（chip Restart）或新会话起点能让 LSP 重新工作；失败的 client 不被池永久复用 |
| G4 | 失败**被记住**：同 (project, language) 的创建失败在冷却窗口内不重复探测 / spawn |
| G5 | 全局错误上报保持「最后一道防线」语义：不为这类缺陷加白名单过滤 |

## 非目标

- 不改 LSP 协议语义（capabilities / 诊断 / 文档生命周期）。
- 不做 `lua-language-server` 的自动安装（无安装源，属插件数据问题，另立任务）。
- 不改状态栏 chip UI（error + Retry + View Logs 已存在）。
- 不吞掉真实错误（不加 `unhandledrejection` 全局过滤 / 消息白名单）。

## 需求

### R1. 错误响应按请求 id 归属

`TauriLspTransport.send()` 在 invoke 失败时：从 message 里取 `id`（`number | string`，
**含 `0`**）。有 id → 回**同 id** 的 JSON-RPC error response；无 id（通知）→ **不合成任何响应**
（通知本无响应通道，合成只会让客户端 `warn "response for non-existent request null"`）。

**判据**：单测里 `invoke` reject ⇒ 同 id 的 error response 被投递；`id: 0` 同样被归属；
通知失败零响应。

### R2. initialize 失败被观察

`acquireLspPlugin` 对 `client.initializing` 挂 handler：失败只落日志（按 key 节流），
**不产生 unhandled rejection**，不弹 toast（chip 是用户可见面）。

**判据**：initialize 失败后 `reportFrontendError` 未被调用、无未处理 rejection、日志恰一条。

### R3. 失败的 client 不得被池永久复用

initialize 失败 ⇒ 该 (project, language) 的池条目**失效**（refCount 归零时销毁；
refCount > 0 时标记为 condemned，释放后销毁）。下一次打开文件必须新建 client。

**判据**：失败后 `acquireLspPlugin` 再调一次 ⇒ 新 client（旧 transport `destroy` 被调用）；
refCount 语义不破（未释放前不销毁、释放后销毁、不复活）。

### R4. 一次失败一条信号

`send()` 失败的通知上报按 transport 实例去重（`projectPath + languageId`），成功响应后复位。
连续 N 次失败 ⇒ 1 条通知；恢复后再失败 ⇒ 再 1 条。

**判据**：3 次连续失败 ⇒ `addNotification` 1 次；一次成功后再失败 ⇒ 2 次。

### R5. 后端创建失败冷却

`LspManager` 记录创建失败 `(message, at)`；冷却窗口内（30s）同 key 的
`get_or_create_session` **直接返回缓存的错误**，不做 `check_plugin_installed` / 探测 / spawn。
成功创建、显式重启（`close_session_for_restart`）、停止（`close_session`）、
项目停用（`evict_project`）清除记录。

**判据**：连续两次 `get_or_create_session` ⇒ 第二次零探测 / 零 spawn、错误文案与第一次逐字相同；
重启后再次调用会重新尝试；成功一次后缓存清空。

### R6. 冷却判据是纯函数

`Instant` 比较抽成可注入 `now` 的纯逻辑（`CreationFailureCache::lookup(key, now)`），
测试不依赖真实时钟。

**判据**：用例传任意 `now` 断言新鲜 / 过期两侧。

### R7. 上报层不得输出无内容消息（2026-12-02 真机）

`reportFrontendError` 收到**对象**时不得用 `String()`（得到 `[object Object]`）：
有 `message` 取其值；否则退化为有界 JSON。归一化后仍无内容的（`[object Object]` / `{}` /
`null` / `undefined` / 空串）**只落日志、不弹 toast**。

**判据**：对象 reject（`{code, message}`）⇒ 日志与 toast 都是真实原因；`{}` ⇒ 仅日志、零 toast。

### R8. 同一次失败只留一条信号（2026-12-02 真机：两条通知内容逐字相同）

- `TauriLspTransport.send()` 失败**不再自己发通知**（`LSP Connection Error`）—— 用户可见面是
  状态栏 chip + View Logs（后端 `lsp-session` error 事件驱动），transport 再报一次就是重复。
- `lspApi` 的所有 invoke 统一经 `lspInvoke` 包装：错误变成
  `[lsp-ipc] <command>: <原因>`（可归属），且该前缀在 `reportFrontendError` 里是
  **只落日志、不弹 toast**（域级豁免：该域有自己的用户面）。

**判据**：send 失败 ⇒ 零通知；`lspApi` 失败 ⇒ `Error` 带命令名前缀且不弹 toast。

## 验收标准

| # | 判据 | 证据 |
| --- | --- | --- |
| AC1 | 请求失败立即 reject（< 100ms，非 15s） | `tauriLspTransport.test.ts`：invoke reject ⇒ 同 id error 立即投递 |
| AC2 | `id: 0` 被归属；通知失败零响应 | 同上两条用例 |
| AC3 | initialize 失败不产生 unhandled rejection | `lspClientManager.test.ts`（监听 `unhandledRejection` 或断言 catch 生效） |
| AC4 | 失败后池条目失效、下次新建 | `lspClientManager.test.ts` + `idleRefCountedCache.test.ts` |
| AC5 | 失败上报按 transport 去重 | `tauriLspTransport.test.ts` |
| AC6 | 冷却窗口内不重复 spawn | `manager.rs` 用例（探测计数器 / 记录型 transport） |
| AC7 | 显式重启 / 成功创建清缓存 | `manager.rs` 用例 |
| AC8 | 真机：Lua 项目开文件 ⇒ 无 toast；chip 显示 error + 原因；点 Retry 会重新尝试；安装 lua-language-server 后 ≤30s 内恢复正常 | 用户实测 |
| AC9 | 上报层永不输出 `[object Object]`；无内容错误只落日志 | `errorReporting.test.ts`（对象取 message / 有界 JSON / `{}` 零 toast） |
| AC10 | 同一次失败只一条信号；LSP IPC 错误可归属 | `tauriLspTransport.test.ts`（send 失败零通知）+ `lspApiErrors.test.ts`（`[lsp-ipc] <command>` 前缀 + log-only） |

## 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 同 id error 的 rejection 值是**普通对象**（JSON-RPC error），消费侧 `instanceof Error` 判断失效 | 既有真实服务器错误响应本就是这个形态（非新增）；文案取 `error.message`，并在设计里写明消费侧约定 |
| 冷却让「刚装好服务器」的用户等最多 30s | 显式 Retry 立即清缓存；30s 后自动重试；设计里写明取舍 |
| 池失效时机与 refCount 交互出错 ⇒ 泄漏或提前销毁 | `invalidate` 语义单独用例（0 立即 / >0 待释放 / 不复活） |
| 去重把真实的第二次故障吞掉 | 去重键是 (project, language) 的**失败episode**，成功即复位；不同原因不会合并（复位后重新上报） |
