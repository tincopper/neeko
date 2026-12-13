# 实施计划

## 任务结构与顺序

父任务负责源需求、下列子任务图、跨子任务验收、性能对照与最终集成评审。父任务不直接承载全部代码实现。

| 顺序 | 子任务 | 交付 | 依赖 |
|---|---|---|---|
| 1 | `12-12-editor-ime-local-barrier` | Editor composition gate、文档快照延后、异步 settle/flush、保存/关闭/预览路径正确 | 无 |
| 2 | `12-12-editor-ime-lsp-barrier` | LSP 补全/hover/signature 应用层门控；lsp-client patch 底层跳过 composing 文档同步；最终一次同步 | 子任务 1 的 composition gate 公共 API |
| 3 | `12-12-editor-ime-derived-work` | hierarchy/run/decoration/gutter 等重型文档派生工作在 composition 期间合并，结束后按 profile 结果只刷新必要项 | 子任务 1 的 gate；LSP 查询门控遵从子任务 2 |
| 4 | 父任务集成 | 跨域时序、保存竞态、最终输入法手测、Performance before/after、完整回归 | 子任务 1–3 |

## 阶段 0：确认基线（实现前）

1. 在 macOS Tauri dev 环境，用系统中文输入法和用户常用第三方输入法各录一份 2,000+ 行 TS/Rust 文件 profile。
2. 固定测试条件：文件、光标位置、LSP 是否 ready、诊断数、hierarchy 设置、Git/run gutter 状态、窗口尺寸、构建模式。
3. 记录长任务（>8ms）、`doc.toString()` 次数、LSP completion/didChange 数、层级查询数、输入至候选/上屏响应延迟；资料写入 `research/perf-before.md`。
4. 若暂时无法访问目标 macOS 环境，明确标记缺失证据，不以 jsdom 结论代替实机基线；继续做代码与可自动化测试，但父任务不得按实机验收完成归档。

## 阶段 1：子任务 1 — editor-local composition barrier

1. Red：基于真实 `EditorView` 构造 `compositionStarted/composing` 与 `input.type.compose` 事务用例，证明当前 300ms 快照 timer 会在组字停顿期调用全文序列化/回写。
2. 设计并实现按 view owner 归属的公开 composition gate；不得复制 composition text，不得阻断 `composition*`。
3. 改 `useEditorDocSync`：composition 中只设置 pending 和首次 dirty 标记，不 `toString()`/不写内容快照；composition settle 后合并为一个 300ms 回写。
4. 把保存/关闭/运行前置保存/preview 切换所依赖的 flush 改为 awaitable settle contract。更新所有调用点；明确取消、view destroy、重复 save 的代际语义。
5. 测试：composition 期间跨过 300ms 不 flush；end 前后事务时序；最终文本只写一次；destroy/取消；Ctrl+S、Save As、关闭确认、run preflight、预览切换在组字期等待并使用最终内容。
6. 保持 `savedContent`、`contentRevision`、`commitSavedContent` 和外部刷新行为不变；跑单个红绿测试完成反馈。

## 阶段 2：子任务 2 — LSP request/sync barrier

1. 阅读并记录 `@codemirror/lsp-client@6.2.5` 实际安装 dist 与现有 patch，确认变更只落在所需 `syncFiles`/`sync` 路径；不重写第三方包，不改所有请求的公共返回语义。
2. Red：使用真实 `LSPClient`/`EditorView` 与 stub transport 验证 composing 文档经 `sync()` 时当前实现仍产生 `didChange`；验证 completion wrapper 目前会进入标准源。
3. 编辑器补全、hover、signature help 与显式导航入口：composition active 时在 request/sync 之前门控；显式导航先 await composition settle，再从最新 selection 取坐标。
4. 最小 patch：`syncFiles()` 跳过 composition active 的 view 时不得清 `unsyncedChanges`、不得改 workspace file doc/version；`sync()` 后续在 composition 结束后能把累计最终 ChangeSet 同步一次。不要在 patch 中复制第二套 IME 状态机。
5. 明确 completion 行为：组字期间无候选 IPC；最终 CJK 提交按既有 CodeMirror trigger 规则运行，不人工强制补全。普通 ASCII completion 不变。
6. 集成现有 500ms autoSync：组成期间 timer 即使到期也不得丢累计变更；composition end 应安排且只安排一次同步，即使用户之后不再输入。
7. 测试：didChange 零发送/不丢 pending/最终单次同步；completion、hover、signature 的 composing 请求零发送；ASCII 正常路径、显式导航 settle 后使用最终坐标；transport 多文件中只跳过 composing 文件。
8. 重放 patch：应用后跑对应定向测试；清 `node_modules/.vite` 或 force optimize；确认新逻辑实际进入依赖预打包产物。记录 patch 上游版本约束。

