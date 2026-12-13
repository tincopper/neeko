# Research: CodeMirror 中文 IME 输入链路

## 范围和证据级别

本记录来自仓库与锁定依赖的静态检查；尚未获得 macOS Tauri 实机 Performance trace。因此“中文卡顿具体由哪一段主导”仍是待验证假设，不能把本记录中的高风险路径写成已证实根因。

## 已确认的实现事实

1. **文件编辑器是非受控文档**：`FileEditorView.tsx` 只提供初始 `value`，不传 `onChange`。`useEditorDocSync.ts` 的 update listener 在首次变脏时写 `isDirty`，并在 300ms 空闲、卸载或显式 flush 时调用 `doc.toString()` 回写。相关契约见 `.trellis/spec/frontend/editor-document-model.md`。
2. **IME 事务可与普通键入事务区分**：锁定的 `@codemirror/view@6.43.11` 用 `Transaction.userEvent` 标记普通键入为 `input.type`，组合输入会细化为 `input.type.compose`；`EditorView` 公开 `compositionStarted` 与 `composing` 两个只读状态。
3. **composition observer 事件顺序已查证**：锁定的 `@codemirror/view@6.43.11` 中 `computeHandlers()` 先把 ViewPlugin `eventObservers` 加进 handler，再追加 CodeMirror 内建 observers；所以插件 observer 先于内建 `observers.compositionstart/end`。内建 compositionend observer 发现 pending DOM records 后排一个 Promise flush；Android 还可能调用 `flushSoon()`，通过 RAF 延迟 flush。不能把 compositionend 回调或其第一个 microtask 当成最终文档事务已完成。实现 gate 必须把最终 `input.type.compose` update 与跨 Promise/RAF 状态复查组合成 settle 屏障。`EditorView.composing`/`compositionStarted` 是只读 getter，但不应在它们尚未由内建 observer 更新时据此判边沿。
4. **补全对 ASCII 拼音前缀敏感**：`@codemirror/lsp-client@6.2.5` 的 `serverCompletionSource` 通过 `[a-zA-Z_]` 识别 identifier 触发字符，随后 `getCompletions()` 先调用 `plugin.client.sync()` 再发 `textDocument/completion`。因此拼音临时串具备触发该路径的条件；是否在实际 Tauri IME 时序中每个字母都成为独立 completion 事务，需实机 trace 确认。
5. **上游自动同步是另一路径**：同依赖的 `serverDiagnostics()` 安装 `autoSync`，每个 `docChanged` 重置 500ms timer，timer 到期调用 `client.sync()`。该路径不会经过 Neeko 的自定义补全包装。
6. **同步真实落点**：`LSPClient.sync()` 调用 `workspace.syncFiles()`，再发送 `textDocument/didChange`。默认 workspace 的 `syncFiles()` 从每个已打开文件的 `LSPPlugin.unsyncedChanges` 生成 change 并清空累计变更。这里可用 per-view `compositionStarted/composing` 精确跳过组字中的文档，而不阻塞其他文件。
7. **其他 LSP 请求入口**：上游 signature help 与自定义 `lspHoverExtension.ts` 都在发送请求前调用 `client.sync()`；层级 lens 由 `hierarchyLoader.ts` 的 400ms debounce 调用后端 LSP API。键盘导航和 hover link highlight 另有入口，需实现时核对可达路径。
8. **派生处理**：通用 `debouncedRefresh.ts` 负责运行 marker 与断点注释行刷新；层级 loader 有独立 scheduler；comment translation plugin 在 `docChanged` 时重算可视区 decorations；统一 gutter `markers(view)` 在 view update 时重建可见 marker set。StateField 的位置映射与同步解析/DOM 重建必须区分，不能为省 CPU 让已有 decorations 使用错误坐标。
9. **IME 行为已存在一条独立修复**：`codemirrorIme.ts` 仅在 `compositionend` 后修复 WKWebView abandoned-pinyin segmentation spaces；它不是组字期间的调度器。本任务不得破坏它，也不得改写正常 composition event。
10. **现有补丁管理方式**：`pnpm-workspace.yaml` 已为 `@codemirror/lsp-client@6.2.5` 配置 `patches/@codemirror__lsp-client@6.2.5.patch`；既有 patch 直接改包内 `dist/index.js`。仓库质量规范要求依赖补丁前先做设计记录，改动后清除 `node_modules/.vite` 或强制 optimize，并验证实际加载补丁。
11. **保存接口目前是同步 flush**：`editorFlush.ts` 暴露同步 `flushEditor` / `flushAllEditors`；Ctrl+S、运行前保存、关闭确认保存与预览切换均消费它们。若保存需要等待 composition 结束，这组接口及调用方要显式迁成可等待契约并覆盖保存并发。

