# Technical Design

## 1. 设计目标与约束

CodeMirror 在 IME composition 期间继续拥有并更新本地文档；Neeko 的快照、LSP 与昂贵派生工作把组字视作一个尚未提交的编辑事务。候选确认后再以最终文档恢复必要工作。

不复制 composition 文本，不检测输入法名称，不阻止或改写正常 composition DOM 事件。gate 只读取 CodeMirror 的 `EditorView.compositionStarted` / `composing` 与事务 `input.type.compose`；所有状态按 `EditorView` 归属。

范围分为三个可独立验证的子任务：

1. editor 本地 gate、快照回写和保存/切换 settle；
2. LSP 应用层请求门控 + `@codemirror/lsp-client@6.2.5` sync patch；
3. 语义查询及重型投影的合并调度。

子任务 2、3 都依赖子任务 1 的稳定 gate API。父任务只做跨层集成、profile 对比和最终验收。

## 2. 统一 composition gate

gate 属于 editor 域；LSP 与其他 feature 通过 editor 公开 API 使用，不得从 LSP 域深导入 editor 内部模块。

建议公开能力：

```ts
isCompositionActive(view): boolean
isCompositionUpdate(update): boolean
waitForCompositionEnd(view): Promise<'settled' | 'destroyed'>
subscribeAfterComposition(view, owner, callback): unsubscribe
```

判定读取 CodeMirror public `EditorView.compositionStarted` / `composing`，并结合事务 `tr.isUserEvent('input.type.compose')`，捕获组合结束附近最后一次仍标记为 composition 的文档事务。gate 不复制文本，也不调用 `preventDefault()`。

**事件顺序约束（锁定 view 6.43.11）**：源码 `computeHandlers()` 先收集插件 `eventObservers`，再追加 CodeMirror 内建 observer，因此插件 composition observer 实际上先于内部 `observers.compositionstart/end` 执行。不能在 `compositionstart` observer 当场读取 getter 并期待它已更新，也不能在 `compositionend` observer 的第一个 microtask 就认为最终 DOM transaction 已完成。gate 可在 composition DOM observer 边沿只设置一个 view-local `pendingEndFlush` 生命周期标记（不存文本）；CodeMirror update listener 以 `input.type.compose` 识别最后组合事务；end 后 settle 需等待内建 observer 排定的 Promise/RAF flush 完成后再复查 public view state 和 pending final transaction。对 Android `flushSoon` 的 RAF 路径也要覆盖。不得在 compositionend observer 内同步 dispatch 或 `toString()`。EditContext 路径由 `@codemirror/view` 接管组合：仍以公开 view 状态/事务为准，不假设一定经过普通 DOM observer。

内部 gate 可使用与 `EditorView` 同生命周期的 ViewPlugin/WeakMap coordinator，但只能存 pending 标记、listener 与代际，不能存文本：

1. compositionstart：标记该 view 活跃；
2. composition update/`input.type.compose`：合并 `pending`；
3. compositionend：安排 observer flush 后的 settle 检查；
4. 最终组合事务到达且 view 不再 active 后，每个 owner 最多通知一次；
5. view 销毁后取消回调并让 waiters 得到 `destroyed`；
6. 通知时若状态仍 active，则继续挂起。

状态按 `EditorView`/owner 归属，不能用全局单槽，否则多个隐藏 file tab 会互相释放或触发对方的待处理任务。

settle 定义：compositionend 后等待 CodeMirror 已调度的 DOM observer / 最终事务完成，验证 view 仍有效且 composition 不活跃，再通知 owner。跨浏览器时序若无法由单一 microtask 保证，用 rAF/事务状态验证，不用固定长 sleep。重复 end/update 要合并成一次通知；view destroy 必须取消回调并让等待者得到 `destroyed`。

## 3. 子任务 1：本地快照和动作边界

`useEditorDocSync` 当前 300ms idle flush 只处理普通输入。组字事务只允许即时首次 dirty 标记和轻量 pending bookkeeping；不得调用 `doc.toString()` 或写入 content snapshot。settle 后把 pending flush 合并到原 300ms 计时器，最终只回写一次。

现有 `editorFlush` 是同步 `void` 接口，但保存、运行前保存、关闭确认和预览切换都消费它。子任务需提供 awaitable settle/flush，并迁移全部真实生产调用点。被取消、被关闭或 view 已 destroy 的异步结果不得写回陈旧 tab；`commitSavedContent` 保留保存期间新输入的并发语义。

关键兼容：

