# LSP 事件名改为常量 + 载荷身份（消灭路径派生事件名）

> 真机反馈：项目名含特殊符号时报 `[Frontend Error] invalid args event for command listen:
> Event name must include only alphanumeric characters, -, /, : and _`（2026-12-01 18:01:09）。

## 动机：一条外部约束被领域数据触发

Tauri 2 在 IPC 入口校验事件名字母表（`tauri-2.12.3/src/event/event_name.rs:9-15`）：

```rust
fn is_event_name_valid(event: &str) -> bool {
  event.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '/' || c == ':' || c == '_')
}
```

Neeko 的 4 个 LSP 事件名把**原始项目路径**拼进名字：

| 事件 | 后端 emit | 前端 listen |
| --- | --- | --- |
| `lsp-diagnostics-{projectPath}` | `src-tauri/src/lsp/transport.rs:94` | `lspStore.ts:417`、`tauriLspTransport.ts:150` |
| `lsp-progress-{projectPath}` | `transport.rs:122` | `lspStore.ts:379` |
| `lsp-session-{projectPath}` | `transport.rs:168` | `lspStore.ts:344` |
| `lsp-apply-edit-{projectPath}` | `transport.rs:146` | `tauriLspTransport.ts:190` |

路径的合法字母表由用户与操作系统决定。空格、`.`、`\`、`#`、`@`、`(`、`,`、`$`、`+`、`~`、
`%`、`&`、`'`、`;`、`=`、`[`、`]`、`{`、`}`、`^`、`` ` ``、`<`、`>`、`?`、`*`、`|`、`"`
**全部**不在 Tauri 的字母表内。所以这不是「罕见特殊符号」：

