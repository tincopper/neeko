# C2 设计：非受控编辑器

## 关键事实

- `@uiw/react-codemirror@4.25.9` `useCodeMirror.js`：
  - `onChange` 仅在传入时才 `doc.toString()`（:59-78）→ **不传 onChange** 即消除 A1。
  - value 同步 effect 依赖 `[value, view]`（:149-174）→ **value 只在外部写入时变化** 即消除 A8；
    外部值变化时它自己 dispatch 全量替换并打 `ExternalChange` 注解 —— 正好是外部写入通道。
  - 重配置 effect 依赖含 `onChange` / `onUpdate`（:148）→ 新增回调必须身份稳定。
- 每 pane 只挂激活 tab，切 tab 销毁 EditorView → store 必须保留内容快照。

## 数据契约变化（`src/shared/types/tab.ts` `FileTabData`）

| 字段 | 语义 |
|---|---|
| `content.content` | **回写快照**（不再每键最新） |
| `savedContent?: string`（新增，可选） | 已保存基线：打开 / 重载 / 保存成功时设为当时内容。缺省时「打开即基线」，唯一读取点是 `savedBaselineOf` |
| `contentRevision?: number`（新增，可选） | 外部写入计数；编辑器回写**不**递增 |

store 动作：

- 新增 `syncEditorContent(tabKey, tabId, content)`：写 `content.content`，`isDirty = content !== savedContent`，
  **不**动 `contentRevision`。这是编辑器回写的唯一入口。
- 新增 `markEditorDirty(tabKey, tabId)`：仅 `isDirty: false → true` 翻转（干净→脏即时显示圆点）。
- 现有 `updateTab` 携带 `content` 时**自动** `contentRevision + 1`（store 内统一处理，任何外部写入方都不会漏）；
  携带 `isDirty: false` 且有 `content` 的写入（打开/重载/保存）同时设 `savedContent`。
  → 保存路径（`useFileViewTabOps.saveFile`、`saveDirtyFiles.ts:84`）改为显式设 `savedContent`。

**第二个实施偏差（2026-12-03）**：保存成功不走 `updateTab`（它会递增 revision），改走
`commitSavedContent` —— 设新快照 + 新基线 + 清脏，**不**递增 revision。原因：保存是一次异步
写盘，期间用户可能继续输入；把保存内容当外部写入会让视图回退到保存那一刻的文本。
`updateTab` 的自动递增保留给真正的外部写入（打开 / 重载 / LSP）。

**实施偏差（2026-12-03）**：字段改为可选 + `savedBaselineOf` 派生兜底。理由：约 10 个
`FileTabData` 构造点、大量测试夹具都手写 data；必填字段会让「打开即基线」这个本来就正确的
默认值变成一次性迁移噪音。可选字段的共同缺省语义由 `shared/utils/fileTabBaseline.ts` 单点定义，
写路径仍只有 `updateTab` / `syncEditorContent` / `markEditorDirty` 三个。

为什么 revision 放 store 而不是由写入方自觉：外部写入方有 6 处（`useEditorSave.handleReload`、
`useFileTabRefresh`、`useLspNavigation:182`、`useFileViewTabOps:59-98/210`、`saveDirtyFiles`），
「写入方记得递增」= 迟早有人忘；store 统一递增让「编辑器回写」成为唯一的显式例外。

## 编辑器侧（新 hook `useEditorDocSync`，`src/features/editor/hooks/`）

职责单一：把 EditorView 与 store 快照对齐。

```
mount / contentRevision 变化 ──► value 快照 ref ──► <CodeMirror value>（@uiw 替换文档，ExternalChange）
按键 ──► docSyncExtension(updateListener, 稳定身份)
          ├─ 首次脏：markEditorDirty
          └─ 重置 300ms 防抖 ─► flush()
flush() = syncEditorContent(view.state.doc.toString())   // 唯一的 toString 位置
卸载 cleanup ──► flush()
```

- `ExternalChange` 注解的事务不触发防抖（避免外部写入→回写回环）。
- updateListener 通过 ref 读最新 tabKey/tabId，扩展本身模块级/useMemo([]) 稳定 —— 遵守
  `useEditorExtensions.ts` 的「配置纯净」不变量（禁止活内容进 extensions 依赖）。
- `FileEditorView` 的 `value` 改为 **首次挂载的初始文本**（`useState` 惰性），删 `onChange`；
  后续文档变化只走 EditorView dispatch（键盘 + 外部写入），不再经过受控 value。
- 删除 `onEditorChange` / `useEditorSave.handleEditorChange` / `onContentChange` /
  `useFileViewTabOps.updateTabContent`（含 :154 的错误基线）与 `FileActionsContext.onFileContentChange`
  整条链路。
- 装配收在 `useFileEditorDocument`（tab → docSync 参数），viewEpoch 变化时注册 flush。

## 全局回写（保存全部 / 运行前置 / 关闭确认）

`src/features/editor/api/editorViews.ts` 已是「identity → EditorView」注册表。扩展为同时登记 flush：

- `registerEditorFlush(identity, flush)` / `flushAllEditors()` / `flushEditor(identity)`。
- `saveDirtyFiles`、关闭确认（`closeTab.ts`）、`useEditorSave.handleSave` 读取内容前先 flush。
  Ctrl+S 直接 flush 本视图再读 store（保证防抖窗口内的保存拿到最新内容）。

## 预览 / 译文消费者

`currentContent` 仍来自 store 快照（滞后 ≤300ms）。`onTogglePreview` / `onSetViewMode` 切换前调用 flush。
`EditorHeader` 注释翻译入口随快照更新 —— A7 自然降频为回写节奏。

## 兼容与风险

- 分屏同文件（两个 pane 同一 tab id）：两个视图各自回写，store 后写覆盖；外部 revision 推入两边。
  与现状语义一致（现状同样是各自 onChange 覆盖），不扩大问题。
- `useEditorViewSnapshot` / 断点 / git 变更 / LSP 都只读 EditorView，不读 store 内容 —— 不受影响（实施时 grep 复核）。
- 回滚点：本任务所有改动在 editor feature + `tab.ts` + editorStore；回滚即恢复受控 value/onChange。
