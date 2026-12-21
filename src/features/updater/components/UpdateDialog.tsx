import React from 'react';

import { Download, Loader2 } from '@/shared/components/icons';
import { Button } from '@/ui/Button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/Dialog';

import { useChangelog } from '../hooks/useChangelog';
import { useUpdater } from '../hooks/useUpdater';
import { releaseOf } from '../model/notifyPolicy';
import { dialogSubtitleOf, dialogTitleOf } from '../model/statusCopy';
import type { UpdateStatus } from '../types';

import { ChangelogBody } from './ChangelogBody';
import { DownloadProgress } from './DownloadProgress';
import {
  DownloadInstallButton,
  OpenReleasesButton,
  RestartToUpdateButton,
  RetryButton,
  SkipVersionToggle,
} from './UpdateActions';
import { ActionErrorText, ManualInstallNote } from './UpdateNotices';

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
        <DownloadInstallButton onClick={onDownload} disabled={busy} />
      ) : (
        <OpenReleasesButton url={status.release.releaseUrl} variant="primary" />
      );
    case 'downloading':
      return (
        <Button type="button" variant="primary" size="xs" disabled>
          <Download aria-hidden className="size-3.5" />
          {percent === null ? 'Downloading…' : `Downloading ${percent}%`}
        </Button>
      );
    case 'ready':
      return <RestartToUpdateButton onClick={onInstall} disabled={busy} />;
    case 'installing':
      return (
        <Button type="button" variant="primary" size="xs" disabled>
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          Installing…
        </Button>
      );
    case 'failed':
      return status.retryable ? <RetryButton onClick={onCheck} disabled={busy} /> : null;
    default:
      return null;
  }
}

export interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
            {dialogTitleOf(status)}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-meta text-text-muted">
            {dialogSubtitleOf(status)}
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
              Installing… Neeko will restart automatically
            </div>
          ) : null}
          {status.kind === 'failed' ? <ActionErrorText message={status.message} /> : null}
          {status.kind === 'available' && status.installMode === 'manual' ? (
            <ManualInstallNote />
          ) : null}
          {release ? (
            <ChangelogBody
              state={changelogState}
              releaseUrl={release.releaseUrl}
              onReload={reload}
            />
          ) : null}
          {actionError ? <ActionErrorText message={actionError} /> : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border-subtle px-5 py-4">
          <div>
            {status.kind === 'available' ? (
              <SkipVersionToggle
                version={status.release.version}
                skipped={skippedVersion === status.release.version}
                onSkip={skipVersion}
                onUnskip={unskipVersion}
              />
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="xs" onClick={() => onOpenChange(false)}>
              Later
            </Button>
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
