# C3 编辑手感对齐 VSCode / IDEA

父任务：`12-03-editor-typing-feel`（R3–R7）。与 C1/C2 独立。复杂度中等：见 `design.md` / `implement.md`。

## Goal

回车、Tab、退格、多光标、行操作、按词移动的行为符合 VSCode / IDEA 用户的肌肉记忆。

## Requirements

- **R3 缩进单位**：打开文件时检测现有缩进（Tab vs 空格、空格宽度）；检测不出（新文件 / 无缩进行 / 证据不足）
  时按语言兜底：Java/Rust/Python/Kotlin/C/C++/C#/Swift/PHP 4 空格，Go Tab，Makefile Tab，其余 2 空格。
  `indentUnit` 与 `EditorState.tabSize` 同步设置；回车、`indentOnInput`、退格回退缩进都用它。
- **R4 Tab**：所有选区为空 → 光标处插入到下一个 tab stop（空格单位：补齐到 `tabSize` 的倍数；Tab 单位：插 `\t`）；
  任一选区非空且跨行或整行 → `indentMore`；Shift+Tab → `indentLess`。补全 / snippet 字段跳转优先级不受影响。
- **R5 多光标 / 列选择**：`allowMultipleSelections` 开启；Alt/Option+点击加光标；Alt+拖动列选择（含十字光标）；
  Mod+D 选中下一个相同词；Esc 回到单光标。⌘/Ctrl+点击跳定义保持不变。
- **R6 行操作**：Alt+↑↓ 移动行、Shift+Alt+↑↓ 复制行、Mod+Shift+K 删除行 —— 护栏测试锁定其在编辑器 keymap 中生效。
- **R7 macOS ⌥←/→**：焦点在代码编辑器（`.cm-editor`）内时，`prevTab`/`nextTab` 不拦截，交给 CM 按词移动；
  编辑器外（终端、输入框、无焦点）保持切 tab；Win/Linux 行为不变。

## Acceptance Criteria

- [x] `detectIndent` 纯函数覆盖：4/2/8 空格、Tab、混合多数决、空文件、块注释续行、采样上限、CRLF、非标准缩进差归一化。
- [x] 4 空格 Java 回车 → 8 空格（两层，端到端 `insertNewlineAndIndent`）；2 空格 TS 回车 → 4；Go/空 `.py`/空 `.ts` 单位正确。
- [x] 无选区 Tab：`ab|c` → `ab  c`（2 空格单位、列 2 → 补到 4）；多光标各自补齐；多行选区整块缩进；Shift+Tab 反缩进。
- [x] 补全弹窗打开时 Tab 接受补全（对齐 VSCode 默认）；无补全时插入缩进 —— keymap 顺序有护栏测试。
- [x] Alt+点击加光标（facet 只认 alt）；⌘+点击不加光标（留给 `useCmdClickGoToDefinition`，其测试保持绿）；与 `mouseClickGuard` 的 facet 顺序有测试。
- [x] Mod+D 由 `searchKeymap` 提供；行操作三组键位护栏测试通过。
- [x] macOS 模拟：`.cm-editor` 内 Alt+Left 不切 tab（纯函数 + `useKeyboardShortcuts` 真实接线测试）；终端内仍切；非 macOS 不变。
- [x] 缩进结果按 key 返回稳定引用：回写快照变化不触发 extensions 重建；仅缩进风格真正变化时 compartment 重配。
- [x] `pnpm check:quick` 绿（17 护栏）；`docs/keyboard-shortcuts.md` 已同步 R4–R7。

## Out of Scope

- `.editorconfig`、缩进用户设置项、格式化、legacy-modes 替换（父任务决策）。
- 状态栏显示 / 切换缩进（可作为后续）。
