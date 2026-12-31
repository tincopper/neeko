/**
 * 快捷键**动作目录** —— 纯数据：动作 id / 显示名 / 默认键位 / 分类。
 *
 * 与 `shortcutRegistry.ts`（按键字符串编解码、事件匹配、冲突检测）分开，因为两者的**改变理由**
 * 不同：本文件只因「新增 / 改名一个动作」而变，那边只因「按键解析与匹配规则」而变。
 * 数据表与匹配算法同处一个文件时，加一条动作就得通读整套按键解析。
 *
 * 消费者经 `@/shared/utils/shortcutRegistry` 导入（re-export 统一公开面）。
 */

/** Settings UI + routing domain. */
export type ShortcutCategory = 'tabs' | 'editor' | 'workspace' | 'terminal' | 'dock' | 'debug';

export interface ShortcutAction {
  id: string;
  label: string;
  /** Default chord (Win/Linux). On macOS, "Ctrl" in bindings matches ⌘ via matchesBinding. */
  defaultBinding: string;
  category: ShortcutCategory;
  /**
   * When false, settings UI only shows the binding (e.g. digit-range patterns).
   * Default true.
   */
  recordable?: boolean;
  /**
   * When true, fires even if focus is in input/textarea (rare).
   * Default false — most shortcuts are blocked while typing.
   */
  allowInEditable?: boolean;
  /**
   * macOS only（C3）：焦点在代码编辑器（`.cm-editor`）内时让位给 CodeMirror。
   *
   * 用途：`Alt+Left/Right` 在 macOS 是原生「按词移动」，但在 Win/Linux 上 IDEA 风格是
   * 切标签页。数据驱动（字段）而非在 handler 里按 action id 分支 —— 新增此类键位只需加字段。
   */
  yieldToCodeEditorOnMac?: boolean;
}

export const SHORTCUT_CATEGORIES: { id: ShortcutCategory; label: string }[] = [
  { id: 'tabs', label: 'Tabs & Navigation' },
  { id: 'editor', label: 'Editor' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'dock', label: 'Panels' },
  { id: 'debug', label: 'Debug' },
];

/**
 * Single source of truth for app shortcuts.
 * User overrides live in `AppConfig.shortcuts[actionId]`.
 * Never hardcode the same chord outside this registry + resolveBindings().
 */
