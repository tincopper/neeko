import React from 'react';

import { cn } from '@/lib/utils';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Ban,
  Pause,
  Redo2,
  RotateCcw,
  Square,
  StepForward,
} from '@/shared/components/icons';

export type DebugToolbarAction =
  | 'continue'
  | 'next'
  | 'stepIn'
  | 'stepOut'
  | 'pause'
  | 'stop'
  | 'rerun';

interface DebugToolbarProps {
  isStopped: boolean;
  isRunning: boolean;
  onAction: (action: DebugToolbarAction) => void;
  /** denser for title bar */
  size?: 'sm' | 'md';
  className?: string;
  showStop?: boolean;
  /** Flat JetBrains-style strip (no outer chrome) */
  variant?: 'chip' | 'flat';
  /** Rerun 可用性（lastLaunch 属当前项目且无在途启动链）——纯展示，判定由面板给。 */
  canRerun?: boolean;
  /** Rerun 标题展示上次启动名（如 `Rerun Debug test: test1`）。 */
  rerunLabel?: string;
  /** 全局静音态（`aria-pressed`）。 */
  muted?: boolean;
  /** 断点总数（零断点时 Mute 禁用；muted 残留仍须显示 active 态，评审 P5）。 */
  total?: number;
  /** Mute 切换回调。 */
  onToggleMute?: () => void;
  /**
   * 动作 → **平台化**快捷键文本（`⇧F5` / `Ctrl+Shift+F5`）；`null` = 不显示提示。
   *
   * 由调用方用 `useDebugShortcutHints()` 算好注入 —— 组件不读 config、不判平台，
   * 也不硬编码 `(F5)` 这类字符串（硬编码在 macOS 上会显示 `Ctrl`，与实际按 ⌘ 不符）。
   */
  shortcutHints?: Partial<Record<DebugToolbarAction, string | null>>;
}

function ToolBtn({
  title,
  hint,
  onClick,
  disabled,
  danger,
  accent,
  toggled,
  size,
  children,
}: {
  /** 纯动作名（不含快捷键）—— 提示由 `hint` 拼装，避免两处各写一份。 */
  title: string;
  /** 平台化快捷键文本；`null`/省略 = 不显示提示。 */
  hint?: string | null;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  accent?: 'green' | 'yellow' | 'red' | 'blue';
  /** 显示 active 态（即使 disabled 也可见，评审 P5：mute 残留可见性）。 */
  toggled?: boolean;
  size: 'sm' | 'md';
  children: React.ReactNode;
}) {
  const dim = size === 'sm' ? 'h-6 w-6' : 'h-7 w-7';
  return (
    <button
      type="button"
      title={hint ? `${title} (${hint})` : title}
      disabled={disabled}
      aria-pressed={toggled === undefined ? undefined : toggled}
      onClick={onClick}
      className={cn(
        'inline-flex items-center justify-center rounded transition-colors duration-100 cursor-pointer',
        'disabled:cursor-not-allowed disabled:hover:bg-transparent',
        toggled ? 'opacity-100' : 'disabled:opacity-30',
        dim,
        danger
          ? 'text-accent-red hover:bg-accent-red/12'
          : accent === 'green'
            ? 'text-accent-green hover:bg-accent-green/12'
            : accent === 'yellow'
              ? 'text-accent-yellow hover:bg-accent-yellow/12'
              : accent === 'red'
                ? 'text-accent-red hover:bg-accent-red/12'
                : 'text-text-secondary hover:text-text-primary hover:bg-bg-hover',
      )}
    >
      {children}
    </button>
  );
}

/**
 * Debug action strip — JetBrains-like flat icon row.
 * Used in panel header and title bar.
 *
 * 布局：`[Continue][Pause][Stop] | [Mute][Rerun] | [Step…]`。
 * Rerun / Mute 是**纯展示**按钮：可用性与静音态由面板（`DebugPanel`）算好经 props 注入。
 */
function DebugToolbar({
  isStopped,
  isRunning,
  onAction,
  size = 'md',
  className,
  showStop = false,
  variant = 'flat',
  canRerun = false,
  rerunLabel,
  muted = false,
  total = 0,
  onToggleMute,
  shortcutHints,
}: DebugToolbarProps) {
  const icon = size === 'sm' ? 14 : 15;
  const active = isStopped || isRunning;

  return (
    <div
      className={cn(
        'inline-flex items-center gap-0.5 shrink-0',
        variant === 'chip' && 'rounded-md border border-border bg-bg-tertiary/60 px-0.5',
        className,
      )}
      role="toolbar"
      aria-label="Debug actions"
    >
      <ToolBtn
        title="Continue"
        hint={shortcutHints?.continue}
        size={size}
        accent="green"
        disabled={!isStopped}
        onClick={() => onAction('continue')}
      >
        <StepForward size={icon} strokeWidth={2} />
      </ToolBtn>
      <ToolBtn
        title="Pause"
        hint={shortcutHints?.pause}
        size={size}
        accent="yellow"
        disabled={!isRunning || isStopped}
        onClick={() => onAction('pause')}
      >
        <Pause size={icon} fill="currentColor" strokeWidth={0} />
      </ToolBtn>
      {showStop && (
        <ToolBtn
          title="Stop"
          hint={shortcutHints?.stop}
          size={size}
          danger
          disabled={!active}
          onClick={() => onAction('stop')}
        >
          <Square size={icon - 2} fill="currentColor" strokeWidth={0} />
        </ToolBtn>
      )}
      <div className="w-px h-3.5 bg-border/80 mx-1" />
      <ToolBtn
        title={muted ? 'Unmute breakpoints' : 'Mute all breakpoints'}
        size={size}
        accent={muted ? 'red' : undefined}
        toggled={muted}
        disabled={total === 0}
        onClick={() => onToggleMute?.()}
      >
        <Ban size={icon} strokeWidth={1.75} />
      </ToolBtn>
      <ToolBtn
        title={rerunLabel ? `Rerun ${rerunLabel}` : 'Rerun'}
        hint={shortcutHints?.rerun}
        size={size}
        disabled={!canRerun}
        onClick={() => onAction('rerun')}
      >
        <RotateCcw size={icon} strokeWidth={1.75} />
      </ToolBtn>
      <div className="w-px h-3.5 bg-border/80 mx-1" />
      <ToolBtn
        title="Step Over"
        hint={shortcutHints?.next}
        size={size}
        disabled={!isStopped}
        onClick={() => onAction('next')}
      >
        <Redo2 size={icon} strokeWidth={1.75} />
      </ToolBtn>
      <ToolBtn
        title="Step Into"
        hint={shortcutHints?.stepIn}
        size={size}
        disabled={!isStopped}
        onClick={() => onAction('stepIn')}
      >
        <ArrowDownToLine size={icon} strokeWidth={1.75} />
      </ToolBtn>
      <ToolBtn
        title="Step Out"
        hint={shortcutHints?.stepOut}
        size={size}
        disabled={!isStopped}
        onClick={() => onAction('stepOut')}
      >
        <ArrowUpFromLine size={icon} strokeWidth={1.75} />
      </ToolBtn>
    </div>
  );
}

export default React.memo(DebugToolbar);