## 阶段 3：子任务 3 — derived work 与 decoration 调度

1. 先回看 `research/perf-before.md`，按真实耗时排序；不得仅因扩展有 `docChanged` 就一律重构。
2. 把 gate 集成到公共 `debouncedRefresh`/语义 scheduler：composition 事务累积 pending，end 后只触发一轮 debounce。
3. hierarchy lens：组字期不增加 docGen 语义查询轮次，不发 documentSymbol/implementation；结束后保留已有 generation/signature/cache correctness。
4. run markers / test status / breakpoint annotation：检查当前 StateField 已使用 map 的分支；只门控仍然全量解析/枚举的部分，不延迟真实数据失效语义。
5. comment translation / LSP diagnostics / Git change / gutter marker：分别辨别轻量 RangeSet.map 与 widget/marker 重建；只合并实测重型工作，确保映射坐标、诊断新鲜度与 run 状态失效正确。
6. 测试：注释/标记保持与最终文本对齐；composition 中 scheduler request/build 计数不增加；compositionend 后最终构建至多一轮；未开启对应 feature 时仍零额外成本。

## 阶段 4：父任务集成验收

1. 组合三子任务的真实 `EditorView` 回归链：start → 多个 compose transaction → 伪时钟跨过 300/400/500ms → end/final transaction → 保存。
2. 断言三个窗口：composition 中没有全文序列化、当前文件 didChange/completion/query、重型投影重建；最终窗口只使用最终文档文本且各类 pending work 每类最多一次。
3. 检查多编辑器：一个 view composing 不得阻塞同一 workspace 其他文件、另一项目、另一 pane；hidden tabs 和 view 销毁时没有迟到 dispatch。
4. 手测 macOS Tauri：系统中文 IME + 至少一种第三方 IME，快速连续输入、长拼音停顿选词、候选取消、空格确认、Enter 确认、输入中触发保存/切预览、切 tab/关闭、LSP 正常补全与诊断。
5. 用与阶段 0 相同配置录制 `research/perf-after.md`，比较 long tasks、序列化次数、IPC/request 批次和候选响应。若输入仍冻结，回到 trace 继续定位，不以请求计数通过替代体感验收。
6. 完成 `pnpm check:quick` 一次；若改动 `patches/*.patch`，按规范清预打包缓存并验证 dev/build 产物。同步有价值的 spec 变更。

## 风险文件与回滚点

| 范围 | 风险 | 独立回滚点 |
|---|---|---|
| `useEditorDocSync.ts` / `editorFlush.ts` / save/close callers | await settle 可能与 unmount/save 并发交错 | 回退异步 flush 层，保留 gate API 与普通输入行为 |
| `patches/@codemirror__lsp-client@6.2.5.patch` | dist patch 对版本敏感，错误处理会丢 changes/version | 单独禁用 patch；应用层门控仍保留，但任务不能按完整底层保障验收 |
| `lspCompletionInfoRenderer.ts` / hover / signature / navigation | 可能压制最终合法请求或造成请求重复 | 回退各入口门控，保留 sync patch 并用定向用例定位 |
| `debouncedRefresh.ts` / hierarchy / gutter / decorations | 延迟后坐标或现有失效语义偏移 | 按消费者逐个回退，不整体重写所有扩展 |

## 计划验证命令

- Red/green：`pnpm vitest run <single targeted test file>`（一次只跑被测文件）
- 子任务/父任务收尾：`pnpm check:quick`（按仓库要求累积完后只跑一次）
- Patch 重放：`pnpm install --frozen-lockfile`（或仓库当前安装流程）+ `rm -rf node_modules/.vite` / `npx vite optimize --force`
- Vite 产物检查：搜索/确认 patched `syncFiles` gate 实际出现在已优化依赖 bundle，不能只确认 patch 文件文本。
- 实机性能：macOS Tauri dev 与 production build 的手工 profile，记录在 research 文件中。
