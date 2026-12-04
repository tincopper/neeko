# 回车缩进：语法优先 + 结构兜底

父任务：`12-03-editor-typing-feel`。轻量任务，PRD-only。

## Goal

回车后的新行缩进按**代码结构**计算（与同层级相邻语句对齐），对齐 VSCode `indentationRules` /
IDEA 格式化模型；语法包没有缩进规则时也要有合理结果，而不是只复制上一行。

## 已确认事实

- CodeMirror `insertNewlineAndIndent`（defaultKeymap 的 Enter）先调 `getIndentation`（Lezer
  `indentNodeProp`）；返回 `null` 时**回落为当前行缩进**（`@codemirror/commands` :1516-1519）。
- 实测（2026-12-04）：Java / Go / Rust / Python / TS / TSX / JSON / YAML / HTML / CSS 的语法
  缩进均正确（`{` 后 +1 级、`}` 开头回退、同级对齐）。
- 缺口在**无语法规则**的路径：legacy-modes 语言（proto / dockerfile / nginx / sql / lua 等）与
  无语法文件（.env / .conf / 纯文本）。这些文件里回车只沿用上一行缩进 → 函数体内新建行与
  同级代码不对齐。

## Requirements

- R1 Enter 走统一入口：先判语法缩进（`getIndentation` 非 null）→ 完全委托
  `insertNewlineAndIndent`（行为与现状一致，含括号 explode）。
- R2 语法缩进为 null 时使用结构规则（VSCode `increaseIndentPattern` 等价）：
  - 光标前文本（忽略行尾空白）以 `{` `(` `[` 结尾 → 新行 = 当前行缩进 + 1 个缩进单位；
  - 光标后文本以 `}` `)` `]` 开头 → 新行 = 当前行缩进（与闭合符对齐）；
  - 其余 → 新行 = 当前行缩进。
- R3 缩进单位取 `INDENT_COMPARTMENT` 的 `indentUnit` facet（Tab 单位加 Tab，空格单位按检测宽度）。
- R4 多光标各自计算；有选区时回车替换选区。
- R5 现有行操作 / Tab / 补全键位不受影响。

## Acceptance Criteria

- [x] 无语法文件 `foo() {` 后回车 → 新行缩进 +1 单位（2/4 空格、Tab 均测）。
- [x] 无语法文件 `    bar();` 后回车 → 新行保持 4 空格。
- [x] 无语法文件光标在 `    }` 的 `}` 前回车 → 新行与闭合符对齐。
- [x] Tab 单位文件 `{` 后回车 → 新行 +1 Tab。
- [x] 有语法语言（Java 4 空格 / Go Tab）回车结果与改造前一致（委托原生，回归测试）。
- [x] 多光标各自缩进；选区被替换；可单步撤销。
- [x] `pnpm check:quick` 绿（17 护栏）。