## 根因假设（待 trace 验证）

- H1（高）：ASCII 拼音组字触发 LSP completion，造成请求/IPC 与主线程结果处理竞争输入法候选 UI。
- H2（中）：300ms 文档快照 timer 或 500ms LSP autoSync 在用户停顿选字期间到期，读取/同步临时拼音。
- H3（中）：hierarchy debounce 在组字停顿期启动 documentSymbol/implementation 请求。
- H4（中低）：组字事务引发 comment translation / gutter / status projection 的同步重算或 DOM reconciliation。

必须先记录现状 profile（输入法、Tauri/WebView 版本、文件类型/行数、是否 LSP ready、开启扩展、trace 中的长任务和 IPC/request 数），修复后用同一环境复测。性能验收不能只依据 jsdom 定时器测试。

## 关键设计约束

- 以 CodeMirror public composition 状态和 `input.type.compose` 事务识别组合；不复制 composition 文本，也不按拼音/语言名称分支。
- 编辑器 API 面统一发布 gate，LSP/editor 的跨域消费通过 `features/editor/api/` 公开面，避免 lsp 域深导入 editor 内部模块。
- LSP patch 只建立底层保护；composition-aware 体验调度仍由 Neeko 应用层负责。对 textDocument 请求的抑制必须尊重 LSP 对 null 响应的合法性，且不得让取消变成 unhandled rejection。
- 位置映射可继续按每个 CodeMirror 事务做必要的增量维护；昂贵的 parse/query/whole-document serialization/marker 或 widget 重建必须延至提交后。不能把“零工作”作为验收，因为 CodeMirror 自身必须处理 IME DOM 与局部事务。
- 保存、关闭与 preview 对 store 快照的既有语义必须保留；任何异步等待都要覆盖取消、视图卸载及重复保存竞态。
- 先用 profile 识别真正有显著同步成本的 decoration/gutter，再针对性优化；不做无证据的全量重写。

## 结论（2026-12-12 实机确认）

用户实机复测后确认卡顿消失。决定性热点**不是** LSP completion，而是：

1. `useEditorViewSnapshot` 的 update listener 在**每个** `docChanged`（组字时 = 每个拼音字符）
   调用 `saveEditorSnapshot()` → 读 `scrollDOM.scrollTop`，**强制同步布局**；
2. 同一 listener 写全局 `cursorPosition`（zustand 通知全部订阅者 + 状态栏重渲），
   选区变化还 `coordsAtPos`（又一次布局读取）。

这会把合成文本绘制与输入法候选窗排到主线程任务之后——正是「字还没显示完 / 候选列表不出现」。
修法：`hooks/viewStatePublisher.ts` 组字期只记 pending，settle 后一次发布；`setCursorPosition`
等值短路。LSP sync/completion 门控与快照回写延后是并行的必要保护，但不是主要体感来源。

## 相关历史

- `.trellis/tasks/archive/2026-12/12-03-editor-typing-feel/prd.md`：父任务与三阶段输入延迟治理，2026-12-04 用户手测当时已消除普通键入延迟。
- `.trellis/tasks/archive/2026-12/12-03-editor-uncontrolled-doc/implement.md`：非受控文档落地顺序及既有人工 Performance 对比要求。
- `.trellis/tasks/archive/2026-12/12-03-editor-render-isolation/prd.md`：宽 store 订阅与 memo 引用隔离。
- `.trellis/spec/frontend/editor-document-model.md`：快照写入、saved baseline、revision 和 flush 契约。
- `.trellis/spec/frontend/quality-guidelines.md` §8/§10：CodeMirror 单实例和扩展身份稳定约束。
- `.trellis/spec/frontend/hierarchy-lens.md`：层级查询 debounce、缓存、活动态与投影边界。
- `.trellis/spec/frontend/interaction-patterns.md`「WKWebView 拼音缓冲区空格剥离」：现有 compositionend 修复行为及不得自建输入法状态机的背景。
