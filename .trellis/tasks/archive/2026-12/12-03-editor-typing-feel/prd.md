# 编辑器编码手感优化（打字延迟 + 自动缩进）— 父任务

## Goal

用户反馈：内置编辑器写代码「不丝滑」——**打字有延迟感**，**自动缩进等编辑手感**不如 VSCode / IDEA。
目标：输入延迟降到用户无感；回车 / Tab / 退格 / 多光标 / 行操作等编辑行为对齐主流 IDE 直觉。

本任务为父任务：持有需求总集、子任务映射、跨子任务验收与最终集成评审，自身不直接实现。

## 根因证据

### A. 打字延迟：受控编辑器，每次按键走一遍 React 树

`FileEditorView.tsx:209` 以 `<CodeMirror value={currentContent} onChange>` 受控挂载，文档在 CodeMirror 与
store（`tab.content.content`）双份存在。每次按键：

| # | 环节 | 代价 | 归属 |
|---|---|---|---|
| A1 | `@uiw` onChange 内 `doc.toString()` | 整文档拼接 O(n) | C2 |
| A2 | `updateTabContent`（`useFileViewTabOps.ts:141`）→ `updateTab` → 新 `tabs` 引用 | 全部 `s.tabs` 订阅者重渲 | C2 |
| A3 | `useActiveSessionRefs.ts:30` 订阅整个 `s.tabs` | 侧边栏单元/会话列表每键重算 | C1 |
| A4 | `useEditorGroupLayout.ts:58` 订阅 `allTabs` | 分组布局 / TabBar / Pane 重渲 | C1 |
| A5 | `FileEditor` 的 `tab` prop 每键变化 | ~15 个 hook 重跑 | C2 |
| A6 | `FileEditor.tsx:250` 内联 `callbacks={{...}}` | `FileEditorView` 的 `React.memo` 失效 | C1 |
| A7 | `EditorHeader` 的 `commentTranslation` 依赖 `currentContent` | 每键重渲（有意设计） | C2（随回写节奏降频） |
| A8 | `@uiw` value 同步 effect 再比较 `value !== doc.toString()` | 第二次整文档拼接 | C2 |

已排除：补全（`serverCompletionSource` 带 `validFor`，客户端过滤复用）、LSP 同步（lsp-client 惰性合并
`unsyncedChanges`）、持久化（editorStore 无 persist）。

约束：每个 pane 只挂载激活 tab（`PaneContent.tsx` 按 `activeTab` 分发），切 tab 即销毁 EditorView ——
未保存编辑跨切换存活依赖 store 内容，非受控方案不能把内容移出 store。

### B. 脏标记基线错误（C2）

`useFileViewTabOps.ts:154` `isDirty: content !== tab.data.content.content` 比较的是**上一次按键**内容 →
改过即恒 dirty，撤销回原样仍未保存、关闭多弹确认。

### C. 编辑手感（C3）

- 无 `indentUnit` / `EditorState.tabSize` 配置 → 全语言默认 2 空格；4 空格 Java 文件回车得 2 空格。
  退格按 `indentUnit` 回退（`deleteCharBackward` 已支持）也因此错位。
- 不检测文件现有缩进（VSCode `detectIndentation` 默认开）。
- `indentWithTab` = `indentMore`（`@codemirror/commands` :1793）→ 无选区 Tab 整行右移。
- 未开 `EditorState.allowMultipleSelections`；CM 默认 macOS ⌘+点击加光标，与 ⌘+点击跳定义
  （`useCmdClickGoToDefinition.ts:103`）冲突。
- `prevTab`/`nextTab` 默认 `Alt+Left/Right` 且 `allowInEditable`（`shortcutRegistry.ts:65-81`）→ macOS
  编辑器内 Option+←/→ 按词移动被抢占。Win/Linux 按词移动是 Ctrl+←/→，不冲突。
