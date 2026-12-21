import React from 'react';

import { cn } from '@/lib/utils';

import { formatBytes } from '../model/format';

export interface DownloadProgressProps {
  downloaded: number;
  total: number | null;
  /** 下载百分比；`null` = 总量未知（不确定进度条）。 */
  percent: number | null;
}

/** 下载进度：进度条 + 已下载 / 总量 + 百分比（卡片与弹窗共用）。 */
export const DownloadProgress: React.FC<DownloadProgressProps> = React.memo(
  ({ downloaded, total, percent }) => (
    <div className="flex flex-col gap-2">
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-bg-tertiary"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        <div
          className={cn(
            'h-full bg-accent-blue transition-[width] duration-150',
            percent === null && 'w-1/3 animate-pulse',
          )}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      <div className="flex justify-between font-mono text-meta text-text-muted">
        <span>
          {formatBytes(downloaded)}
          {total ? ` / ${formatBytes(total)}` : ''}
        </span>
        <span>{percent === null ? '' : `${percent}%`}</span>
      </div>
    </div>
  ),
);

DownloadProgress.displayName = 'DownloadProgress';
