# 解决编辑器中文 IME 输入卡顿

## Goal

让 CodeMirror 文件编辑器在中文、日文、韩文等 IME 组字期间保持跟手。组字产生的临时文本只在对应 `EditorView` 内处理；组字期间不序列化整篇文档、不传播临时快照、不向 LSP/IPC 暴露临时文档版本，也不启动新的重型语义工作。候选提交后按最终文档状态合并恢复必要工作。

适用目标：macOS Tauri WebView 中的 2,000 行以上代码文件，LSP、诊断、层级 lens、运行标记、Git gutter 等常用编辑器能力开启。

## Background

- `12-03-editor-typing-feel` 已将编辑器改为非受控文档：实时文本属于 CodeMirror `EditorView`，`FileTabData.content` 是回写快照。普通输入不再逐键序列化和写内容 store。
- 现有 `useEditorDocSync` 在 300ms idle、卸载和显式 flush 时调用 `doc.toString()`；保存、关闭、运行和预览流程同步读取快照。
- CodeMirror composition 事务能标记为 `input.type.compose`，`EditorView` 暴露组合状态。拼音中的 ASCII 字符可满足上游 LSP completion 的普通 identifier 触发规则。
- 锁定的 `@codemirror/lsp-client@6.2.5` 在 completion 前同步文档；其诊断扩展另有 500ms `autoSync`。Neeko 已在 completion、hover、层级 lens 等路径做了包装，但不能据此推断所有同步和请求路径都被覆盖。
- 编辑器包含 LSP 诊断、hierarchy lens、run/test markers、Git change、注释翻译、统一 gutter 等多个 CodeMirror 投影；其中一部分在每个 `docChanged` 后会运行 update 或 marker 构建。
- 现有 `imeSpaceGuard` 仅修复 WKWebView abandoned-pinyin segmentation spaces；终端有独立 xterm IME 生命周期，不属于本任务。
- 上述是代码路径证据，不等于实机根因已证明。任务开工前须记录受控的 macOS Tauri profile；具体瓶颈按观测排序，不能先验地把所有成本归咎于 completion。

## Requirements

### R1. Composition 边界

建立按 `EditorView` 归属的 composition gate，使用 CodeMirror public composition 状态和 `input.type.compose` 事务语义；覆盖所有 IME，不按输入法名称、语言或拼音文本分支。不得复制组合文本、阻止/重写正常 composition 事件或建立第二份 IME 文本状态机。

### R2. 本地输入与快照

CodeMirror 在组字期间继续显示并编辑本地临时文本；Neeko 不在组字期间调用全文 `doc.toString()`、写内容快照或因临时内容触发编辑器外内容型 React 更新。首次 dirty 标记可即时更新，但不携带文本。组字结束后挂起快照工作最多回写一次，且内容必须等于最终上屏文本。

### R3. LSP 同步与请求

- 组字期间，当前 composing view 不发送 `textDocument/didChange`，其 pending changes/version 必须保留到最终文档稳定后。
- completion、hover、signature help 等由该 composing view 发起的自动请求不得因临时组字事务发送 IPC。
- 对显式导航/用户命令，若需要读取当前文档位置，则先等待 composition settle，再从最终 `EditorView` 读取位置执行。
- composition 结束时最终 `didChange` 对该文档最多发送一次。completion 只按现有触发规则运行；不得强制为所有 CJK 提交造一条补全请求。
- 一个 view composing 时，同一 LSP client 的其他文件仍可同步和请求。
- 为 `@codemirror/lsp-client@6.2.5` 增加已批准的最小 patch，给 workspace sync 建立底层保护；不粗暴拒绝所有 `client.request()`。

### R4. 语义查询与投影

组字期间不启动新的 documentSymbol/implementation 查询或全量语法解析。对 decorations/StateField 保留正确的位置映射；只有 profile 证明重型的 marker/widget/DOM 重建才延迟/合并。组合结束后每个有 pending 工作的 scheduler 最多执行一轮最终状态刷新。诊断新鲜度、hierarchy latest-wins、run marker 失效和 gutter 正确性不回退。

### R5. 保存与生命周期

Ctrl+S、Save As、关闭确认、运行前置保存、preview/translation 切换等读取快照的路径，在 composition 期间必须等待最终事务，或安全延后，不得保存/显示临时拼音。view destroy、切 tab、取消保存和并发保存不得将过期结果写回其他 tab。现有 `savedContent`、`contentRevision`、外部写入和 `commitSavedContent` 并发语义保持不变。

### R6. 兼容