- 行操作（Alt+↑↓ / Shift+Alt+↑↓ / Mod+Shift+K）已在 CM `defaultKeymap`，与全局注册表无冲突。
- 约 30 个语言走 `@codemirror/legacy-modes`（`shared/utils/codemirror.ts`），缩进规则弱于 Lezer —— 不在本任务。

## Requirements

- R1 输入路径不再每键整文档序列化、不再每键触发编辑器外 React 重渲。（C1 + C2）
- R2 脏标记以已保存基线判定：撤销回原样 → 不脏。（C2）
- R3 缩进单位：**检测文件现有缩进 + 语言惯例兜底**（Java/Rust/Python/Kotlin/C/C++/C# 4 空格，Go Tab，
  其余 2 空格）；回车 / 自动缩进 / 退格 / Tab 均用该单位。（C3）
- R4 Tab 无选区时光标处插入缩进；有选区整块缩进；Shift+Tab 反缩进。（C3）
- R5 多光标 / 列选择：Alt/Option+点击加光标、Alt+拖动列选择、Mod+D 选下一个相同词；⌘+点击跳定义不受影响。（C3）
- R6 行操作 Alt+↑↓ 移动、Shift+Alt+↑↓ 复制、Mod+Shift+K 删除，以护栏测试锁定。（C3）
- R7 macOS：焦点在代码编辑器内时 Option+←/→ 按词移动；编辑器外仍切换标签页；Win/Linux 不变。（C3）

## 子任务完成情况（2026-12-04）

| 子任务 | 状态 |
|---|---|
| `12-03-editor-render-isolation` | 已归档 |
| `12-03-editor-uncontrolled-doc` | 已归档 |
| `12-03-editor-editing-feel` | 已归档 |

spec 沉淀：`frontend/editor-document-model.md`（新增）、`frontend/state-management.md`「宽切片订阅的降噪」。

## 决策记录（2026-12-03，用户确认）

| 决策 | 结论 |
|---|---|
| 缩进策略 | 检测文件 + 语言兜底；不做 `.editorconfig` |
| 延迟修复深度 | 订阅收窄 + 非受控编辑器两步都做，拆子任务 |
| 手感范围 | Tab 光标处插入、多光标/列选择、行操作 |
| macOS ⌥←/→ | 编辑器内按词移动，编辑器外切 tab |

## 子任务映射与顺序

| 子任务 | 需求 | 顺序 |
|---|---|---|
| `12-03-editor-render-isolation`（C1） | R1（A3/A4/A6） | 先做：低风险、立刻见效 |
| `12-03-editor-uncontrolled-doc`（C2） | R1（A1/A2/A5/A7/A8）、R2 | C1 之后（共改 FileEditor 组装层） |
| `12-03-editor-editing-feel`（C3） | R3–R7 | 与 C1/C2 独立 |

## 跨子任务验收

- [x] 用户手测通过（2026-12-04）：打字延迟感消失；回车缩进与编辑手感符合预期。
- [x] 输入时不再**每键**重渲（C1 引用稳定性测试）；快照回写（≤300ms 一次）仍会更新 tab 对象并触发组布局重算 —— TabBar 深度优化列为 out of scope。
- [x] 保存、关闭确认、保存全部脏文件、外部修改重载、LSP 写入、预览/翻译切换均有测试覆盖（C2）。
- [x] 4 空格 Java 回车得 4 空格（端到端）；Go 得 Tab；无选区 Tab 光标处插入（C3）。
- [x] 每个子任务收尾 `pnpm check:quick` 绿（C1/C2/C3 各自通过，最终 17 护栏）。

## Out of Scope

- 替换 legacy-modes 为 Lezer 语言包（单独评估）。
- 格式化（format on save / LSP formatting）。
- `.editorconfig` 驱动缩进（用户决策）。
- 缩进单位的用户设置项（YAGNI：检测 + 兜底覆盖主场景）。