- macOS：`/Users/x/My Project`、`/Users/x/neeko.v2` 就够（空格 / 点）；
- Windows：路径自带 `\` ⇒ **每一个项目**；
- WSL：`\\wsl$\Ubuntu\home\x` 同时含 `\` 与 `$`。

### 失败链（比报错更严重）

1. `subscribeToProject` 的第一个 `await listen(...)` reject ⇒ 函数**在返回 unlisten 之前**抛出；
2. `LspSubscriptionBridge` 的 `.then` 永不执行、没有 `catch` ⇒ 未处理 rejection（用户看到的前端错误）；
3. 该项目的会话状态、诊断、`workspace/applyEdit` **全部失效**（监听从未建立）；
4. `subscribedRef.current` 在成功前已赋值 ⇒ 切走再切回也不重试，直到重启应用；
5. 后端 `emit` 同样失败，只进 `log::error` —— 双端都静默。

### 关键认识：不是「编码没做对」，是**两个抽象层级被混同**

事件名是**传输层地址**，字母表由传输层决定；项目路径是**领域数据**，字母表无界。
把后者塞进前者，正确性就依赖于「该数据的每个字符恰好落在传输层字母表内」——
这个命题对路径恒假。任何「把路径编码成合法字符串」的补丁（哈希 / 转义 / 替换）都保留了
这条错误依赖，只是把失败概率降低。

**本仓的正确形态已经存在，而且不止一处**：

| 通道 | 形态 | 出处 |
| --- | --- | --- |
| DAP | 2 个常量事件名 + `sessionId` 载荷 | `src-tauri/src/dap/events.rs`、`runner/store/debug/eventsSlice.ts:55` |
| 文件变更 | `file-changed` + `project_id`/`workspace_key` 载荷 | `common/file/watcher/types.rs:36-43`、`shared/hooks/useFileChangedEvent.ts` |
| Git 状态 | `git-status-snapshot` + `workspace_key` 载荷 | `shared/types/git.ts:253-258` |
| **LSP profile** | `lsp-project-profile` + `payload.projectPath` 过滤 | `lspStore.ts:396`（**同一个 store**） |

LSP 的另外 4 个事件是整个仓库里唯一的例外 —— 而且同一个 store 里就并存着正确写法。
所以本任务是**一致性回归**，不是新设计。

## 目标

| # | 目标 |
| --- | --- |
| G1 | 事件名合法性**与项目路径无关**：任意路径、任意环境（Local / WSL / SSH）都能建立订阅 |
| G2 | 事件名是**协议常量**，双端同源；任何身份信息只走载荷 |
| G3 | 跨项目隔离由**载荷过滤**保证，且过滤是**单一收口**（一个模块），不是 4 处各写一遍 |
| G4 | 订阅建立不再依赖 IPC 往返 ⇒ 「先订阅后拉取」的顺序契约、失败不重试、in-flight 注销竞态一并消失 |
| G5 | 新增 LSP 事件漏带 `projectPath` 时**编译期**报错（类型约束，不是纪律） |
| G6 | 把「事件名不得派生」变成判据（护栏 + spec），使下一个域不会再犯 |

## 非目标

- **不改终端事件** `terminal-input-{uuid}` / `terminal-output-{uuid}` / `terminal-closed-{uuid}`：
  后缀是 opaque UUID（字母表有保证），且终端输出是高频流，per-session 频道是真实的性能边界。
  这是「允许插值」的唯一合法形态，写进规则而不是改掉。
- **不改 `lsp_*` command 签名**：不引入 `projectId` 穿透（路径仍是 LSP 域主键，只是不再进名字）。
- 不改状态机 / 诊断投影 / burst 收敛逻辑（`lspStore` 的写入语义逐字不变）。
- 不引入后端「频道注册表 / 路由表」、不新增订阅命令。
- 不做「非活动项目的 LSP 事件不过 IPC」的优化（代价如实记录，见 design.md §11）。

## 需求

### R1. 4 个 LSP 事件名改为常量

`lsp-diagnostics` / `lsp-progress` / `lsp-session` / `lsp-apply-edit`（保持现有词干，日志与 grep 不断裂），
双端各一处常量源（`src-tauri/src/lsp/types.rs` ↔ `src/shared/events.ts`），前缀常量删除。

**判据**：两端源码中不再存在 `LSP_*_EVENT_PREFIX` 标识符；四个名字是字面量常量。

### R2. 身份进载荷

4 个事件的载荷新增 `projectPath: string`（camelCase，与既有 `languageId` / `progressPct` 一致）。

**判据**：Rust 侧 4 个载荷构造为**纯函数**并被单测钉住（`projectPath` 在场且等于入参）；
前端 4 个载荷类型都含 `projectPath`。

### R3. 前端订阅收敛为「每事件一次 listen + 按 projectPath 过滤」

新增 LSP 事件流 hub：每种事件全应用只 `listen` 一次（refCount + 代际守卫，形态照
`shared/hooks/useFileChangedEvent.ts`），回调按 `payload.projectPath` 扇出给订阅者。
`lspStore.subscribeToProject(path)` 与 `TauriLspTransport` 改为向 hub 订阅。

**判据**：`subscribeToProject` 对同一项目调用两次，IPC `listen` 次数不增（仍是每事件 1 次）；
发给 A 项目的事件不触发 B 项目的订阅回调（显式用例）。

### R4. 订阅同步化

hub 订阅是同步的（无 IPC 往返）。`subscribeToProject` 返回 `UnlistenFn`（不再是 `Promise`），
`LspSubscriptionBridge` 去掉 `cancelled` / `.then` 舞蹈。

**判据**：bridge 挂载即完成订阅（不需要 flush 微任务）；卸载后订阅回调零调用。

### R5. 载荷形状由类型约束

hub 的订阅签名要求载荷类型满足 `{ projectPath: string }`；新增事件漏带该字段 → `tsc` 报错。

**判据**：hub 的泛型约束存在，且 `LspDiagnosticsEvent` / progress / session / applyEdit 类型均满足。

### R6. 护栏

- 扩展 `tools/guards/checks/check_event_constants.py`：新增判据 **A4「禁止 `*_EVENT_PREFIX` 派生形态」**
  （Rust + TS 全仓），并更新其 docstring 里「前缀式名字不纳入判据」的边界声明；
- spec 写清协议规则（`frontend/api-layer.md` 事件表 + `backend/lsp-domain.md` 事件名契约），
  根 `AGENTS.md` 红线 5 补一句「禁止把路径 / 用户文本派生进事件名」。

**判据**：把任意一处改回 `format!("{}{}", LSP_DIAG_EVENT, path)` 形态，护栏转红。

### R7. 真机判据（本任务唯一不可替代的验收）

在**路径含空格或点**的项目上（如 `/Users/x/My Project`、`/Users/x/neeko.v2`）：

- [ ] 启动后无 `invalid args event` 前端错误；
- [ ] 状态栏 LSP chip 出现并随会话状态变化（starting → ready/indexing）；
- [ ] 编辑文件出现诊断波浪线，Problems 面板同步；
- [ ] 自动导包（`workspace/applyEdit`）生效；
- [ ] 切到另一个（同样含特殊字符的）项目，两边诊断不串。

## 验收标准

| # | 判据 | 证据 |
| --- | --- | --- |
| AC1 | 4 个事件名是常量，双端同值 | `lspEventConstant.test.ts` + `lsp/types.rs::event_names_match_frontend_mirror` |
| AC2 | 载荷含 `projectPath` | Rust 载荷纯函数单测（4 条）+ 前端类型 |
| AC3 | 畸形路径下订阅正常工作 | hub 用例：`/Users/x/My Project`、`neeko.v2`、`C:\Users\x\p`、`\\wsl$\U\p`、`/x/项目 #1 (v2)` 均只 listen 常量名 |
| AC4 | 跨项目隔离 | store / transport 用例：A 的事件不触发 B 的回调 |
| AC5 | 每事件仅一次 IPC listen | hub 用例：多项目多订阅者 ⇒ `listen` 调用次数 = 事件种类数 |
| AC6 | 订阅同步、卸载对称 | bridge 用例：挂载即订阅、卸载后零回调 |
| AC7 | 派生形态被护栏拦住 | `tools/guards/tests/test_check_event_constants.py` 新增 A4 用例 |
| AC8 | 真机 R7 全绿 | 用户实测记录（日志 + 截图） |

## 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 名字变更漏改一端 ⇒ 静默失联（历史事故形态） | 双端同 diff；`lspEventConstant.test.ts` 逐字互锁 + 覆盖集完整性用例 |
| hub 过滤写错 ⇒ 跨项目串诊断 | 过滤收敛到**一个**模块；A3/AC4 用例钉住；串项目是可见可测的失败，优于今日的静默失联 |
| hub 模块级状态在测试间泄漏 | 暴露 `__resetLspEventStreamForTests()`（照 `__resetLspClientPoolForTests` 先例），用例 `beforeEach` 调用 |
| 订阅同步化改动 bridge 引入回归 | 独立步骤（S5）+ bridge 用例先 Red；可单独回滚 |
| 非活动项目的 LSP 事件仍跨 IPC | 如实记录（design.md §11），不做优化；量级 = 存活会话数 − 1（通常 0–2） |
