/**
 * Debug 面板的**面板级**快捷键（不是全局快捷键）。
 *
 * 为什么是面板级而不是加进 `useKeyboardShortcuts` 的 `GLOBAL_ACTION_IDS`：
 * 1. **前提相反**。全局白名单里的每个动作都要求「面板不可见时也成立」（切 tab、开面板、
 *    导航）；Debug 动作的前提恰好是「面板可见 + 有选中 session」—— 没有 session 就没有
 *    目标，全局注册只会造出「按 F5 触发了看不见的面板里的动作」。
 * 2. **键位会撞 webview 默认行为**。F5 刷新、F11 全屏在 Windows/Linux webview 里是原生
 *    行为。只在面板可见时 `preventDefault` 是可控的；全局注册会在用户浏览文件时也吃掉它们。
 * 3. 与 `useGitLogKeyboardNav` 同形（`enabled` 门控 + 输入控件跳过），有既有先例。
 *
 * 三条门控互相独立，缺一条都会产生「按键被吃掉但什么都没发生」：
 * - `enabled`：面板可见 + 有选中 session（false 时**不注册监听**，不是注册后 return）；
 * - 焦点在输入控件 / 有浮层：跳过（复用 `isEditableKeyboardTarget`，不另写一份判定）；
 * - `canRun(action)`：动作当前不可执行时**不** `preventDefault`，把键还给默认行为。
 */
import { useEffect } from 'react';

import { useAppContext } from '@/shared/contexts/AppContext';
import { isEditableKeyboardTarget } from '@/shared/hooks/useKeyboardShortcuts';
import {
  formatBindingForDisplay,
  getResolvedBinding,
  matchesBinding,
} from '@/shared/utils/shortcutRegistry';

import type { DebugToolbarAction } from '../components/DebugToolbar';

/** `DebugToolbarAction` → 注册表动作 id（两处命名刻意解耦：前者是 UI 词汇，后者是绑定键）。 */
const ACTION_TO_SHORTCUT_ID: Record<DebugToolbarAction, string> = {
  continue: 'debugContinue',
  pause: 'debugPause',
  stop: 'debugStop',
  next: 'debugStepOver',
  stepIn: 'debugStepInto',
  stepOut: 'debugStepOut',
  rerun: 'debugRerun',
};

/** 面板需要处理的全部动作（顺序不影响行为，只用于遍历）。 */
const DEBUG_ACTIONS = Object.keys(ACTION_TO_SHORTCUT_ID) as DebugToolbarAction[];

/** 浮层打开时让出键盘（与全局快捷键同一组标记）。 */
const OVERLAY_SELECTOR = '[data-modal], [data-settings-view], [data-quick-open]';

export interface DebugShortcutHandlers {
  continue: () => void;
  pause: () => void;
  stop: () => void;
  next: () => void;
  stepIn: () => void;
  stepOut: () => void;
  rerun: () => void;
}

export interface UseDebugShortcutsParams {
  /** 面板可见 **且** 当前项目有选中 session。false 时不注册监听。 */
  enabled: boolean;
  /**
   * 动作当前是否可执行（与工具栏按钮的 `disabled` 同源）。
   * 返回 false 时不 `preventDefault` —— 可预期的「无反应」优于「键被吃掉」。
   */
  canRun: (action: DebugToolbarAction) => boolean;
  handlers: DebugShortcutHandlers;
}

export function useDebugShortcuts({ enabled, canRun, handlers }: UseDebugShortcutsParams): void {
  const { config } = useAppContext();
  const overrides = config.shortcuts;

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e.target)) return;
      if (document.querySelector(OVERLAY_SELECTOR)) return;

      for (const action of DEBUG_ACTIONS) {
        const binding = getResolvedBinding(ACTION_TO_SHORTCUT_ID[action], overrides);
        if (!binding) continue;
        if (!matchesBinding(e, binding).matched) continue;

        // 不可执行：不吞键，让默认行为继续。
        if (!canRun(action)) return;

        e.preventDefault();
        handlers[action]();
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [enabled, canRun, handlers, overrides]);
}

/**
 * 动作 → **平台化**快捷键文本（无绑定 / Unbound 返回 null）。
 *
 * 纯展示：`DebugToolbar` 的 `title` 用它，不再硬编码 `(F5)` 这类字符串
 * （硬编码在 macOS 上会显示 `Ctrl`，与实际按 ⌘ 的行为不符）。
 */
export function useDebugShortcutHints(): Record<DebugToolbarAction, string | null> {
  const { config } = useAppContext();
  const overrides = config.shortcuts;

  const hints = {} as Record<DebugToolbarAction, string | null>;
  for (const action of DEBUG_ACTIONS) {
    const display = formatBindingForDisplay(
      getResolvedBinding(ACTION_TO_SHORTCUT_ID[action], overrides),
    );
    hints[action] = display || null;
  }
  return hints;
}
