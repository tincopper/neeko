# C2 非受控编辑器 + 脏标记基线修正

父任务：`12-03-editor-typing-feel`（R1 的 A1/A2/A5/A7/A8，R2）。复杂任务：见 `design.md` / `implement.md`。
顺序：在 C1 之后（同改 `FileEditor` 组装层）。

## Goal

CodeMirror 独占「活文档」，按键路径零整文档序列化、零 store 写入；store 中的文件内容变为**回写快照**，
在空闲 / 卸载 / 保存前同步。脏标记以已保存基线判定。

## Requirements

- R2.1 按键路径：不调用 `doc.toString()`，不写 store（唯一例外：干净→脏的首次翻转，写 `isDirty: true`，无内容）。
- R2.2 回写时机：输入空闲 300ms、EditorView 卸载（切 tab / 关 pane）、保存前、保存全部脏文件 / 运行前置保存前。
- R2.3 脏标记 = `回写内容 !== 已保存基线`；撤销回原样 → 回写后 `isDirty: false`。
- R2.4 外部写入（重新加载、外部修改刷新、LSP 写入、重开已存在 tab、保存后基线更新）必须推入已挂载视图，
  且不覆盖用户正在进行的编辑之外的语义（与现状一致：外部写入即替换）。
- R2.5 预览 / 译文 / 注释翻译入口消费回写快照：切换到预览前强制回写一次（预览内容即时）；
  编辑中预览类消费者以回写节奏（≤300ms 滞后）更新。

## Acceptance Criteria

- [x] 单测：连续输入只在停顿后回写一次；按键不写 store 内容，仅首次脏翻转（`updateTab` / `syncEditorContent` 均不逐键调用）。
- [x] 单测：输入后空闲 300ms → store 内容 = 视图内容；撤销回原样后回写 → `isDirty === false`（复现原 bug 的 Red 测试）。
- [x] 单测：卸载 EditorView → 内容回写（含兄弟 hook 先把 ref 置空的边界）；预览重建视图不丢编辑。
- [x] 单测：Ctrl+S 在防抖窗口内触发 → 先 flush，保存的是最新视图内容；写盘期间的新输入不被回退。
- [x] 单测：`saveDirtyFiles` 前所有已挂载视图被回写；关闭确认保存前同样回写。
- [x] 单测：外部写入（revision+1）→ 视图内容被替换、不触发回写回环；外部刷新干净 tab 时基线同步。
- [ ] 手测（待用户）：2000+ 行文件连续输入，观察是否仍有延迟；Performance 前后对比记入 `research/`。
- [x] `pnpm check:quick` 绿（15 护栏 + tsc + 改动文件测试；域内全量 136 文件 / 1450 用例通过）。

## Out of Scope

- 多视图同时编辑同一文件的实时同步（当前分屏同文件行为保持：各自回写，后写覆盖 —— 与现状一致，单独评估）。
- 替换 `@uiw/react-codemirror`（不需要：见 design.md）。
