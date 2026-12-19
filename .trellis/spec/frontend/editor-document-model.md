# 编辑器文档模型（非受控 + 回写快照）

> 适用：`src/features/editor/**`、`src/shared/store/editorStore.ts` 的 file tab 内容路径。
> 背景与事故：2026-12-03 输入延迟治理（任务 `12-03-editor-typing-feel`）；此前编辑器是受控组件，
> 每次按键把整份文档 `toString()` 两次并写回 store，连带侧边栏 / 分组布局 / 头部重渲。

## Scope / Trigger

改以下任一处前必读：`<CodeMirror>` 的 `value` / `onChange`、`FileTabData.content`、
`contentRevision` / `savedContent`、`updateTab` 的 file 分支、`useEditorDocSync`、
`editorFlush`、保存 / 关闭确认 / 外部刷新链路。

## 契约

### 字段语义（`FileTabData`）

| 字段 | 语义 |
| --- | --- |
| `content.content` | **回写快照**，不是实时文本。最新文本在 EditorView（`getEditorView(identity)`） |
| `savedContent?` | 已保存基线。缺省 = 打开即基线，读取唯一入口 `savedBaselineOf(data)` |
| `contentRevision?` | 外部写入计数。编辑器回写**不**递增 |
| `isDirty` | 由 store 维护；翻转时机是「首次按键」，不是回写 |

### 写入口（禁止绕过）

```ts
// 1. 编辑器回写（唯一）—— 不递增 revision
syncEditorContent(tabKey, tabId, content)

// 2. 干净 → 脏的首次翻转（唯一）—— 不写内容，避免每键序列化
markEditorDirty(tabKey, tabId)

// 3. 保存成功的提交（唯一）—— 新快照 + 新基线 + 清脏，不递增 revision
commitSavedContent(tabKey, tabId, savedContent)

// 4. 外部写入（打开 / 重载 / 文件变更 / LSP）—— 走 updateTab，store 自动 revision+1
updateTab(tabKey, tabId, { kind: 'file', content, isDirty: false })
```

### 回写时机（`useEditorDocSync`）

| 时机 | 原因 |
| --- | --- |
| 输入空闲 300ms（`DOC_SYNC_IDLE_MS`） | 上限是「切走前可能丢的窗口」，不是性能指标 |
| EditorView 卸载 | 关 tab / 关 pane；**必须用闭包捕获的 view**，兄弟 hook 的 cleanup 会先清 `editorViewRef` |
| 保存前（`handleSave`） | 防抖窗口内的编辑不能漏存 |
| 保存全部 / 关闭确认前（`flushAllEditors()`） | 按**视图实例**登记，分屏同文件两个视图都要回写 |

### 保存期间的并发（容易写错）

写盘是异步的，期间用户可能继续输入：`commitSavedContent` 只把 `savedContent` 推进到保存内容，
**保留更新的快照**并按它重算 `isDirty`。若把保存内容当外部写入（revision+1），视图会被回退。

### 外部写入推入视图

`contentRevision` 变化 → dispatch 全量替换，打 `EXTERNAL_DOC_CHANGE` 注解；该注解的事务
**不回写、不翻脏**，否则形成「推入 → 回写 → 再推入」回环。

## 错误矩阵

| 条件 | 结果 / 处理 |
| --- | --- |
| `syncEditorContent` 内容未变 | 不产生新 store 对象（避免无意义通知） |
| 首次回写且 `savedContent` 未设 | 先把「打开即基线」落成具体值，再判脏（否则撤销回原样永远判脏） |
| `commitSavedContent` 时快照比保存内容新 | 保留快照 `isDirty = true` |
| 视图不存在时 flush | no-op（`editorViewRef.current` 与闭包 view 双保险） |
| 分屏同一文件 | 各自回写、后写覆盖；未做实时合并（out of scope） |

## 测试锚点

- `src/shared/store/__tests__/editorStore.fileSnapshot.test.ts`：三入口语义、revision、基线、保存期间并发
- `src/features/editor/hooks/__tests__/useEditorDocSync.test.ts`：防抖、卸载回写、外部写入不回环、脏闩锁复位
- `src/features/editor/__tests__/editorFlush.test.ts`：按视图实例、遍历中卸载安全
- `UseEditorSave.test.tsx` / `useFileViewTabOpsSaveTab.test.ts` / `saveDirtyFiles.test.ts`：保存前回写接线

