# 实施计划：失败即时 / 可归属 / 只报一次

> 依赖 `design.md`。**S1 与 S2 必须同 commit**：只修 D1 会让 initialize 立即失败并立刻变成
> unhandled rejection（比 15s 更快地弹 toast），必须同时有 S2 的 catch。S3 独立可回滚。

## 前置检查

- [ ] `pnpm check:quick` 绿（基线）
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib lsp` 绿（基线）
- [ ] 确认 `@codemirror/lsp-client` 的 `LSPClient.initializing` 是公开字段（`index.d.ts:299`）
- [ ] 记录现状：`rg -n "id: null" src/features/lsp/transport/tauriLspTransport.ts` 命中 1 处

## S1 前端：错误响应按请求 id 归属（D1）

**先写用例（Red）**：`src/features/lsp/transport/__tests__/tauriLspTransport.test.ts`

- [ ] `a_failed_request_rejects_with_its_own_id`：`invoke` reject ⇒ handler 收到 `id === 1` 的 error 响应
- [ ] `id_zero_is_attributed`：message 的 `id: 0` ⇒ 同样回 `id: 0`（falsy 陷阱）
- [ ] `a_failed_notification_synthesizes_nothing`：无 id 的 message 失败 ⇒ handler 零调用
- [ ] `a_failure_is_reported_once_per_transport`：连续 3 次失败 ⇒ `addNotification` 1 次；
      一次成功后再次失败 ⇒ 2 次
- [ ] `json_rpc_errors_surface_as_errors`：`annotateLspRequestErrors` 后
      `err instanceof Error` 且 message 含后端原因（不是 `[object Object]`）

**实现**

- [ ] `tauriLspTransport.ts`：私有 `messageIdOf(message): string | number | null`
      （`typeof id === 'number' || typeof id === 'string'`，不用 falsy 判断）
- [ ] `send()` catch：有 id → 同 id 的 `{ jsonrpc, id, error: { code: -32603, message } }`；
      无 id → 不合成响应
- [ ] 通知去重：`private failureReported = false`；catch 里 `if (!this.failureReported) { report; this.failureReported = true }`；
      `.then` 成功响应时复位
- [ ] `lspClientManager.ts::annotateLspRequestErrors`：非 Error 的 JSON-RPC error
      → `new Error(\`LSP ${method} failed: ${message}\`)`；超时映射保持不变

**验证**：`pnpm vitest run src/features/lsp/transport`

## S2 前端：initialize 失败被观察 + 池失效（D2）

**先写用例（Red）**

- [ ] `src/features/lsp/idleRefCountedCache.test.ts`：
      `invalidate_destroys_immediately_and_release_becomes_noop`（refCount 0）
      / `invalidate_waits_for_the_last_release`（refCount > 0，释放后销毁且只销毁一次）
- [ ] `src/features/lsp/hooks/__tests__/lspClientManager.test.ts`：
      `initialize_failure_is_observed`（无 unhandled rejection、`reportFrontendError` 未被调用）
      / `initialize_failure_invalidates_the_pool_entry`（下次 acquire ⇒ 新 client，旧 transport
      `destroy` 被调用）

**实现**

- [ ] `idleRefCountedCache.ts`：`acquire` 返回 **`CacheHandle<T>`**（`{ value, release }`，
      释放绑定到本次条目、幂等、失效条目 no-op）；新增 `invalidate(key)`（取消计时器、
      立即销毁并删条目）；**删除按 key 的 `release(key)`**（它正是“旧句柄减掉新条目”的入口）
- [ ] `lspClientManager.ts`：`acquireLspPlugin` 返回 `{ extension, release }`；删除
      `releaseLspClient`；`client.connect()` 后
      `void client.initializing.catch((err) => { console.error(...); pool.invalidate(key); })`
- [ ] `useLspClient.ts` 改用句柄的 `release`；`index.ts` 导出 `LspPluginHandle` 类型
- [ ] 确认 `pool` 的 `onDestroy` 仍只 `transport.destroy()`（client 已随 handler 清空脱离）

**验证**：`pnpm vitest run src/features/lsp/hooks src/features/lsp/__tests__/idleRefCountedCache.test.ts`

## S3 后端：创建失败冷却（D3）

**先写用例（Red）**

- [ ] `src-tauri/src/lsp/creation_failure.rs` 内联单测：
      `cached_failure_expires_after_the_cooldown`（`lookup(key, now)` 两侧边界）
      / `record_overwrites_and_clear_removes`
- [ ] `manager.rs` 用例：
      `a_failed_creation_is_not_retried_within_the_cooldown`（第二次调用：错误文案逐字相同 +
      `attempt_diag` 的 Arc 未换代 —— `Arc::ptr_eq`）
      / `an_explicit_restart_clears_the_failure_cache`（`close_session_for_restart` 后再调用会
      重新尝试，Arc 换代）
      / `a_successful_creation_clears_the_failure_cache`

**实现**

- [ ] 新增 `src-tauri/src/lsp/creation_failure.rs`（`CreationFailureCache` + `CREATION_FAILURE_COOLDOWN = 30s`，
      `lookup` 接收 `now: Instant`），并在 `lsp/mod.rs` 声明 `pub(crate) mod creation_failure;`
- [ ] `manager.rs`：字段 `creation_failures: CreationFailureCache`（`new()` 里初始化）
- [ ] `get_or_create_session`：快路径 / 二次 recheck 命中活会话 ⇒ `clear`；慢路径入口 `lookup`
      命中 ⇒ 直接返回缓存错误（零探测 / 零 spawn）；任一 Err 返回点 `record`；成功 `clear`
- [ ] 清除点：`close_session_impl` 开头、**`close_session_for_restart` 函数开头（在 `else { return }`
      之前）**、`close_sessions_for_project` 每个 key、`stop_all_sessions_for_project`、
      项目驱逐调用点

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml --lib lsp`

## S4 规范与文档

- [ ] `.trellis/spec/backend/lsp-domain.md`：新增「失败路径必须响应 / 归属 / 记忆」小节
      （I1–I5 + 三处缺陷 + 冷却表）；§7 常见坑补一条「`id: null` 的 error 响应等于没响应」
- [ ] `.trellis/spec/frontend/api-layer.md`：「事件监听」之后补「LSP 请求失败」契约
      （error 响应按 id 归属、通知不合成响应、通知去重粒度、`initializing` 必须有 handler）
- [ ] 如涉及红线索引变更则同步（本任务预计不改 AGENTS.md）

## S5 收尾

- [ ] 只跑一次 `pnpm check:quick`
- [ ] `python3 ./.trellis/scripts/add_session.py --title "..." --commit "<hash>"`
- [ ] 不主动提交（等用户确认）

## S6 真机验证（唯一不可替代的验收）

Lua 项目（`/Users/tomgs/workspaces/lua_space/openresty-1.31.9.1`，`lua-language-server` 未安装）：

- [ ] 打开 `.lua` 文件：**无** `[Frontend Error]` toast
- [ ] 状态栏 chip 显示 error + 可读原因（"not found ... install it manually"）
- [ ] 连开 5 个 `.lua` 文件：通知中心至多 1 条 `LSP Connection Error`
- [ ] `~/.neeko/neeko.log`：`Spawning server: language=lua` 至多 1 次 / 30s（不再是每请求一次）
- [ ] 点 chip 的 Retry：后端重新尝试（日志出现新的 `check binary` + `Spawning server`），
      失败后 chip 仍是 error（不弹 toast）
- [ ] 装上 `lua-language-server` 后点 Retry：chip 转 ready，诊断/补全恢复（验证 I5 可恢复）

## 回滚表

| 步骤 | 独立可回滚 | 回滚后果 |
| --- | --- | --- |
| S1 | ✗（与 S2 同 commit） | 只回 S1：请求立即失败但无人 catch ⇒ 更快地弹 toast |
| S2 | ✗（与 S1 同 commit） | 只回 S2：`initializing` 无人接管 ⇒ 与今天相同的 unhandled rejection |
| S3 | ✓ | 回到「每条消息重试 probe/spawn」；功能不受影响，只是噪声与成本回升 |
| S4 | ✓ | 文档回退，功能不受影响 |

## 执行记录（2026-12-01）

S1–S4 已完成；`pnpm check:quick` 绿。S5（journal）、S6（真机）待做。

**偏离与原因**

1. **通知去重粒度改为模块级 episode 表**（键 `projectPath:languageId`，有界 64，成功即清），
   而非 transport 实例字段。原因：S2 的池失效让**失败的 transport 变成一次性对象** ——
   连开 5 个文件会拿到 5 个 transport，实例级去重退化成「每文件一条」，直接违反 R4/AC8。
   用例 `a_failure_episode_is_reported_once_across_transports` 钉住。
2. **`invalidate` 必须与「句柄式归还」同时落地**（本轮发现的设计缺陷）：`release(key)` 按 key
   查当前条目 —— 失效删条目后同 key 会建**新条目**，旧视图卸载时会把新条目减到 0 并提前销毁
   （正在用的 client 15s 后静默消失）。因此 `IdleRefCountedCache.acquire` 改为返回
   `CacheHandle<T>`（`{ value, release }`，幂等 + 失效条目 no-op），`lspClientManager` 的
   `acquireLspPlugin` 返回 `{ extension, release }`，`releaseLspClient` 删除。
   回归钉：`stale_release_does_not_release_a_new_entry_for_the_same_key`。
3. 冷却缓存条目额外存 `project_path` + `evict_project`：项目驱逐无法靠逐 key `clear` 覆盖
   （失败尝试没有会话对象，`close_sessions_for_project` 只遍历活会话的语言）。
4. 冷却 `record` 用**失败时刻**的 `Instant::now()`（不是进入慢路径前的 `now`），否则慢路径
   耗时（spawn + 握手）会吃掉窗口。
5. 新增 `creation_failure_message()`：`AppError::Lsp` 取内层文案，否则出现
   `LSP error: LSP error: …` 双前缀 —— 「第二次错误文案逐字相同」用例第一次运行就抓到了它。
6. `stop_all_sessions_for_project` 按**项目级 evict** 清缓存（含无会话的失败键），比逐 key 更宽。

**Red / 变异证据**：S1 transport 4 条先红；S2 3 条先红（含生产现场同形的 unhandled rejection）；
`annotate` 3 条先红；池的 `stale_release_*` 在旧 API 上必红。后端「禁用冷却命中」→ 红、
「把 restart 清缓存移到早退之后」→ 红；前端「去重失效」→ 2 条红。

**追加（2026-12-02 真机 `[object Object]`）**：上报层加 R7 —— `errorMessageOf` 对象取
`message` / 有界 JSON，`isUninformativeMessage` 对无内容错误只落日志不弹 toast。
用户诉求原话：「这种错误就不要报了，都看不到是什么内容」。
> 已用真实 `LSPClient` + 真实 `TauriLspTransport` 临时探针验证：**无 catch** 时 `initializing`
> 的 rejection 就是 `{code:-32603, message:'LSP error: …'}`（即 `[object Object]` 的来源）；
> **有 catch** 时 unhandled 为空 —— 说明该 toast 已由 S2 消除，若仍出现则是 dev bundle 未更新。

**追加（2026-12-02 真机「两条一样的通知」）**：R8 —— 同一次失败只留一条信号。

- `TauriLspTransport.send()` 失败**不再**发 `LSP Connection Error` 通知（chip 是常驻用户面）；
  原先服务该通知的 episode 去重表一并删除（`__resetLspFailureEpisodesForTests` 随之消失）。
- `lspApi` 全部 invoke 经 `lspInvoke` 包装 → `[lsp-ipc] <command>: <原因>`；
  `reportFrontendError` 对该前缀**只落日志不弹 toast**（域级豁免，日志仍可归属）。
- 用例：`a_send_failure_adds_no_notification_of_its_own`、`lspApiErrors.test.ts`（3 条）、
  `errorReporting.test.ts`「LSP IPC 失败只落日志」。

## 审查后修复（neeko-check 增量审核 → 2 W / 4 N）

原则：**同一原理必须贯彻到每一扇门**；机制与策略分离；能删的冗余证明不可达后删掉。

1. **[W] `invalidate` 仍按 key → 改为句柄绑定。** `CacheHandle` 新增 `invalidate()`（闭包捕获
   条目，内部 `dead` 闸 + `entries.get(key) !== entry` 身份闸）。删掉按 key 的公开 `invalidate` ——
   与 `release(key)` 同一类别名隐患（慢 initialize 的迟到失败会删掉刚建好的新条目）。
   `release` 与 `invalidate` **不互斥**（文件可能在 initialize 飞行中就关闭），幂等位分开：
   `released`（每次 acquire）/ `entry.dead`（条目级）。
   回归钉：`stale_invalidate_does_not_destroy_a_new_entry_for_the_same_key`、
   `invalidate_after_release_still_destroys_the_entry`。
2. **[W] api 层承载错误策略 → 机制/策略分离。** 新增 `shared/utils/ipcError.tagIpcError`
   （域无关、可复用；原因归一化复用 `errorMessageOf`，杜绝 `[object Object]`）；
   `errorReporting` 导出**具名**前缀 `LSP_IPC_ERROR_PREFIX`（策略单一源，替代
   `LOG_ONLY_ERROR_PREFIXES[0]` 的下标耦合）。`lspApi` 只剩三行组合，并在
   `api-layer.md` 登记这条显式例外。用例：`ipcError.test.ts`（3 条）。
3. **[N] 对象错误退回 `[object Object]`** → 由 `tagIpcError` 复用 `errorMessageOf` 解决。
4. **[N] 畸形载荷告警永久静音** → 改为每事件有界预算（3 条），用例
   `malformed_warnings_are_bounded_per_event`。
5. **[N] 热路径写锁** → 证明快路径 `clear` 冗余后**删除**（记录只在慢路径失败时写，成功即清；
   会话活着 ⇒ 上次尝试成功 ⇒ 记录已清）。同时删掉断言该不可达状态的用例，改为在
   `creation_failure.rs` 模块头写明「写入/清除单点」不变量。
6. **[N] 失败文案与证据重复存储** → 在模块头写明取舍（证据长存 / 冷却瞬态，不让瞬态调度
   耦合到证据格式）。
7. **[N] `TEST_PROJECT = "/tmp/proj"`（既有）** → **未改**：它是既有多处用例共用的不透明键
   （仅进 `Path::new` + 对不存在目录的扫描回退），改动会牵动大批无关用例；留给未来统一迁移
   到 `common::testing::abs_fixture`。
