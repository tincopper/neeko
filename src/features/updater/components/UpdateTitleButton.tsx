import React, { useCallback, useState } from 'react';

import { cn } from '@/lib/utils';
import { ArrowDown, Download, RotateCw } from '@/shared/components/icons';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/Tooltip';

import { useUpdater } from '../hooks/useUpdater';
import type { UpdateStatus } from '../types';

import { UpdateDialog } from './UpdateDialog';

const iconButton =
  'relative flex items-center justify-center w-6 h-6 rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue';

function tooltipText(status: UpdateStatus): string {
  switch (status.kind) {
    case 'available':
      return `发现新版本 · v${status.release.version}`;
    case 'downloading':
      return `正在下载 v${status.release.version}`;
    case 'ready':
      return `v${status.release.version} 已就绪 · 重启以更新`;
    case 'installing':
      return '正在安装更新…';
    default:
      return '更新';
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

interface EntryProps {
  status: UpdateStatus;
  percent: number | null;
}

/** 入口按钮 + 模态弹窗（仅入口可见时挂载：隐藏即卸载，开合状态随之复位）。 */
const UpdateEntry: React.FC<EntryProps> = ({ status, percent }) => {
  const [open, setOpen] = useState(false);
  const openDialog = useCallback(() => setOpen(true), []);

  const tone =
    status.kind === 'ready'
      ? 'text-accent-green'
      : status.kind === 'installing'
        ? 'text-text-secondary'
        : 'text-accent-blue';

  return (
    <div className="relative flex items-center">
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
                open && 'bg-bg-hover',
              )}
              onClick={openDialog}
              aria-haspopup="dialog"
              aria-expanded={open}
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

      <UpdateDialog open={open} onOpenChange={setOpen} />
    </div>
  );
};

/**
 * 顶部栏应用图标旁的更新入口（仅 `shouldShowIndicator` 为真时渲染）。
 *
 * 自订阅 `useUpdater()`，不给 `TitleBar` 加任何业务 prop —— 布局层只提供
 * `leftActions` 插槽（`layout/` 不依赖业务域）。点击打开居中模态 `UpdateDialog`，
 * Esc / 遮罩关闭由 Radix Dialog 负责。
 */
export const UpdateTitleButton: React.FC = React.memo(() => {
  const { status, visible, percent } = useUpdater();
  if (!visible) return null;
  return <UpdateEntry status={status} percent={percent} />;
});

UpdateTitleButton.displayName = 'UpdateTitleButton';
