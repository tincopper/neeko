import React, { useCallback, useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { ArrowDown, Download, RotateCw } from '@/shared/components/icons';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/Tooltip';

import { useUpdater } from '../hooks/useUpdater';
import type { UpdateStatus } from '../types';

import { UpdateCard } from './UpdateCard';

const iconButton =
  'relative flex items-center justify-center w-6 h-6 rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue';

function tooltipText(status: UpdateStatus): string {
  switch (status.kind) {
    case 'available':
      return `Update available · v${status.release.version}`;
    case 'downloading':
      return `Downloading v${status.release.version}`;
    case 'ready':
      return `v${status.release.version} ready · Restart to update`;
    case 'installing':
      return 'Installing update…';
    default:
      return 'Update';
  }
}

/** 下载中：环形进度 + 下载图标（直径 16，与 24px 按钮匹配）。 */
const ProgressRing: React.FC<{ percent: number | null }> = ({ percent }) => {
  const radius = 6.5;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - (percent ?? 0) / 100);
  return (
    <span className="relative inline-flex items-center justify-center">
      <svg viewBox="0 0 16 16" className="w-4 h-4 -rotate-90" aria-hidden focusable="false">
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.25}
          strokeWidth={2}
        />
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <Download size={8} strokeWidth={2.5} className="absolute" aria-hidden />
    </span>
  );
};

/**
 * 顶部栏应用图标旁的更新入口（仅 `shouldShowIndicator` 为真时渲染）。
 *
 * 自订阅 `useUpdater()`，不给 `TitleBar` 加任何业务 prop —— 布局层只提供
 * `leftActions` 插槽（`layout/` 不依赖业务域）。
 */
export const UpdateTitleButton: React.FC = React.memo(() => {
  const {
    status,
    visible,
    busy,
    percent,
    skippedVersion,
    actionError,
    check,
    download,
    installAndRestart,
    skipVersion,
    unskipVersion,
  } = useUpdater();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // 入口消失（升级完成 / 被跳过）时卡片随组件一起不渲染 —— 用派生而非 effect 回写 state。
  const cardOpen = open && visible;

  useEffect(() => {
    if (!cardOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [cardOpen]);

  const toggle = useCallback(() => setOpen((value) => !value), []);

  if (!visible) return null;

  const tone =
    status.kind === 'ready'
      ? 'text-accent-green'
      : status.kind === 'installing'
        ? 'text-text-secondary'
        : 'text-accent-blue';

  return (
    <div className="relative flex items-center" ref={rootRef}>
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={cn(
                iconButton,
                tone,
                status.kind === 'available' && 'bg-accent-blue/15',
                status.kind === 'ready' && 'bg-accent-green/15',
                cardOpen && 'bg-bg-hover',
              )}
              onClick={toggle}
              aria-haspopup="dialog"
              aria-expanded={cardOpen}
              aria-label={tooltipText(status)}
            >
              {status.kind === 'available' ? (
                <ArrowDown size={15} strokeWidth={2.2} aria-hidden />
              ) : status.kind === 'downloading' ? (
                <ProgressRing percent={percent} />
              ) : (
                <RotateCw size={15} strokeWidth={2.2} aria-hidden />
              )}
              {status.kind !== 'downloading' ? (
                <span
                  className={cn(
                    'absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ring-2 ring-bg-primary',
                    status.kind === 'ready' ? 'bg-accent-green' : 'bg-accent-blue',
                  )}
                  aria-hidden
                />
              ) : null}
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            <p>{tooltipText(status)}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      {cardOpen ? (
        <UpdateCard
          className="absolute left-0 top-[calc(100%+6px)] z-50 w-80"
          status={status}
          busy={busy}
          percent={percent}
          skippedVersion={skippedVersion}
          actionError={actionError}
          onCheck={check}
          onDownload={download}
          onInstall={installAndRestart}
          onSkip={skipVersion}
          onUnskip={unskipVersion}
        />
      ) : null}
    </div>
  );
});

UpdateTitleButton.displayName = 'UpdateTitleButton';
