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

## Implementation status（2026-12-12，完成）

三个子任务均实现并归档。实机复测确认卡顿消失。

| 子任务 | 交付 |
| --- | --- |
| `editor-ime-local-barrier` | per-view composition gate、快照回写延后、可等待 flush/save/preview；视图状态发布（scrollTop 快照 / 全局光标 / 选区工具栏）settle 后一次发布 |
| `editor-ime-lsp-barrier` | completion/hover/signature 门控、`syncFiles` 跳过组字文件并保留 pending、settle 后补一次同步 |
| `editor-ime-derived-work` | debouncedRefresh / hierarchy lens / test-status 组字期合并 |

**最终根因（实机确认）**：LSP 请求与快照回写只是其中一部分；决定性热点是
`useEditorViewSnapshot` 在**每个组字事务**里读 `scrollDOM.scrollTop`（强制同步布局）并写全局
`cursorPosition`（状态栏 + 全部 editorStore 订阅者），把合成文本绘制与输入法候选窗压到主线程任务之后。
详见 `research/code-path-evidence.md` 的「结论」。

