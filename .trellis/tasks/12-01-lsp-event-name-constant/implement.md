# 实施计划：事件名常量 + 载荷身份

> 依赖 `design.md`。**S1 与 S2 是契约，必须在同一个 commit**（只改一端 = 运行期静默失联，
> 单元测试却各侧全绿）。S3–S5 是消费方，可分别 revert，但同 commit 更省事。

## 前置检查

- [ ] `pnpm check:quick` 绿（基线）
- [ ] 记录当前 LSP 事件相关测试基线：`pnpm vitest run src/features/lsp src/shared/__tests__/lspEventConstant.test.ts`
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --lib lsp` 绿（基线）
- [ ] 确认 `src/shared/events.ts` 中 4 个 `LSP_*_EVENT_PREFIX` 的消费点只有
      `lspStore.ts` / `tauriLspTransport.ts` / 测试 / `lspEventConstant.test.ts`

## S1 后端契约：常量 + 载荷纯函数

**先写用例（Red）**：`src-tauri/src/lsp/transport.rs` 内 `#[cfg(test)]`

- [ ] `diagnostics_payload_carries_project_path`
- [ ] `progress_payload_carries_project_path`
- [ ] `apply_edit_payload_carries_project_path`
- [ ] `session_payload_carries_project_path`
- [ ] 断言同时覆盖「既有字段不丢」（`uri`/`version`/`languageId`/`kind`/`status`/`edit`）

**实现**

- [ ] `src-tauri/src/lsp/types.rs`：删除 4 个 `*_EVENT_PREFIX`，改为字面量常量
      `LSP_DIAG_EVENT = "lsp-diagnostics"`、`LSP_PROGRESS_EVENT`、`LSP_SESSION_EVENT`、
      `LSP_APPLY_EDIT_EVENT`
- [ ] 同文件 `event_names_match_frontend_mirror` 用例改写为断言 4 个完整名字
- [ ] `transport.rs`：4 个 `json!` 抽成纯函数并各加 `projectPath`；`IpcTransport` 改为
      `emit(常量, 纯函数(...))`，删除全部 `format!`
- [ ] `grep -rn "EVENT_PREFIX" src-tauri/src` 必须为 0

**验证**：`cargo test --manifest-path src-tauri/Cargo.toml --lib lsp`

## S2 前端契约：常量 + 事件流 hub

**先写用例（Red）**：`src/features/lsp/__tests__/lspEventStream.test.ts`

- [ ] `one_ipc_listener_per_event_regardless_of_subscribers`（多项目多订阅者 ⇒ `listen` 次数 = 事件种类数）
- [ ] `weird_paths_never_reach_the_event_name`：5 条路径
      （`/Users/x/My Project`、`/Users/x/neeko.v2`、`C:\Users\x\proj`、
      `\\wsl$\Ubuntu\home\x`、`/x/项目 #1 (v2)`）⇒ 监听名恒为常量
- [ ] `events_for_another_project_are_dropped`
- [ ] `unlisten_releases_the_ipc_listener_when_last_subscriber_leaves`
- [ ] `a_failed_listen_does_not_wedge_future_subscriptions`（listen reject ⇒ 可重试，无未处理 rejection）
- [ ] `a_malformed_payload_is_dropped_without_throwing`（`null` / 缺 `projectPath`）

**实现**

- [ ] `src/shared/events.ts`：4 个 `*_EVENT_PREFIX` → 4 个字面量常量（LSP 分组注释同步）
- [ ] 新增 `src/features/lsp/lspEventStream.ts`：`subscribeLspProjectEvent`（泛型约束
      `T extends { projectPath: string }`）+ `__resetLspEventStreamForTests`
- [ ] `src/shared/__tests__/lspEventConstant.test.ts`：镜像表改为 4 个完整名字；
      新增用例「两端都不存在 `*_EVENT_PREFIX`」

**验证**：`pnpm vitest run src/features/lsp/__tests__/lspEventStream.test.ts src/shared/__tests__/lspEventConstant.test.ts`

## S3 `lspStore` 改接 hub

- [ ] 既有用例改写（`lspStore.test.ts` 35 处、`lspDiagnosticsBurst.test.ts` 7 处）：
      `emit(captured, PREFIX+PROJECT, …)` → `emit(captured, LSP_X_EVENT, { projectPath: PROJECT, … })`
- [ ] 新增用例：`events_for_a_foreign_project_do_not_touch_this_projects_slice`
- [ ] 实现：`subscribeToProject` 用 4 次 `subscribeLspProjectEvent`（session / progress /
      diagnostics / profile）替换 4 次 `listen`；返回 `UnlistenFn`（**同步**）
- [ ] 删除 store 内 profile 回调里的 `projectPath` 比较（过滤已在 hub，单一收口）
- [ ] `beforeEach` 调 `__resetLspEventStreamForTests()`；删除不再需要的 `listen` mock 细节
- [ ] `src/features/lsp/types.ts`：`LspDiagnosticsEvent` 加 `projectPath`；
      store 内 `LspSessionStatusEventPayload` / `LspProgressEventPayload` 加 `projectPath`

**验证**：`pnpm vitest run src/features/lsp/store`

## S4 `TauriLspTransport` 改接 hub

- [ ] 用例改写：`tauriLspTransport.test.ts` 9 处事件名 → 常量 + `projectPath` 载荷；
      删除 `destroy 早于 listen resolve 时监听器不得泄漏`（同步订阅后该竞态不存在），
      替换为 `destroy_stops_delivery`（destroy 后零回调）