## Wrong vs Correct

```ts
// Wrong：受控编辑器 —— 每键整文档序列化 + 写 store
<CodeMirror value={currentContent} onChange={(v) => updateTabContent(tab.id, v)} />

// Correct：非受控，value 只在首次挂载生效
<CodeMirror value={initialValue} onCreateEditor={handleCreateEditor} />

// Wrong：保存成功后走 updateTab（revision+1 → 可能回退写盘期间的输入）
updateTab(tabKey, tabId, { content: saved, isDirty: false });

// Correct
commitSavedContent(tabKey, tabId, saved);
```

**消费 `content.content` 前的自检**：这是实时文本吗？如果是，读 EditorView；如果是「允许滞后一个
防抖周期的展示 / 基线」，用快照。切换预览 / 翻译前先 `flushEditor(view)`。

## 资源身份重绑 ≠ 视图卸载（2026-12-14）

> 任务：`12-14-opened-file-rename-tab-identity`。
> 前提：file tab 的 `tab.id` 已是**稳定 opaque 实例 id**（不编码路径），文件 Rename 只改 `data.filePath`。

`useEditorViewSnapshot` 的卸载兜底曾把 `absFilePath` 放进依赖：Rename 后 cleanup 会执行
`editorViewRef.current = null` + 注销 insert port，而 `handleCreateEditor` 不会重跑（React key 未变、视图没重挂）
⇒ 编辑器引用被**永久清空**，保存 / LSP / 快照全失效。

因此必须拆成**两个生命周期**：

| 生命周期 | 依赖 | 行为 |
| --- | --- | --- |
| 资源身份重绑 | `projectId` / `absFilePath` | 同一个 view 从旧 `FileRef` identity 注销、登记到新 identity。**不**清 ref、**不**注销 insert port、**不**写快照 |
| 视图实例卸载 | `tabKey` / `tabId` | 存快照 → 按**当前**登记 identity 注销 → 注销 insert port → 清 ref → 复位闩锁 |

「当前登记 identity」只能从 ref 读（cleanup 闭包捕获旧 `absFilePath` 会注销错身份 → 新身份泄漏）。
`handleCreateEditor` 登记前若已有上一次登记，先摘掉再登记（预览切回源码时同一 hook 实例只持一份登记）。

**判据**：路径变化后 `editorViewRef.current` 仍是同一 `EditorView`；旧 identity 在 `editorViews`
注册表消失、新 identity 指向同一 view；快照槽位仍是同一 `(tabKey, tabId)`。
护栏：`hooks/__tests__/useEditorViewSnapshot.rebind.test.ts`。

其余按 path 依赖的编辑器资源（LSP / Git change / blame / hierarchy / AI action / 断点）只需
「旧身份 release + 新身份 acquire」，不碰视图生命周期 —— 逐项确认记录在该任务的 implement 回报里。

## IME 组字边界（composition / 2026-12-12）

> 任务：`12-12-editor-chinese-ime-lag/12-12-editor-ime-local-barrier`。
> 为什么需要：拼音等 IME 在组字期间会持续产生**未确认**的文档事务。此时若序列化整文档或写快照，
> store 会短暂持有「拼音中间态」，保存/关闭/预览还会把它当作用户内容。

### 事实源与 gate

- 组合状态只认 CodeMirror 公开事实：`EditorView.compositionStarted` / `composing` 与
  `input.type.compose` 事务；**禁止**复制组合文本、监听着全文档的 composition 事件、或按
  输入法/语言/拼音内容分支。
- 每个 `EditorView` 一个 gate（`features/editor/api/editorComposition.ts`）：只存
  `pendingEnd` / `tail` / 等待者 / 订阅者，不存文本。
- 事件顺序（锁定 `@codemirror/view@6.43.11`）：插件 `eventObservers` **先于**内建 composition
  observer 执行；不能在该 observer 里同步读 getter 判定完成，也不能把 compositionend 的
  第一个 microtask 当成最终 DOM 事务已应用。settle 需要跨过内建 observer 的 Promise/RAF flush，
  再复查公开状态；Android `flushSoon()` 的 RAF 路径同样覆盖。
