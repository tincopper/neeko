/**
 * Debug 面板的快捷键接线：把「面板状态」翻译成 `useDebugShortcuts` 的三个入参。
 *
 * 抽出来的理由不是行数好看，而是**判定必须与工具栏的 `disabled` 同源**：
 * 工具栏每个按钮的可用性（`isStopped` / `isRunning` / `live` / `canRerun`）与快捷键的
 * `canRun` 一旦各写一份，就会出现「按钮灰着但按键能触发」或反过来的静默不一致。
 * 因此两者共用同一份 `DebugAvailability`，由本 hook 单点派生。
 */
import { useCallback, useMemo } from 'react';

import type { DebugToolbarAction } from '../components/DebugToolbar';

import { useDebugShortcuts, useDebugShortcutHints } from './useDebugShortcuts';

/** 工具栏与快捷键**共用**的可用性判定（唯一来源）。 */
export interface DebugAvailability {
  /** 会话存活（未 terminated / ended）。 */
  live: boolean;
  /** 停在断点上（可单步 / 继续）。 */
  isStopped: boolean;
  /** 正在跑（可暂停）。 */
  isRunning: boolean;
  /** 可重跑（有启动意图且无在途启动链）。 */
  canRerun: boolean;
}

/**
 * 动作是否可执行 —— 工具栏 `disabled` 与快捷键 `canRun` 的唯一判据。
 *
 * 与 `DebugToolbar` 的按钮 `disabled` 逐条对应：
 * Continue/Step* = `isStopped`；Pause = `isRunning && !isStopped`；Stop = `live`；Rerun = `canRerun`。
 */
export function canRunDebugAction(
  action: DebugToolbarAction,
  availability: DebugAvailability,
): boolean {
  switch (action) {
    case 'continue':
    case 'next':
    case 'stepIn':
    case 'stepOut':
      return availability.isStopped;
    case 'pause':
      return availability.isRunning && !availability.isStopped;
    case 'stop':
      return availability.live;
    case 'rerun':
      return availability.canRerun;
  }
}

export interface UseDebugPanelShortcutsParams {
  /** 面板可见 **且** 当前项目有选中 session。 */
  enabled: boolean;
  availability: DebugAvailability;
  onAction: (action: DebugToolbarAction) => void;
}

/**
 * 面板快捷键 + 平台化提示的接线。
 *
 * @returns `shortcutHints` —— 直接传给 `DebugToolbar` 的 `shortcutHints` prop。
 */
export function useDebugPanelShortcuts({
  enabled,
  availability,
  onAction,
}: UseDebugPanelShortcutsParams) {
  const canRun = useCallback(
    (action: DebugToolbarAction) => canRunDebugAction(action, availability),
    [availability],
  );

  const handlers = useMemo(
    () => ({
      continue: () => onAction('continue'),
      pause: () => onAction('pause'),
      stop: () => onAction('stop'),
      next: () => onAction('next'),
      stepIn: () => onAction('stepIn'),
      stepOut: () => onAction('stepOut'),
      rerun: () => onAction('rerun'),
    }),
    [onAction],
  );

  useDebugShortcuts({ enabled, canRun, handlers });

  return { shortcutHints: useDebugShortcutHints() };
}
