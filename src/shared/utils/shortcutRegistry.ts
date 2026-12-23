import { IS_MACOS } from './platform';

export interface ParsedBinding {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface MatchResult {
  matched: boolean;
  digit?: number;
}

export interface ConflictEntry {
  binding: string;
  actions: string[];
}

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
  // Shift+F11/Shift+F5/Ctrl+Shift+F5），要切换见 `VSCODE_SHORTCUT_PRESET`。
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

const ACTION_BY_ID = new Map(SHORTCUT_ACTIONS.map((a) => [a.id, a]));

export function getShortcutAction(id: string): ShortcutAction | undefined {
  return ACTION_BY_ID.get(id);
}

/**
 * IDEA-oriented chord map applied as user overrides (not a second registry).
 * Only includes actions with clear IntelliJ-style defaults used by Neeko.
 */
export const IDEA_SHORTCUT_PRESET: Record<string, string> = {
  closeTab: 'Ctrl+F4',
  prevTab: 'Alt+Left',
  nextTab: 'Alt+Right',
  // 与 registry 默认一致（prevTab/nextTab 已默认 Alt+Left/Right）；保留条目使预设自描述。
  switchTabNext: 'Ctrl+Tab',
  switchTabPrev: 'Ctrl+Shift+Tab',
  saveFile: 'Ctrl+S',
  gotoDefinition: 'F12',
  gotoDefinitionAlt: 'Ctrl+B',
  findReferences: 'Shift+F12',
  findReferencesAlt: 'Alt+F7',
  navigateBack: 'Ctrl+Alt+Left',
  navigateForward: 'Ctrl+Alt+Right',
  gotoFile: 'Ctrl+Shift+N',
  recentFiles: 'Ctrl+E',
  fileStructure: 'Ctrl+F12',
  gotoSymbol: 'Ctrl+T',
  splitRight: 'Ctrl+\\',
  unsplitEditor: 'Ctrl+Shift+\\',
  cycleWorktree: 'Ctrl+N',
  openIde: 'Ctrl+O',
  cycleProject: 'Ctrl+Q',
  refreshTerminal: 'Ctrl+Alt+R',
  toggleDockProjects: 'Ctrl+Shift+1',
  toggleDockSkills: 'Ctrl+Shift+2',
  toggleDockSearch: 'Ctrl+Shift+F',
};

/** Build a full override map from the IDEA preset (merges onto current defaults). */
export function buildIdeaShortcutOverrides(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const action of SHORTCUT_ACTIONS) {
    if (!isRecordableAction(action)) continue;
    const idea = IDEA_SHORTCUT_PRESET[action.id];
    if (idea) {
      out[action.id] = idea;
    }
  }
  return out;
}

const MODIFIER_MAP: Record<string, keyof Omit<ParsedBinding, 'code'>> = {
  Ctrl: 'ctrl',
  Control: 'ctrl',
  Alt: 'alt',
  Shift: 'shift',
  Meta: 'meta',
  Cmd: 'meta',
};

const CODE_TO_CHAR: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'Space',
  Escape: 'Esc',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  CapsLock: 'CapsLock',
  NumLock: 'NumLock',
  ScrollLock: 'ScrollLock',
};

function codeToLabel(code: string): string {
  if (code in CODE_TO_CHAR) return CODE_TO_CHAR[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('F') && /^F\d+$/.test(code)) return code;
  return code;
}

function labelToCode(label: string): string {
  for (const [code, char] of Object.entries(CODE_TO_CHAR)) {
    if (char === label) return code;
  }
  if (label.length === 1 && /[A-Za-z]/.test(label)) return `Key${label.toUpperCase()}`;
  if (label.length === 1 && /\d/.test(label)) return `Digit${label}`;
  if (/^F\d+$/.test(label)) return label;
  return label;
}

export function parseBinding(binding: string): ParsedBinding | null {
  if (!binding || binding.trim() === '') return null;
  const parts = binding.split('+');
  if (parts.length < 1) return null;

  const parsed: ParsedBinding = { code: '', ctrl: false, alt: false, shift: false, meta: false };

  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i].trim();
    const key = MODIFIER_MAP[part];
    if (key) {
      parsed[key] = true;
    }
  }

  const codePart = parts[parts.length - 1].trim();
  if (codePart === '[1-9]') {
    parsed.code = 'Digit';
    return parsed;
  }

  parsed.code = labelToCode(codePart);
  if (!parsed.code) return null;

  return parsed;
}

export function formatBinding(parsed: ParsedBinding): string {
  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Meta');

  if (parsed.code === 'Digit') {
    parts.push('[1-9]');
  } else {
    parts.push(codeToLabel(parsed.code));
  }

  return parts.join('+');
}