- 必须防御**漏发 compositionend**：拿不到 end 时等待者会永久挂起（保存卡死）。gate 提供
  250ms 兜底轮询，只复查状态、不读文本。

### 快照与动作契约

| 场景 | 行为 |
| --- | --- |
| 组字中 `docChanged` | 首次脏标记可即时翻转；**不** `toString()`、**不**写 `content` 快照 |
| 组字结束（settle） | 挂起的回写合并为一次原有 300ms idle flush，内容 = 最终上屏文本 |
| 保存 / 关闭确认 / 运行前置保存 / 预览切换 | 走可等待契约（`flushEditorAsync` / `flushEditorThen` / `flushAllEditorsAsync`）；组字中挂起，settle 后再读取 |
| 组字中卸载 | 不写临时文本（显式关闭/丢弃语义）；保留内容的切换必须在动作边界 await settle，React effect cleanup 不得无界 await |
| 非组字路径 | 保持原同步语义（`flushEditor` / `flushAllEditors` 不变） |

「是否组字」只有一个判据：`editorFlush` 注册表里的 `isCompositionActive`。消费方不得再拿裸
`EditorView` 判第二次（`flushEditorThen` 就是为此存在）。

### 视图状态发布（快照 / 光标 / 选区工具栏）

`useEditorViewSnapshot` 原先在每个 `docChanged` 上读 `scrollDOM.scrollTop`（**强制同步布局**）
并写全局 `cursorPosition`（状态栏 + 全部 editorStore 订阅者）。组字时每个拼音字符都会触发，
会把合成文本绘制与输入法候选窗压到主线程任务之后（2026-12-12 实机症状：字还没显示完 /
候选列表不出现）。

现在策略独立在 `features/editor/hooks/viewStatePublisher.ts`：组字事务只记 pending，
settle 后一次性发布最终状态；非组字路径保持原语义。`setCursorPosition` 对相同
`{line, col}` 直接返回原 state（不通知订阅者）。

> 视图现场（scrollTop / selection）的**写入判据**与**恢复时机**（有布局盒才写 / 就绪屏障才恢复，
> 2026-12-15）见 `state-management.md`「编辑器视图现场跨 unmount 保真」：本节的「发布策略」只管
> **何时发布**，那节管**能不能算事实**。两者边界：组字期延后发布归本节；隐藏态不得写快照归那节。

**禁止**在 CodeMirror `updateListener` 里逐事务读取布局（`scrollTop` / `coordsAtPos` /
`getBoundingClientRect`）或写全局 store；这类工作要么等 settle，要么合并到 rAF。

### 派生工作（语义查询 / 重型投影）

组字期间**只允许**必要的位置映射；全量解析、`documentSymbol`/implementation、marker 收集与
widget/DOM 重建一律延后到 settle：

| 消费者 | 组字期行为 | settle 后 |
| --- | --- | --- |
| `utils/debouncedRefresh.ts`（run markers / 注释行） | 取消旧计时器，只记 pending | 补排一次同样的防抖 |
| `gutter/hierarchy/hierarchyLoader.ts` | docGen 仍自增（缓存正确性），不排期 | 补跑一轮（latest-wins / 签名校验不变） |
| `gutter/testStatusContribution.ts` | 不逐事务 `invalidateFile`（避免版本噪声） | 失效一次 |

**禁止**把 gate 的运行态接进 extensions 依赖（会触发 reconfigure，见 `quality-guidelines.md`
禁止模式 10）：运行期门控只能读公开状态 / 注册表，装配身份保持稳定。gutter 的
`markers(view)` 缓存化需实机 profile 证据，不作为默认改动。

### 测试锚点

- `src/features/editor/api/__tests__/editorComposition.test.ts`：settle 时序、tail 收尾事务、
  多视图隔离、销毁、漏发 end 的兜底。
- `src/features/editor/hooks/__tests__/useEditorDocSync.test.ts`：组字期间零序列化/零回写、
  结束后只写一次最终文本、保存等待 settle、组字中卸载不落临时文本。