- 快照只含最终已提交文档；脏标记仍可即时显示。
- 外部 revision 推入、重载、LSP applyEdit 和保存基线机制不变。
- 用户明确 discard 可以继续关闭；Save/cancel 路径不得把临时拼音当作用户确认的内容。

## 4. 子任务 2：LSP 同步和请求

### 4.1 应用层请求门控

- 自定义 `createThemedCompletionSource` 在调用 `serverCompletionSource` 前检查 composition；active 时返回 `null`，不能等上游请求发出后再丢响应。
- 自定义 hover 和签名帮助入口在请求前检查 composition。
- F12/定义、引用、格式化等显式用户命令如果可能在 composition 中触发，先 await settle，再从最终 EditorView 读取位置。
- 不强制在 CJK composition end 发补全；最终是否触发仍服从 CodeMirror/既有字符触发规则。ASCII 输入的行为不变。

### 4.2 最小 vendor patch

现有 patched dependency 由 `pnpm-workspace.yaml` 固定到 `@codemirror/lsp-client@6.2.5`，patch 文件基于 `dist/index.js`。只改同步边界：

- `DefaultWorkspace.syncFiles()` 对 `file.view.composing`（必要时结合 `compositionStarted`）的文件不提取/清空 `plugin.unsyncedChanges`，不更新 `file.doc` 与 version；
- 同次 `LSPClient.sync()` 仍可同步其他不在组字中的文件；
- 组合结束后，应用 gate 的 settle listener 调用该 LSP client 一次 `sync()`，被跳过文件的累计 ChangeSet 被发送且只发送一次；
- patch 不全局拒绝 `LSPClient.request()`，避免破坏 initialize、其他 URI 或显式导航语义；请求端由上面的应用层入口按目标 view 门控；
- 必须覆盖自动 `serverDiagnostics().autoSync` 在 composing 超过 500ms 时已提前触发、且 end 后没有新键入的场景：settle callback 会补做一次 sync。

patch 改动需保持最小，并通过真实安装依赖 + stub transport 的测试验证；不能只测一份手写 helper。patch 后清理 `node_modules/.vite`，确认优化 bundle 中确实包含新分支。

## 5. 子任务 3：语义查询与重型投影

公共 `debouncedRefresh` 与 hierarchy scheduler 是优先调度点。composition 期间只合并 pending，不运行全量 parse、documentSymbol、implementation 或其他高成本请求；settle 后按已有 debounce 一轮执行。

对每个候选装饰消费者先用 baseline profile 判定成本，再决定是否门控：

- StateField / RangeSet 必要的位置 map 可以保留；
- full parse、`doc.toString()`、全量 marker discovery、widget/DOM set 构造、全量 semantic query 应延后；
- 诊断新鲜度、hierarchy docGen/latest-wins、test status invalidation 等正确性语义不能因延后而漏失；
- Gutter `markers(view)` 如已成为主耗时，再通过字段引用/版本缓存避免重复扫描；如果 profile 证明不显著，不扩大重构。

## 6. 性能诊断与验收

实现前先在 macOS Tauri 记录 `research/perf-before.md`，固定：文件内容/行数、输入法、WebView/Tauri 版本、LSP 状态、开启的扩展、build mode。至少统计长任务、全文序列化、didChange/completion/semantic request、marker/widget build 次数。

改后用同一条件记录 `research/perf-after.md`。自动化契约证明调度次数和文档内容；实机 profile 证明主线程长任务和输入法候选响应。若基线证据显示其他同步工作才是主因，子任务 3 的范围按证据调整，不能把最初的 completion 假设当结论。

## 7. 兼容、失败和回滚

- gate 无法确认 composition 状态时，对重型外部工作 fail closed；不得影响 CodeMirror 的本地输入。
- view destroy 必须取消 timer、settle subscriber 和过期 dispatch。
- `imeSpaceGuard` 保持原位原行为；它只修 abandoned buffer 的空格。
- 终端仍由 xterm 自己拥有 composition 生命周期，不接入 editor gate。
- 回滚粒度：本地 async flush、LSP patch/request gates、derived-work gates 分别可回滚。若 patch 影响普通 LSP，先移除 patch 并保留应用层 gate；未恢复全量验收前不得结束父任务。

## 8. 相关依据

代码路径与静态证据见 `research/code-path-evidence.md`；profile 假设须由实机 trace 验证。既有 IME 空格修复、编辑器快照、CodeMirror reconfigure 与 hierarchy scheduler 契约见对应 `.trellis/spec/frontend/`。
