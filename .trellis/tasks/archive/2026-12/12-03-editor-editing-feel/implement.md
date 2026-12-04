# C3 实施计划

前置：改前 Read `src/AGENTS.md`；`trellis-before-dev` 载入 frontend spec。

## 有序清单（每步 TDD）

1. `indent/detectIndent.ts`：先写表驱动测试（PRD AC 列出的 7 类）→ 实现 → 重构。
2. `indent/languageIndent.ts`：兜底表测试（Java/Go/Python/TS/Makefile/未知扩展名）→ 实现。
   扩展名解析复用 `shared/utils/languageRegistry.ts`，不另造映射。
3. `indent/indentExtension.ts`：
   - `insertIndentOrIndentMore` 测试：空选区补齐 tab stop、Tab 单位、多光标、多行选区、Shift+Tab。
   - Compartment 重配测试：dispatch 后 `getIndentUnit(state)` 变化，且 `lspDiagnosticsProjection` 等扩展仍在。
4. `multiCursor.ts`：Alt+点击加光标、⌘+点击不加光标、与 `mouseClickGuard` 共存（普通点击仍走 guard）。
5. 装配：`useEditorExtensions.ts` 接入 compartment、新 Tab keymap（替换 `indentWithTab`）、`multiCursorExtension`
   （位置在 `mouseClickGuard()` 之前）；`FileEditor` 在 `onCreateEditor` / 外部写入时计算并 reconfigure。
6. 行操作护栏测试。
7. R7：`shortcutRegistry.ts` 字段 + `useKeyboardShortcuts.ts` 判断；测试用 `IS_MACOS` mock 覆盖三种情形。
8. 文档：`docs/keyboard-shortcuts.md` 补 Alt+点击 / 列选择 / Mod+D / 行操作 / macOS ⌥←→ 例外。

## 验证命令

- 红绿观察：`pnpm vitest related <file>`。
- 收尾一次：`pnpm check:quick`。
- 手测：Java 4 空格文件、Go 文件、新建 .py/.ts；Tab / Shift+Tab；Option+点击；⌘+点击跳定义；Option+←→。

## 风险 / 回滚点

- 第 4–5 步（鼠标 facet 顺序）风险最高，可独立回滚 `multiCursor.ts` 接入而保留缩进改动。
- 第 7 步改全局快捷键 handler，独立可回滚。