- `src/features/editor/__tests__/editorFlush.test.ts`、`saveDirtyFiles.test.ts`、
  `useFileEditorCallbacks.test.ts`：异步 settle 契约与保存/预览接线。

## 缩进与回车（C3 / C4）

三层判定，从上到下：

| 层 | 位置 | 作用 |
| --- | --- | --- |
| 语言特例 | `indent/enterLanguageRules.ts` | 块注释 `/*` + Enter 补 `*/`、行注释续行、光标位于 `{}` 等括号对之间时拆行；注释标记来自 `language/commentTokens` 数据表（核心家族复用 `commentSyntax`） |
| 语法缩进 | Lezer `indentNodeProp`（`getIndentation`） | Java/Go/Rust/TS/JSON/YAML/HTML/CSS 等：按语法层级计算 |
| 结构兜底 | `indent/enterIndent.ts::insertNewlineWithStructuralIndent` | 语法返回 `null` 时（legacy-modes / 无语法文件）：上一行以 `{ ( [` 结尾 → +1 单位；光标后是 `} ) ]` → 与闭合符对齐；否则保持 |
| 语言惯例兜底 | `indent/languageIndent.ts` | 检测不出文件风格时给单位：Go/Makefile → Tab；Java/Rust/Python 等 → 4；其余 2 |

**Enter 绑定必须在 `defaultKeymap` 之前注册**（同一 keymap 内先注册者优先）；补全 keymap 是
`Prec.highest`（`acceptCompletion` 无弹窗时返回 false），其后首个 Enter 绑定为结构化换行。
命令先处理 `enterLanguageRules`，再问 `getIndentation`，非 null 即完全委托
`insertNewlineAndIndent`（保留括号内 `{|}` 拆行）。

**缩进单位**由 `detectIndent`（前 1000 行、跳过块注释续行、Tab/空格多数决、相邻缩进差众数归一化到
2/4/8）+ 语言兜底决定，经 `INDENT_COMPARTMENT` 生效：

- 单位只在**装配**和 `useFileEditorDocument` 的 `reconfigure` 中应用；不要把它加进
  `useEditorExtensions` 的 memo 依赖（会重建整个扩展世界、丢 lint 惰性扩展）；
- `useEditorIndent` 返回**稳定引用表**中的值（只有 4 种），回写快照变化不会触发重配。

**Tab 语义**：补全打开 → `acceptCompletion`；无选区 → 光标处补齐到下一 tab stop；有选区 → 整块缩进；
Shift+Tab → `indentLess`。

**禁止**把「复制当前行缩进」当作回车兜底 —— CM 原生如此，正是「函数体内新行与同级代码不对齐」的来源。

**测试锚点**：`indent/__tests__/{detectIndent,languageIndent,indentExtension,enterIndent,enterLanguageRules,indentOnEnter.integration}.test.ts`、
`multiCursor.test.ts`、`useEditorExtensions.test.ts`（Enter/Tab 键位顺序护栏）。

## 本地代码补全与用户代码模块

- `autocompletion` 基础扩展挂在 `useEditorExtensions`（不再挂在 LSP client），override 同时包含
  LSP source 与本地 `createLocalCompletionSource()`；无 LSP 的文件也能用自定义代码模块。
- 用户代码模块配置在 `AppConfig.codeSnippets`（按规范 languageId 过滤；空/缺省 = 全语言），
  body 支持 CM snippet `${1}` / `${1:name}` / `${}`，并兼容 `$1` / `$0`；唯一写点仍是
  `useAppConfigOwner`，经 `syncCompletionRuntimeConfig` 同步模块级缓存供 CM 回调同步读取。
- Go 测试模板由 `snippets/languages/goTestSnippets.ts` / `goTestTemplate.ts` 提供：仅在 `_test.go`
  输入 `Test*` 前缀时，Lezer AST 收集当前文件顶层可测函数（含小写函数，首字母大写生成 `TestCreate`；
  排除 `Test/Benchmark/Example/Fuzz` 与 `main`/`init`），
  生成 GoLand 风格表格驱动 `args` / `tests` / `t.Run` 模板（含 `want` / `wantErr` 断言）；
  无目标函数时退化为只有 `name` 表的通用 `TestXxx` 骨架；语言差异经 provider 注册表分派。