/**
 * macOS 修饰键符号与显示顺序（Apple HIG：⌃⌥⇧⌘ 从小到大）。
 *
 * 注意 chord 里的 `Ctrl` 语义是**主修饰键**（macOS = ⌘），见 `modifiersMatch`；
 * 因此显示层把 `ctrl` 渲染为 `⌘`，而 `meta`（chord 里的显式次修饰）渲染为 `⌃`。
 */
const MAC_MODIFIER_ORDER = ['meta', 'alt', 'shift', 'ctrl'] as const;
const MAC_MODIFIER_SYMBOL: Record<(typeof MAC_MODIFIER_ORDER)[number], string> = {
  meta: '⌃',
  alt: '⌥',
  shift: '⇧',
  ctrl: '⌘',
};

/** macOS 上方向键用箭头字形；其余键名沿用 `codeToLabel`。 */
const MAC_KEY_SYMBOL: Record<string, string> = {
  Left: '←',
  Right: '→',
  Up: '↑',
  Down: '↓',
  Esc: '⎋',
  Enter: '↩',
  Tab: '⇥',
  Backspace: '⌫',
  Delete: '⌦',
};

/**
 * 平台化**显示**形态（给人看的按钮提示 / 面板文案）。
 *
 * 与 [`formatBinding`] 的分工不可合并：
 * - `formatBinding` 输出内部 chord 语言（`Ctrl+Alt+Left`），设置面板录制器**回写**它，
 *   因此**不随平台变化**（改了会让改绑静默写坏）；
 * - 本函数只用于展示：macOS 渲染为 `⌘⇧F5` / `⌥←`（无分隔符），Windows/Linux 保持
 *   `Ctrl+Shift+F5`。
 *
 * 空串 / 全空白 → 空串（调用方据此决定「不显示提示」，而不是显示一个空括号）。
 */
export function formatBindingForDisplay(binding: string): string {
  const parsed = parseBinding(binding);
  if (!parsed || !parsed.code) return '';

  const keyLabel =
    parsed.code === 'Digit'
      ? '[1-9]'
      : IS_MACOS
        ? (MAC_KEY_SYMBOL[codeToLabel(parsed.code)] ?? codeToLabel(parsed.code))
        : codeToLabel(parsed.code);

  if (IS_MACOS) {
    // 无分隔符；修饰键按 Apple HIG 顺序。
    const mods = MAC_MODIFIER_ORDER.filter((m) => parsed[m])
      .map((m) => MAC_MODIFIER_SYMBOL[m])
      .join('');
    return `${mods}${keyLabel}`;
  }

  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Meta');
  parts.push(keyLabel);
  return parts.join('+');
}

export function captureBinding(e: KeyboardEvent): ParsedBinding {
  const parsed: ParsedBinding = {
    code: e.code,
    ctrl: IS_MACOS ? false : e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    meta: IS_MACOS ? e.metaKey : false,
  };

  // On macOS primary modifier is Cmd → stored as Ctrl in our chord language
  // so defaults written as Ctrl+* work on both platforms via matchesBinding.
  if (IS_MACOS && e.metaKey) {
    parsed.ctrl = true;
    parsed.meta = false;
  }

  return parsed;
}

/**
 * Compare event modifiers to a parsed chord.
 *
 * Chord language uses "Ctrl" as the *primary* accelerator:
 * - Windows/Linux: physical Control
 * - macOS: ⌘ (metaKey) **or** physical Control — so IDEA-style
 *   Ctrl+Alt+Left works with both ⌘⌥← and ⌃⌥←
 *
 * Explicit "Meta"/"Cmd" in a chord maps to the other modifier on that platform.
 */
export function modifiersMatch(
  e: Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
  want: Pick<ParsedBinding, 'ctrl' | 'alt' | 'shift' | 'meta'>,
  isMac: boolean = IS_MACOS,
): boolean {
  if (e.altKey !== want.alt || e.shiftKey !== want.shift) {
    return false;
  }

  if (!isMac) {
    return e.ctrlKey === want.ctrl && e.metaKey === want.meta;
  }

  // macOS
  if (want.ctrl && want.meta) {
    // Need both ⌘ and physical Control
    return e.metaKey && e.ctrlKey;
  }
  if (want.ctrl) {
    // Primary: ⌘ or Control (IDEA users press either)
    return e.metaKey || e.ctrlKey;
  }
  if (want.meta) {
    // Explicit secondary only: physical Control, no ⌘
    return e.ctrlKey && !e.metaKey;
  }
  // No primary in chord (e.g. Alt+Left) — reject if ⌘ or Control held
  return !e.metaKey && !e.ctrlKey;
}