普通 ASCII 补全/同步、撤销、外部刷新、LSP workspace edit、WKWebView abandoned-pinyin 空格修复继续正确；终端输入链路不变；不得让一个 file tab 的 composition 阻塞其他 file tabs。

## Task decomposition

| 子任务 | 交付 | 顺序/依赖 |
|---|---|---|
| `12-12-editor-ime-local-barrier` | 按 view 的 composition gate、快照回写延后、异步 settle/flush 与保存/关闭/预览接线 | 第一；其他两个子任务依赖其公开 API |
| `12-12-editor-ime-lsp-barrier` | 应用层 LSP 请求 gate + 6.2.5 patch 的 per-view sync 闸门与保留 pending changes | 在 local gate API 稳定后 |
| `12-12-editor-ime-derived-work` | profile 指向的语义查询/昂贵投影合并调度与正确性回归 | 在 local gate API 稳定后；LSP 查询路径遵守 LSP 子任务契约 |

父任务不直接实现上述子任务的业务代码，负责集成与最终验收。

## Implementation status（2026-12-12）

三个子任务均已在主会话实现并通过 `pnpm check:quick`（18/18 护栏）：

| 子任务 | 状态 | 说明 |
| --- | --- | --- |
| `editor-ime-local-barrier` | 实现完成 | per-view composition gate、快照回写延后、可等待 flush/save/preview |
| `editor-ime-lsp-barrier` | 实现完成 | completion/hover/signature 门控、`syncFiles` 跳过组字文件、settle 后补一次同步 |
| `editor-ime-derived-work` | 实现完成 | debouncedRefresh / hierarchy lens / test-status 组字期合并 |

**仍待人工验收**：macOS Tauri 实机 + 2,000 行文件 + 系统中文输入法与第三方输入法的
before/after Performance 对照（`research/perf-before.md` 仍是协议模板，不是测量结果）。
因此父任务不归档。

## Acceptance Criteria

- [ ] 开工前记录 `research/perf-before.md`：macOS Tauri + 2,000 行以上文件，固定输入法、文件、LSP 状态和扩展设置；保存 trace、长任务和 LSP/serialization/derived-work 计数。未取得实机环境时明确标为待人工验收，不用 jsdom 结果冒充 profile。
- [ ] 真实 `EditorView` 集成测试驱动 start、多次 `input.type.compose`、跨越 300/400/500ms debounce、end 和 final transaction：组字期间零全文序列化、零 composing 文件 `didChange`/自动 completion/语义查询，最终文本最多一个快照回写和一个 LSP sync batch。
- [ ] LSP patch 的真实依赖 transport 测试证明 composing 文件 pending changes 被保留、同 client 其他文件不被阻塞、组合结束后只同步 composing 文件的最终 ChangeSet；ASCII 正常路径通过。
- [ ] 保存/关闭/运行前置保存/preview 在 composition 期间不会读取临时文本；view destroy、重复调用与取消不会产生陈旧写入。
- [ ] profile 识别的重型 derived-work 在组字期间不重复执行，结束后只刷新最终状态；StateField 位置映射、诊断、run/test invalidation、gutter 和注释翻译视觉位置正确。
- [ ] 不 `preventDefault` 正常 IME 事件；`imeSpaceGuard` 与 terminal IME 既有用例/契约保持不变。
- [ ] 在 macOS Tauri WebView 中以系统中文输入法和至少一种第三方输入法手测：快速连续输入、停顿选词、候选取消、空格/Enter 确认、组字时保存/切换/关闭；无丢字、重复、错误落盘或可见冻结。记录相同设置的 after profile 并与 baseline 对照。
- [ ] `pnpm check:quick` 通过；vendor patch 重放后清理 Vite optimize cache，验证 dev 运行时实际加载 patched bundle；任务结束前完成 frontend spec 更新判断。

## Constraints

- 已批准 `@codemirror/lsp-client@6.2.5` 最小 patched dependency；只加 per-view composition sync 保护，不改成全 client/global 禁请求。
- 应用层仍需为当前文档的补全、悬停、签名、语义查询和显式导航提供正确 gate/settle 行为。
- CodeMirror 自身处理 DOM 与局部事务的必要工作不要求为零；“零”仅适用于 Neeko 的全文序列化、当前 composing 文档的网络同步与自动语义工作。
- 开发期 probes 必须限频、可移除或明确标为长期诊断，不得每个字符输出完整文档/载荷。

## Out of Scope

- 替换 CodeMirror / React CodeMirror。
- 重写语言服务器、语言解析器或终端输入。
- 按输入法名称、语言或拼音文本特判。
- 无 profile 证据的整体 gutter/decoration 重写、TabBar/文件树/全局 React 优化。