- LSP snippet 无占位符时走 `insertCompletionText`（光标在插入文本末尾），有占位符仍走
  `snippet()` 字段 selection；pnpm patch 保证附加/延迟 import 编辑同事务合并。

**测试锚点**：`snippets/__tests__/snippetCompletionSource.test.ts`、
`lsp/hooks/__tests__/lspCompletionApplyEdits.test.ts`、`settings/.../CodeModulesSection.test.tsx`。

## Git blame 行尾注释（只在干净基线渲染）

编辑器当前行显示 `作者 · 相对时间`，hover 给出提交摘要 / 邮箱 / 完整时间 / 短哈希
（`src/features/editor/git-blame/`）。**它只反映磁盘已提交文件**，因此门控是产品规则：

| 状态 | blame | 原因 |
| --- | --- | --- |
| 干净 + 源码视图 + 可显示 | 显示当前行 | blame 行号 = 磁盘行号 = 缓冲区行号 |
| `isDirty` | 隐藏 | 未保存编辑会让缓冲区行号与磁盘 blame 错位，贴错行比缺失更误导 |
| `externallyModified` | 隐藏 | 同上（用户尚未选择 reload / 保留编辑） |
| 预览 / 译文模式 | 不拉取 | CodeMirror 未挂载 ⇒ `editorViewRef.current === null`，effect 自然返回 |
| 二进制 / 超大 / 只读兜底 | 不装配 | 走 `FileEditorFallback`，没有编辑器视图 |

**判据唯一落点**：`hooks/useFileEditorGitBlame` 合成 `enabled`
（`canEdit && !isDirty && !externallyModified`），`useGitBlameEditor` 只执行它、不再判第二次。
改判据只改这一处；`__tests__/useFileEditorGitBlame.test.ts` 逐条钉住三个 false 条件
（去掉 `!isDirty` 必红）。

**禁止用 `previewMode === 'source'` 当判据**（2026-12-13 实测踩中）：`useFileEditorState` 的
`previewMode` 是「记住的偏好」，默认 `'preview'`（只有 JSON 默认 `'source'`）；代码文件是否真的
渲染预览由 `isMd/isHtml/isSvg/isJson` 再判一次。用偏好当「当前是不是源码视图」会让**所有普通代码
文件的 blame 永远不启用**（症状：编辑器里完全看不到作者信息，且无任何报错）。回归用例：
`FileEditor.compose.test.tsx` 的「代码文件即使记住的预览偏好是 preview，也照常显示 blame」。

**装配纪律**：
- 数据经 `setGitBlameEffect` 写入 `gitBlameField`，**禁止**把 `GitBlameLine[]` 接进
  `useEditorExtensions` 依赖（reconfigure 会丢惰性扩展）。
- 当前行投影用 `EditorView.decorations.compute([gitBlameField, 'selection', 'doc'])`，**不是**
  StateField：`compute` 让 CM 自己保证依赖字段的初始化顺序。StateField 读同批字段会在
  `create` / `reconfigure` 时读到 `undefined`（实测崩溃：`Cannot read properties of undefined
  (reading 'length')`），构建 `buildBlameDecoration` 里仍保留 `?? []` 兜底。
- 陈旧响应只有**一个**屏障：派发前读世代令牌（`loadBlame` 不判陈旧）。两处都判会让「判据被删」
  测不出来（两处互为依据 = 假绿）。
- 刷新只订阅既有 `GIT_CHANGED_EVENT`（不新增事件名，红线 5）：保存 → `isDirty` 翻转 → 重新装配；
  commit / checkout / stash → 事件后重拉。

**测试锚点**：`git-blame/__tests__/gitBlame.test.ts`（只有当前行 / 选择迁移 / 空数据清除 /
reconfigure 不崩）、`hooks/__tests__/useGitBlameEditor.test.ts`（路径剥根 / 视图未挂载不拉 /
门控关闭 / 陈旧响应丢弃 / 失败清空 / 同单元事件才重拉 / 卸载解绑）、
`styles/__tests__/gitBlameWidget.test.ts`（单行省略 + token 着色 + 行高不变）。
