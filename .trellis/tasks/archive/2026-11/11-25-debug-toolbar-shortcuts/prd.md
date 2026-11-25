# Debug 工具栏快捷键

## Goal

Debug 面板的调试按钮支持键盘快捷键，且按钮提示按当前平台显示对应修饰键形态
（macOS `⌘`/`⌥`/`⇧`，Windows/Linux `Ctrl`/`Alt`/`Shift`）。

## Background

- `DebugToolbar`（`src/features/runner/components/DebugToolbar.tsx`）是纯展示组件，8 个动作
  只有 Continue 的 title 里硬编码了 `(F5)`，其余按钮无快捷键提示，且该字符串不区分平台。
- 已有快捷键基础设施（唯一事实源）：`src/shared/utils/shortcutRegistry.ts`
  （`SHORTCUT_ACTIONS` + `defaultBinding` + `category`）、`useKeyboardShortcuts.ts`
  （`GLOBAL_ACTION_IDS` 白名单分派）、`useResolvedBinding(actionId)`（读用户覆盖）、
  `matchesBinding` / `modifiersMatch`（macOS 把 chord 里的 `Ctrl` 同时匹配 `⌘` 与物理 Control）。
- `formatBinding()` 输出内部 chord 语言（`Ctrl+Alt+Left`），供设置面板录制器使用；
  **没有**平台化显示形态（无 `⌘`/`⌥`/`⇧`）。
- 现状核对：F6 / F7 / F8 / F9 与 `Ctrl+F2` / `Ctrl+F5` 全仓未被占用（现有 F 键只有
  `F12`、`Shift+F12`、`Alt+F7`、`Ctrl+F12`），无冲突（`findConflicts` 已断言）。

## Requirements

### 键位（**IntelliJ IDEA**，已确认无冲突）

> **修正记录**：初版 PRD 把下表写成「VS Code / IDEA 惯例」并采用 VS Code 的
> F5/F10/F11/Shift+F11/Shift+F5/Ctrl+Shift+F5 —— 这是**事实错误**：那六个键**只是 VS Code**
> 的默认值，IDEA 完全不同。用户指出后改为 IDEA 键位，理由见下。

默认值取 **IDEA**，与仓库其它默认值同源（`F12` 跳定义、`Alt+Left` 切 tab、
`Ctrl+Alt+Left` 后退），且仓库已有 `IDEA_SHORTCUT_PRESET` 机制。

| 动作 | `DebugToolbarAction` | IDEA（**默认**） | VS Code（对照） |
| --- | --- | --- | --- |
| Resume / Continue | `continue` | `F9` | `F5` |
| Pause | `pause` | `F6`（IDEA 无默认，借 VS Code） | `F6` |
| Stop | `stop` | `Ctrl+F2` | `Shift+F5` |
| Step Over | `next` | `F8` | `F10` |
| Step Into | `stepIn` | `F7` | `F11` |
| Step Out | `stepOut` | `Shift+F8` | `Shift+F11` |
| Rerun | `rerun` | `Ctrl+F5` | `Ctrl+Shift+F5` |
| Mute 断点 | `onToggleMute` | **不绑**（非高频；`F9` 在 IDEA 已是 Resume，语义冲突） | — |

### 作用域（已确认选 A：面板级，非全局）

- 仅在 **Debug 面板可见 + 当前项目有选中 session** 时注册监听。
- 焦点在 `INPUT` / `TEXTAREA` / `SELECT` / `contentEditable` 时跳过（复用
  `useGitLogKeyboardNav` 的既有形态）。
- 不加入 `useKeyboardShortcuts` 的 `GLOBAL_ACTION_IDS` —— 避免与浏览器/webview 默认行为
  冲突，也避免面板不可见时动作仍然触发。
- 有 modal / settings 视图 / quick-open 打开时不响应。

### 平台提示

- 新增 `formatBindingForDisplay(binding)`：把 chord 转成**平台化显示形态**。
  - macOS：`⌘` / `⌥` / `⇧` / `⌃`，无分隔符（`⇧F8`、`⌘F5`）。
  - Windows/Linux：`Ctrl` / `Alt` / `Shift`，`+` 连接（`Shift+F8`、`Ctrl+F5`）。
  - 键名走既有 `codeToLabel`（`F9` / `Left` / `A`…），不新造映射。
- `formatBinding()` **保持不动**（设置面板录制器依赖其 chord 语言输出）。
- `DebugToolbar` 的 `title` 由调用方（或内部 hook）用 `formatBindingForDisplay` 组装，
  **不再硬编码** `(F9)` 这类字符串。

### 注册表

- 7 个动作注册进 `SHORTCUT_ACTIONS`，`category: 'debug'`（新增 category），
  使其可在设置面板改绑定并纳入 `findConflicts` 冲突检测。
- 但这些 id **不得**进入 `GLOBAL_ACTION_IDS`。

## Acceptance Criteria

- [x] `SHORTCUT_ACTIONS` 含 7 条 debug 动作，`category: 'debug'`；`SHORTCUT_CATEGORIES` 含对应项。
- [x] `formatBindingForDisplay` 在 macOS / Windows 两种 `IS_MACOS` 下输出符合上表形态，
      并有直测（含 `F9`、`Shift+F8`、`Ctrl+F5`、`Alt+Left`）。
- [x] `DebugToolbar` 每个按钮的 `title` 含平台化快捷键提示；无绑定的 Mute 不含。
- [x] Debug 面板可见 + 有选中 session 时，按键触发对应动作；不可见 / 无 session /
      焦点在输入框 / 有 modal 时不触发。
- [x] 用户改绑后（`config.shortcuts`）触发新绑定，提示同步更新。
- [x] 不进入 `GLOBAL_ACTION_IDS`：面板不可见时按 F9 不触发任何 Debug 动作。
- [x] `pnpm check:quick` 通过。

## 非目标

- 不新增快捷键提示 UI 组件（沿用原生 `title`）。
- 不改 `formatBinding` 的现有输出（设置面板录制器契约不变）。
- 不做键位自定义的预设切换（IDEA/VS Code 预设）—— 只加默认值。
