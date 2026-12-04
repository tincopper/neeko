# C3 设计：编辑手感

## 模块落点（高内聚：每项一个文件，`useEditorExtensions` 只做装配）

| 文件（`src/features/editor/`） | 职责 |
|---|---|
| `indent/detectIndent.ts` | 纯函数 `detectIndent(text, maxLines = 1000): { kind: 'tab' } \| { kind: 'space'; width } \| null` |
| `indent/languageIndent.ts` | `fallbackIndentOf(filePath)`：扩展名 → 兜底单位（数据表，开闭：加语言 = 加一行） |
| `indent/indentExtension.ts` | `indentConfig(unit)` → `[indentUnit.of, EditorState.tabSize.of]` + `insertIndentOrIndentMore` 命令与 Tab keymap |
| `multiCursor.ts` | `multiCursorExtension()`：allowMultipleSelections、clickAddsSelectionRange(alt)、rectangularSelection、crosshairCursor |

## 缩进检测算法（VSCode `guessIndentation` 的简化版）

1. 采样前 1000 个非空行，跳过块注释续行（行首 `*`）。
2. 统计行首为 `\t` 的行数 vs 行首为空格的行数；Tab 行多 → `tab`。
3. 空格：统计**相邻行缩进差**（正差）的频次，取 2/4/8 中频次最高者；并列偏好 4 → 2 → 8。
4. 证据不足（缩进行 < 3 行）→ `null` → 走语言兜底。

## 配置不抖动（遵守 `useEditorExtensions.ts` 的「配置纯净」不变量）

缩进单位是**内容派生**的，但只在「挂载 / 外部写入」时算：

- 用独立 `Compartment` 承载 `indentConfig`，放入稳定扩展段；
- `onCreateEditor` 与外部写入（C2 后为 `contentRevision` 变化；C2 之前为 `tab.filePath` 变化）时
  `view.dispatch({ effects: indentCompartment.reconfigure(indentConfig(unit)) })` —— 局部重配，不重建扩展世界，
  不丢弃 lint 等惰性扩展。

## Tab 语义

```
insertIndentOrIndentMore(view):
  if any range non-empty → indentMore
  else for each cursor: unit=tab → '\t'; unit=space(w) → ' '.repeat(w - col % w)
```

keymap：替换 `indentWithTab` 为 `{ key: 'Tab', run: insertIndentOrIndentMore, shift: indentLess }`。
补全接受 / snippet 字段跳转在 `@codemirror/autocomplete` 内以 `Prec.highest` 注册，天然优先 —— 以测试锁定。

## 多光标与现有鼠标扩展的交互（风险点）

- `mouseClickGuard()`（`shared/utils/codemirrorMouseClickGuard.ts`）注册在 `EditorView.mouseSelectionStyle`；
  `rectangularSelection` 也注册在同一 facet，**先注册者优先**。必须让 `rectangularSelection` 排在
  `mouseClickGuard` 之前，且其 `eventFilter` 只认 `altKey`，否则普通点击会失去 guard 的滚动修复。以测试覆盖两者共存。
- `clickAddsSelectionRange` 改为 `e => e.altKey`：⌘ 不再加光标，⌘+点击留给 `useCmdClickGoToDefinition`。

## macOS ⌥←/→（R7）

`ShortcutActionDef` 新增可选字段 `yieldToCodeEditorOnMac?: boolean`，仅 `prevTab` / `nextTab` 设为 true。
`useKeyboardShortcuts.ts:119` 的 editable 判断处加：`IS_MACOS && def.yieldToCodeEditorOnMac &&
target.closest('.cm-editor')` → `continue`（不 preventDefault，CM 收到原生按键）。
数据驱动（注册表字段）而非在 handler 里硬编码 action id —— 开闭原则。xterm 不在 `.cm-editor` 内，不受影响。

## 行操作（R6）

无新代码：CM `defaultKeymap` 已包含。护栏测试断言三组键位在装配后的编辑器中执行对应命令，防止将来 keymap 调整误覆盖。