export function matchesBinding(e: KeyboardEvent, binding: string): MatchResult {
  if (!binding || binding.trim() === '') return { matched: false };

  const isRangeBinding = binding.endsWith('+[1-9]');
  if (isRangeBinding) {
    const prefix = binding.slice(0, -5);
    const modifierParts = prefix.split('+').filter(Boolean);

    const match = e.code.match(/^Digit([1-9])$/);
    if (!match) return { matched: false };

    const hasCtrl = modifierParts.includes('Ctrl');
    const hasAlt = modifierParts.includes('Alt');
    const hasShift = modifierParts.includes('Shift');
    const hasMeta = modifierParts.includes('Meta') || modifierParts.includes('Cmd');

    if (!modifiersMatch(e, { ctrl: hasCtrl, alt: hasAlt, shift: hasShift, meta: hasMeta })) {
      return { matched: false };
    }

    const digit = parseInt(match[1], 10);
    return { matched: true, digit };
  }

  const parsed = parseBinding(binding);
  if (!parsed) return { matched: false };

  const codeMatch = e.code === parsed.code;
  const modsOk = modifiersMatch(e, parsed);

  return {
    matched: codeMatch && modsOk,
  };
}

/** Merge user overrides with defaults. Empty override string means unbound. */
export function resolveBindings(
  overrides: Record<string, string> | null | undefined,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  for (const action of SHORTCUT_ACTIONS) {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, action.id)) {
      resolved[action.id] = overrides[action.id] ?? '';
    } else {
      resolved[action.id] = action.defaultBinding;
    }
  }
  return resolved;
}

/** Resolved chord for one action (default if no override). */
export function getResolvedBinding(
  actionId: string,
  overrides?: Record<string, string> | null,
): string {
  const action = ACTION_BY_ID.get(actionId);
  if (!action) return '';
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, actionId)) {
    return overrides[actionId] ?? '';
  }
  return action.defaultBinding;
}

/**
 * Convert a registry binding string to a CodeMirror keymap key
 * (e.g. "Ctrl+S" → "Mod-s", "Shift+F12" → "Shift-F12").
 */
export function toCodeMirrorKey(binding: string): string {
  const parsed = parseBinding(binding);
  if (!parsed || !parsed.code) return '';

  const mods: string[] = [];
  // Primary modifier → Mod (Cmd on mac, Ctrl on win)
  if (parsed.ctrl) mods.push('Mod');
  if (parsed.alt) mods.push('Alt');
  if (parsed.shift) mods.push('Shift');
  if (parsed.meta) mods.push('Ctrl'); // secondary on mac when stored as Meta

  let key = codeToLabel(parsed.code);
  const arrowMap: Record<string, string> = {
    Up: 'ArrowUp',
    Down: 'ArrowDown',
    Left: 'ArrowLeft',
    Right: 'ArrowRight',
    Esc: 'Escape',
  };
  if (arrowMap[key]) key = arrowMap[key];
  else if (key.length === 1 && /[A-Za-z]/.test(key)) key = key.toLowerCase();

  return [...mods, key].join('-');
}

export function findConflicts(bindings: Record<string, string>): ConflictEntry[] {
  const byBinding = new Map<string, string[]>();
  for (const [actionId, binding] of Object.entries(bindings)) {
    if (!binding || binding.trim() === '') continue;
    const existing = byBinding.get(binding);
    if (existing) {
      existing.push(actionId);
    } else {
      byBinding.set(binding, [actionId]);
    }
  }

  const conflicts: ConflictEntry[] = [];
  for (const [binding, actions] of byBinding) {
    if (actions.length > 1) {
      conflicts.push({ binding, actions });
    }
  }
  return conflicts;
}

export function isSwitchProjectBinding(binding: string): boolean {
  return binding.endsWith('+[1-9]');
}

export function isRecordableAction(action: ShortcutAction): boolean {
  return action.recordable !== false && !isSwitchProjectBinding(action.defaultBinding);
}

/**
 * macOS 上是否应把本次按键让给代码编辑器（C3）。
 *
 * 只影响 `yieldToCodeEditorOnMac` 的动作；判据是焦点祖先里是否有 `.cm-editor`
 * （CodeMirror 根节点）。终端（xterm）不在其中，仍按全局绑定处理。
 */
export function shouldYieldToCodeEditor(
  def: Pick<ShortcutAction, 'yieldToCodeEditorOnMac'> | undefined,
  event: Pick<KeyboardEvent, 'target'>,
  isMac: boolean = IS_MACOS,
): boolean {
  if (!isMac || !def?.yieldToCodeEditorOnMac) return false;
  const target = event.target as Element | null;
  return !!target?.closest?.('.cm-editor');
}