export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  // ── Tabs ──────────────────────────────────────────────────────────────
  {
    id: 'closeTab',
    label: 'Close Tab',
    defaultBinding: 'Ctrl+W',
    category: 'tabs',
  },
  {
    id: 'prevTab',
    label: 'Previous Tab',
    // 默认与 IDEA 对齐：Alt+Left。allowInEditable 使其在终端/输入框聚焦时也生效
    // （capture 阶段 stopPropagation，避免 xterm 同时收到按词移动序列）。
    // macOS 代价：Option+← 原生按词移动在应用内被抢占；不需要时可在设置改为 Unbound。
    defaultBinding: 'Alt+Left',
    category: 'tabs',
    allowInEditable: true,
    // macOS：编辑器内 Option+← 是原生按词移动，让给 CodeMirror（C3）。
    yieldToCodeEditorOnMac: true,
  },
  {
    id: 'nextTab',
    label: 'Next Tab',
    // 同上：默认 Alt+Right（IDEA）。
    defaultBinding: 'Alt+Right',
    category: 'tabs',
    allowInEditable: true,
    yieldToCodeEditorOnMac: true,
  },
  {
    id: 'switchTabNext',
    // 按下即切换到 MRU 上一个 tab；连按继续按 MRU 轮转。不再弹切换面板。
    label: 'Next Tab (MRU)',
    defaultBinding: 'Ctrl+Tab',
    category: 'tabs',
    allowInEditable: true,
  },
  {
    id: 'switchTabPrev',
    label: 'Previous Tab (MRU)',
    defaultBinding: 'Ctrl+Shift+Tab',
    category: 'tabs',
    allowInEditable: true,
  },

  // ── Editor ────────────────────────────────────────────────────────────
  {
    id: 'saveFile',
    label: 'Save File',
    defaultBinding: 'Ctrl+S',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'gotoDefinition',
    label: 'Go to Definition',
    defaultBinding: 'F12',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'gotoDefinitionAlt',
    label: 'Go to Definition (IDEA)',
    defaultBinding: 'Ctrl+B',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'findReferences',
    label: 'Find References',
    defaultBinding: 'Shift+F12',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'findReferencesAlt',
    label: 'Find Usages (IDEA)',
    defaultBinding: 'Alt+F7',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'navigateBack',
    label: 'Navigate Back',
    // IDEA: Ctrl+Alt+Left → Cmd+Option+Left on macOS (see matchesBinding)
    defaultBinding: 'Ctrl+Alt+Left',
    category: 'editor',
  },
  {
    id: 'navigateForward',
    label: 'Navigate Forward',
    // IDEA: Ctrl+Alt+Right → Cmd+Option+Right on macOS
    defaultBinding: 'Ctrl+Alt+Right',
    category: 'editor',
  },
  {
    id: 'gotoFile',
    label: 'Go to File',
    defaultBinding: 'Ctrl+Shift+N',
    category: 'editor',
  },
  {
    id: 'recentFiles',
    label: 'Recent Files',
    defaultBinding: 'Ctrl+E',
    category: 'editor',
  },
  {
    id: 'fileStructure',
    label: 'File Structure',
    defaultBinding: 'Ctrl+F12',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'gotoSymbol',
    label: 'Go to Symbol',
    defaultBinding: 'Ctrl+T',
    category: 'editor',
    allowInEditable: true,
  },
  // 接口 ↔ 实现互跳（IDEA 同键）：默认键位与 IDEA 一致，仅编辑器内生效
  // （由 CodeMirror keymap 承担，不进 GLOBAL_ACTION_IDS）。
  // 反向策略是插件数据（Go: 反向 implementation；Rust: impl 头 trait 名 + definition）。
  {
    id: 'gotoImplementation',
    label: 'Go to Implementation',
    defaultBinding: 'Ctrl+Alt+B',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'gotoSuperMethod',
    label: 'Go to Super Method',
    defaultBinding: 'Ctrl+U',
    category: 'editor',
    allowInEditable: true,
  },
  {
    id: 'splitRight',
    label: 'Split Right',
    defaultBinding: 'Ctrl+\\',
    category: 'editor',
  },
  {
    id: 'unsplitEditor',
    label: 'Unsplit Editor',
    defaultBinding: 'Ctrl+Shift+\\',
    category: 'editor',
  },

  {
    id: 'commandPalette',
    label: 'Command Palette',
    defaultBinding: 'Ctrl+Shift+P',
    category: 'workspace',
  },

  // ── Workspace ─────────────────────────────────────────────────────────
  {
    id: 'cycleWorktree',
    label: 'Cycle Worktree',
    defaultBinding: 'Ctrl+N',
    category: 'workspace',
  },
  {
    id: 'openIde',
    label: 'Open in IDE',
    defaultBinding: 'Ctrl+O',
    category: 'workspace',
  },
  {
    id: 'cycleProject',
    label: 'Next Project',
    defaultBinding: 'Ctrl+Q',
    category: 'workspace',
  },
  {
    id: 'switchProject',
    label: 'Jump to Project 1–9',
    defaultBinding: 'Ctrl+[1-9]',
    category: 'workspace',
    recordable: false,
  },

  // ── Terminal ──────────────────────────────────────────────────────────
  {
    id: 'refreshTerminal',
    label: 'Refresh Terminal',
    defaultBinding: 'Ctrl+Alt+R',
    category: 'terminal',
  },

  // ── Dock (defaults avoid Ctrl+1..9 project jump) ──────────────────────
  {
    id: 'toggleDockProjects',
    label: 'Toggle Projects Panel',
    defaultBinding: 'Ctrl+Shift+1',
    category: 'dock',
  },
  {
    id: 'toggleDockSkills',
    label: 'Toggle Skills Panel',
    defaultBinding: 'Ctrl+Shift+2',
    category: 'dock',
  },
  {
    id: 'toggleDockLibrary',
    label: 'Toggle Resource Library',
    defaultBinding: 'Ctrl+Shift+L',
    category: 'dock',
  },
  {
    id: 'toggleDockSearch',
    label: 'Toggle Search Panel',
    defaultBinding: 'Ctrl+Shift+F',
    category: 'dock',
  },
  // ── Debug ─────────────────────────────────────────────────────────────
  // 面板级快捷键：只在 Debug 面板可见 + 有选中 session 时响应（`useDebugShortcuts`）。
  // **刻意不进 `useKeyboardShortcuts` 的 `GLOBAL_ACTION_IDS`** —— F7-F9 在部分平台/浏览器有
  // 默认行为，全局注册会在用户浏览文件时也吃掉它们。
  //
  // 默认值取 **IntelliJ IDEA** 的调试键位，与仓库其它默认值同源（F12 跳定义、
  // Alt+Left 切 tab、Ctrl+Alt+Left 后退）。VS Code 的键位是另一套（F5/F10/F11/
  // Shift+F11/Shift+F5/Ctrl+Shift+F5）。
  {
    id: 'debugContinue',
    label: 'Debug: Resume Program',
    // IDEA: F9（VS Code 为 F5）
    defaultBinding: 'F9',
    category: 'debug',
  },
  {
    id: 'debugPause',
    label: 'Debug: Pause',
    // IDEA 的 Pause Program 无默认键位；沿用 VS Code 的 F6（两套键位里唯一空闲的）。
    defaultBinding: 'F6',
    category: 'debug',
  },
  {
    id: 'debugStop',
    label: 'Debug: Stop',
    // IDEA: Ctrl+F2（VS Code 为 Shift+F5）
    defaultBinding: 'Ctrl+F2',
    category: 'debug',
  },
  {
    id: 'debugStepOver',
    label: 'Debug: Step Over',
    // IDEA: F8（VS Code 为 F10）
    defaultBinding: 'F8',
    category: 'debug',
  },
  {
    id: 'debugStepInto',
    label: 'Debug: Step Into',
    // IDEA: F7（VS Code 为 F11）
    defaultBinding: 'F7',
    category: 'debug',
  },
  {
    id: 'debugStepOut',
    label: 'Debug: Step Out',
    // IDEA: Shift+F8（VS Code 为 Shift+F11）
    defaultBinding: 'Shift+F8',
    category: 'debug',
  },
  {
    id: 'debugRerun',
    label: 'Debug: Rerun',
    // IDEA: Ctrl+F5（VS Code 为 Ctrl+Shift+F5）
    defaultBinding: 'Ctrl+F5',
    category: 'debug',
  },
];
