import React from 'react';

import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { cn } from '@/lib/utils';
import { Download, Loader2, RotateCw } from '@/shared/components/icons';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/Dialog';

import { useChangelog } from '../hooks/useChangelog';
import { useUpdater } from '../hooks/useUpdater';
import { formatBytes } from '../model/format';
import type { ReleaseInfo, UpdateStatus } from '../types';

import { ghostButton, primaryButton, secondaryButton } from './buttonStyles';
import { ChangelogBody } from './ChangelogBody';

export interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function releaseOf(status: UpdateStatus): ReleaseInfo | null {
  switch (status.kind) {
    case 'available':
    case 'downloading':
    case 'ready':
      return status.release;
    default:
      return null;
  }
}

function titleOf(status: UpdateStatus): string {
  const release = releaseOf(status);
  if (release) return `更新到 v${release.version}`;
  if (status.kind === 'installing') return '正在安装更新';
  if (status.kind === 'failed') return '更新未完成';
  return '检查更新';
}

function subtitleOf(status: UpdateStatus): string {
  const release = releaseOf(status);
  if (release) return `自 v${release.currentVersion} 以来的更新内容`;
  if (status.kind === 'installing') return '安装完成后 Neeko 将自动重启';
  if (status.kind === 'failed') return '请查看下方错误信息';
  return '等待更新状态';
}

/** 下载中：进度条 + 已下载 / 总量 + 百分比。 */
function DownloadProgress({
  downloaded,
  total,
  percent,
}: {
  downloaded: number;
  total: number | null;
  percent: number | null;
}) {
  return (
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
  );
}

interface PrimaryActionProps {
  status: UpdateStatus;
  busy: boolean;
  percent: number | null;
  onDownload: () => void;
  onInstall: () => void;
  onCheck: () => void;
}

function PrimaryAction({
  status,
  busy,
  percent,
  onDownload,
  onInstall,
  onCheck,
}: PrimaryActionProps) {
  switch (status.kind) {
    case 'available':
      return status.installMode === 'inPlace' ? (
        <button type="button" className={primaryButton} disabled={busy} onClick={onDownload}>
          <Download size={13} aria-hidden />
          下载并安装
        </button>
      ) : (
        <button
          type="button"
          className={primaryButton}
          onClick={() => {
            void openInDefaultBrowser(status.release.releaseUrl);
          }}
        >
          打开发布页面
        </button>
      );
    case 'downloading':
      return (
        <button type="button" className={primaryButton} disabled>
          <Download size={13} aria-hidden />
          {percent === null ? '下载中…' : `下载中 ${percent}%`}
        </button>
      );
    case 'ready':
      return (
        <button type="button" className={primaryButton} disabled={busy} onClick={onInstall}>
          <RotateCw size={13} aria-hidden />
          重启以更新
        </button>
      );
    case 'installing':
      return (
        <button type="button" className={primaryButton} disabled>
          <Loader2 size={13} className="animate-spin" aria-hidden />
          安装中…
        </button>
      );
    case 'failed':
      return status.retryable ? (
        <button type="button" className={primaryButton} disabled={busy} onClick={onCheck}>
          重试
        </button>
      ) : null;
    default:
      return null;
  }
}

/**
 * 更新详情居中模态弹窗（顶部栏入口与 About 页共用）。
 *
 * 只消费 `useUpdater()` 的快照与操作 + 按需拉取 changelog（`useChangelog`），
 * 不缓存任何「是否有更新」的前端状态（红线 17）。
 */
export const UpdateDialog: React.FC<UpdateDialogProps> = React.memo(({ open, onOpenChange }) => {
  const {
    status,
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
  const release = releaseOf(status);
  const { state: changelogState, reload } = useChangelog(open && release !== null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="w-[560px] max-w-[92vw] gap-0 overflow-hidden rounded-xl border border-border bg-bg-primary p-0"
      >
        <DialogHeader className="mb-0 space-y-1 border-b border-border-subtle px-5 py-4">
          <DialogTitle className="text-ui-lg font-semibold text-text-primary">
            {titleOf(status)}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-meta text-text-muted">
            {subtitleOf(status)}
          </DialogDescription>
        </DialogHeader>

        <div className="flex max-h-[min(60vh,440px)] flex-col gap-4 overflow-y-auto px-5 py-4">
          {status.kind === 'downloading' ? (
            <DownloadProgress
              downloaded={status.downloaded}
              total={status.total}
              percent={percent}
            />
          ) : null}
          {status.kind === 'installing' ? (
            <div className="flex items-center gap-2 text-meta text-text-secondary">
              <Loader2 size={13} className="animate-spin" aria-hidden />
              安装中… Neeko 将自动重启
            </div>
          ) : null}
          {status.kind === 'failed' ? (
            <span className="text-meta text-accent-red break-words">{status.message}</span>
          ) : null}
          {status.kind === 'available' && status.installMode === 'manual' ? (
            <span className="text-meta text-text-muted">
              当前版本由包管理器安装，请从发布页面下载并安装新版本。
            </span>
          ) : null}
          {release ? (
            <ChangelogBody
              state={changelogState}
              releaseUrl={release.releaseUrl}
              onReload={reload}
            />
          ) : null}
          {actionError ? (
            <span className="text-meta text-accent-red break-words">{actionError}</span>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border-subtle px-5 py-4">
          <div>
            {status.kind === 'available' ? (
              skippedVersion === status.release.version ? (
                <button type="button" className={ghostButton} onClick={unskipVersion}>
                  撤销跳过
                </button>
              ) : (
                <button
                  type="button"
                  className={ghostButton}
                  onClick={() => skipVersion(status.release.version)}
                >
                  跳过此版本
                </button>
              )
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className={secondaryButton} onClick={() => onOpenChange(false)}>
              稍后
            </button>
            <PrimaryAction
              status={status}
              busy={busy}
              percent={percent}
              onDownload={() => {
                void download();
              }}
              onInstall={() => {
                void installAndRestart();
              }}
              onCheck={() => {
                void check();
              }}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
});

UpdateDialog.displayName = 'UpdateDialog';
