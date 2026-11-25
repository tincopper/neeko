# Debug 工具栏快捷键 · 实施计划

> 先补测试（Red）再实现（Green）。每条关键断言都要先验证「撤销修复即红」。

## 1. 注册表：新增 debug category 与 7 条动作

- [x] `shortcutRegistry.ts`：`ShortcutCategory` 加 `'debug'`；`SHORTCUT_CATEGORIES` 加 `{ id: 'debug', label: 'Debug' }`。
- [x] 追加 7 条 `SHORTCUT_ACTIONS`（**IDEA 键位**，初版误用 VS Code 键位已修正）：
      `debugContinue: F9`、`debugPause: F6`、`debugStop: Ctrl+F2`、`debugStepOver: F8`、
      `debugStepInto: F7`、`debugStepOut: Shift+F8`、`debugRerun: Ctrl+F5`。
- [x] 先写测试：注册表含这 7 条且 `category === 'debug'`；`findConflicts` 对默认值零冲突。

## 2. 平台化显示函数

- [x] 新增 `formatBindingForDisplay(binding: string): string`（`parseBinding` → 平台化拼装）。
- [x] 先写测试：design.md §4 的 8 行矩阵，`IS_MACOS` 两种取值各跑一遍（用 `vi.mock` 或参数注入）。
- [x] 断言 `formatBinding` 输出**未变**（冻结契约），与显示函数并存。

## 3. 面板级快捷键 hook

- [x] 新增 `src/features/runner/hooks/useDebugShortcuts.ts`：
      `{ enabled, canRun, handlers }` → 注册 `window` keydown（capture）。
- [x] 门控：`enabled` 为 false 不注册；输入控件 / `[data-modal]` / `[data-settings-view]` /
      `[data-quick-open]` 跳过；`canRun(action)` false 时不 `preventDefault`、不调 handler。
- [x] 新增 `useDebugShortcutHints()`（同文件或兄弟文件）：动作 → 平台化文本或 null。
- [x] 先写测试：`useDebugShortcuts.test.ts` 覆盖门控四分支 + 改绑后触发新绑定。

## 4. 接线 DebugPanel / DebugToolbar

- [x] `DebugPanel`：调 `useDebugShortcuts`，`enabled = panelOpen && !!session`；
      `canRun` 复用现有 `isStopped` / `isRunning` / `canRerun` 判定（与按钮 disabled 同源）。
- [x] `DebugToolbar`：`title` 由新 prop（如 `shortcutHints`）注入，删掉硬编码 `(F9)`；
      无提示的动作（Mute）保持纯文本 title。
- [x] 先写测试：`DebugToolbar.test.tsx` 扩「每个按钮 title 含平台化提示、Mute 不含」。

## 5. 防双触发

- [x] `useKeyboardShortcuts.ts`：在 `GLOBAL_ACTION_IDS` 定义处加注释说明 debug 动作
      **刻意不在此集合**（面板级门控）。
- [x] 加一条断言：`SHORTCUT_ACTIONS` 里 `category === 'debug'` 的 id 不得出现在
      `GLOBAL_ACTION_IDS`。

## 6. 文档与收尾

- [x] `docs/keyboard-shortcuts.md` 补一节：debug 快捷键的作用域（面板可见 + 有 session）
      与「不进全局白名单」的理由。
- [x] `pnpm check:quick`；定点 `vitest` 跑 runner + shared。
- [x] 更新 spec（若产生可复用判据：面板级快捷键 vs 全局快捷键的取舍）。

## 7. 实现期修正

- [x] **键位来源纠错**：初版按 VS Code（F5/F10/F11/Shift+F11/Shift+F5/Ctrl+Shift+F5）实现，
      用户指出 IDEA 是另一套后改为 IDEA（F9/F8/F7/Shift+F8/Ctrl+F2/Ctrl+F5）。理由与两套
      对照表见 `design.md` §8。
- [x] **规模红线**：接线一度让 `DebugPanel.tsx` 到 321 行、`useKeyboardShortcuts.ts` 到 355 行
      （基线 348）。分别抽出 `useDebugPanelShortcuts.ts` 与把注释移进护栏测试，两处回到红线内。
      未新增 ratchet 基线。
- [x] **判据落点**：`GLOBAL_ACTION_IDS` 的排除理由写进 `shortcutGlobalScope.test.ts`
      （按 `category` 判定）而非实现文件 —— 实现文件有 348 行基线，注释也要付代价。

## 回滚点

- 摘掉 `useDebugShortcuts` 调用即可停用触发；注册表条目与 title 提示可保留。
- 不得为让快捷键生效而把 debug id 加进 `GLOBAL_ACTION_IDS`。
