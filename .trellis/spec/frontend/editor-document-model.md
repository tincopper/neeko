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

## 缩进与回车（C3 / C4）

三层判定，从上到下：

| 层 | 位置 | 作用 |
| --- | --- | --- |
| 语法缩进 | Lezer `indentNodeProp`（`getIndentation`） | Java/Go/Rust/TS/JSON/YAML/HTML/CSS 等：按语法层级计算 |
| 结构兜底 | `indent/enterIndent.ts::insertNewlineWithStructuralIndent` | 语法返回 `null` 时（legacy-modes / 无语法文件）：上一行以 `{ ( [` 结尾 → +1 单位；光标后是 `} ) ]` → 与闭合符对齐；否则保持 |
| 语言惯例兜底 | `indent/languageIndent.ts` | 检测不出文件风格时给单位：Go/Makefile → Tab；Java/Rust/Python 等 → 4；其余 2 |

**Enter 绑定必须在 `defaultKeymap` 之前注册**（同一 keymap 内先注册者优先），命令内部先问
`getIndentation`，非 null 即完全委托 `insertNewlineAndIndent`（保留括号内 `{|}` 拆行）。

**缩进单位**由 `detectIndent`（前 1000 行、跳过块注释续行、Tab/空格多数决、相邻缩进差众数归一化到
2/4/8）+ 语言兜底决定，经 `INDENT_COMPARTMENT` 生效：

- 单位只在**装配**和 `useFileEditorDocument` 的 `reconfigure` 中应用；不要把它加进
  `useEditorExtensions` 的 memo 依赖（会重建整个扩展世界、丢 lint 惰性扩展）；
- `useEditorIndent` 返回**稳定引用表**中的值（只有 4 种），回写快照变化不会触发重配。

**Tab 语义**：补全打开 → `acceptCompletion`；无选区 → 光标处补齐到下一 tab stop；有选区 → 整块缩进；
Shift+Tab → `indentLess`。

**禁止**把「复制当前行缩进」当作回车兜底 —— CM 原生如此，正是「函数体内新行与同级代码不对齐」的来源。

**测试锚点**：`indent/__tests__/{detectIndent,languageIndent,indentExtension,enterIndent,indentOnEnter.integration}.test.ts`、
`multiCursor.test.ts`、`useEditorExtensions.test.ts`（Enter/Tab 键位顺序护栏）。