- [ ] 新增用例：`a_foreign_projects_diagnostics_are_ignored`
- [ ] 实现：`subscribe()` 改用 `subscribeLspProjectEvent`；删除 `destroyed` + in-flight 注销分支
      （`subscribe` 变同步）；`destroy()` 只调 unlisten

**验证**：`pnpm vitest run src/features/lsp/transport`

## S5 `LspSubscriptionBridge` 同步化

- [ ] 用例（`src/features/status-bar/__tests__/StatusBarBridges.test.tsx`）：
      `mount_subscribes_synchronously`（无 flush 即有订阅）、`unmount_releases`（零回调）
- [ ] 实现：去掉 `cancelled` / `.then`；`subscribedRef` 语义保留（防重复订阅）；
      `lspListSessions` 初始态拉取保留

**验证**：`pnpm vitest run src/features/status-bar/__tests__/StatusBarBridges.test.tsx`

## S6 护栏 + 文档

- [ ] `tools/guards/checks/check_event_constants.py`：新增 **A4**（`src/**` + `src-tauri/src/**`
      出现 `EVENT_PREFIX` 标识符 ⇒ 违规）；更新 docstring 里「前缀式名字不纳入判据」的边界声明
      （改成「已消灭派生形态，由 A4 拦截回归」）
- [ ] `tools/guards/tests/test_check_event_constants.py`：A4 正/反用例各一
- [ ] `python3 tools/guards/run.py run --only check_event_constants`
- [ ] `.trellis/spec/backend/lsp-domain.md`：§3 契约 1 与 5（事件名 → 常量 + `projectPath` 载荷）、
      §6 测试要求
- [ ] `.trellis/spec/frontend/api-layer.md`：事件表 `lsp-diagnostics-{project_path}` 行 →
      `lsp-diagnostics`（+ 4 行补全），「事件监听」小节补「名字常量 / 身份进载荷 / 单一 hub 过滤」
- [ ] 根 `AGENTS.md` 红线 5 补一句：**禁止把路径或用户文本派生进事件名**（唯一例外：opaque id）
- [ ] `src/shared/utils/languageRegistry.ts` 的历史引用保持不动（它讲的是事故史）

## S7 真机验证（本任务唯一不可替代的验收）

在路径含空格或点的项目上（临时建一个 `mkdir "/tmp/My Project"` 即可）：

- [ ] 无 `invalid args event for command listen`
- [ ] LSP chip 状态随会话变化；诊断波浪线出现
- [ ] 自动导包生效
- [ ] 两个含特殊字符的项目之间切换，诊断不串
- [ ] 日志无 `Failed to emit` 的 LSP 事件行

## 收尾

- [ ] 只跑一次 `pnpm check:quick`
- [ ] `python3 ./.trellis/scripts/add_session.py --title "..." --commit "<hash>"`
- [ ] 不主动提交（等用户确认）

## 回滚表

| 步骤 | 独立可回滚 | 回滚后果 |
| --- | --- | --- |
| S1 | ✗（与 S2 同 commit） | 只回 S1 = 后端发新名、前端听旧名 ⇒ 静默失联 |
| S2 | ✗（与 S1 同 commit） | 同上 |
| S3 | ✓ | store 不订阅 ⇒ 状态/诊断面板空；transport 仍工作 |
| S4 | ✓ | 波浪线/自动导包失效；store 仍工作 |
| S5 | ✓ | bridge 回退到 Promise 形态（需同时保留 `subscribeToProject` 的 Promise 包装） |
| S6 | ✓ | 护栏与文档回退，功能不受影响 |

## 执行记录（2026-12-01）

S1–S6 已完成，`pnpm check:quick` 43/43 绿；`cargo test --lib lsp` 324 passed。

**与计划的偏离（均为加固，非缩水）**

1. `TauriLspTransport.destroyed` **保留**：它还有第二个消费点（`send()` 的僵尸 client 闸，
   防 duplicate didOpen 事故）。只删了 in-flight 注销分支，并把闸前移到 `subscribe()` 入口
   （新用例 `subscribing_after_destroy_registers_nothing`）—— 同步订阅后 `.then` 里的判活没了，
   不补这一刀就会在 destroy→subscribe 顺序下泄漏监听。
2. `LspSubscriptionBridge` 保留一个 `disposed` 标志：`lspListSessions()` 仍是异步的，
   卸载后迟到会写 `setSessionState`。这是 effect 生命周期，不是领域状态影子副本；
   新用例钉住。
3. `lspListSessions()` 补 `.catch`（与本任务同族的未处理 rejection）。
4. hub 用例 7 条（计划 6 条）：新增 profile 过滤用例 —— store 自己的 `projectPath` 比较被删掉后，
   必须在 hub 侧钉住。
5. 护栏 A4 的扫描面含注释 ⇒ `src/shared/utils/languageRegistry.ts` 的历史注释改写
   （不再出现该标识符），不为注释开 allowlist。
6. A4 不设「扫描面为空」分支：`src/shared/events.ts` 本身就在 `src/**` 里，它缺失时
   A1–A3 已先报错（写成 broken 分支会是不可达代码）。

**未完成**

- S7 真机验证（需含空格 / 点的真实项目路径，由用户执行）。
- 冷缓存下 `lint_fe` 会超 300s 预算（暖缓存 229s）；本次首次 `check:quick` 因此报
  「护栏自身失效」，重跑即绿。**建议另立任务**把该 gate 预算调到 600s（对齐
  `lint_rust_all_targets`），不混进本任务的 commit。
