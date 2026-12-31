import { IS_MACOS } from './platform';
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_CATEGORIES,
  type ShortcutAction,
  type ShortcutCategory,
} from './shortcutActions';

export { SHORTCUT_ACTIONS, SHORTCUT_CATEGORIES };
export type { ShortcutAction, ShortcutCategory };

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

const CHAR_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(CODE_TO_CHAR).map(([code, label]) => [label, code]),
);

function codeToLabel(code: string): string {
  if (code in CODE_TO_CHAR) return CODE_TO_CHAR[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('F') && /^F\d+$/.test(code)) return code;
  return code;
}

function labelToCode(label: string): string {
  const mapped = CHAR_TO_CODE[label];
  if (mapped) return mapped;
  if (label.length === 1 && /[A-Za-z]/.test(label)) return `Key${label.toUpperCase()}`;
  if (label.length === 1 && /\d/.test(label)) return `Digit${label}`;
  if (/^F\d+$/.test(label)) return label;
  return label;
}

function modifierParts(parsed: ParsedBinding): string[] {
  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Meta');
  return parts;
}

export function parseBinding(binding: string): ParsedBinding | null {
  if (!binding || binding.trim() === '') return null;
  const parts = binding.split('+');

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
  const parts = modifierParts(parsed);
  parts.push(parsed.code === 'Digit' ? '[1-9]' : codeToLabel(parsed.code));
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

  const parts = modifierParts(parsed);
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
