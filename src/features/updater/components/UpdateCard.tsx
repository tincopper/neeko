import { cn } from '@/lib/utils';
import { ArrowDown, Download, Loader2, RotateCw } from '@/shared/components/icons';

import { formatReleaseDate } from '../model/format';
import type { UpdateStatus } from '../types';

import { DownloadProgress } from './DownloadProgress';
import {
  CheckForUpdatesButton,
  DownloadInstallButton,
  OpenReleasesButton,
  RestartToUpdateButton,
  SkipVersionToggle,
  ViewChangelogButton,
} from './UpdateActions';
import { ActionErrorText, ManualInstallNote } from './UpdateNotices';

/** 发布页兜底入口（平台无安装包 / 手动安装形态时使用）。 */
const RELEASES_PAGE_URL = 'https://github.com/tincopper/neeko/releases';

export interface UpdateCardProps {
  status: UpdateStatus;
  busy: boolean;
  percent: number | null;
  skippedVersion: string | null;
  actionError: string | null;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
  onSkip: (version: string) => void;
  onUnskip: () => void;
  /** 打开更新详情弹窗（有可用/待安装版本时展示入口）。 */
  onOpenChangelog?: () => void;
  className?: string;
}

/**
 * 更新卡片：About 页的紧凑状态卡片与主操作。
 *
 * 只消费 `UpdateStatus` 与回调，不自己发请求 —— 所有操作由 `useUpdater` 提供；
 * 富内容（changelog / 版本角标）由 `UpdateDialog` 展示，卡片不重复实现。
 */
export function UpdateCard({
  status,
  busy,
  percent,
  skippedVersion,
  actionError,
  onCheck,
  onDownload,
  onInstall,
  onSkip,
  onUnskip,
  onOpenChangelog,
  className,
}: UpdateCardProps) {
  const checkButton = <CheckForUpdatesButton onClick={onCheck} disabled={busy} />;

  const body = (() => {
    switch (status.kind) {
      case 'idle':
        return (
          <div className="flex items-center justify-between gap-3">
            <span className="text-meta text-text-secondary">Not checked yet</span>
            {checkButton}
          </div>
        );
      case 'checking':
        return (
          <div className="flex items-center gap-2 text-meta text-text-secondary">
            <Loader2 size={13} className="animate-spin" aria-hidden />
            Checking for updates…
          </div>
        );
      case 'upToDate':
        return (
          <div className="flex items-center justify-between gap-3">
            <span className="text-meta text-accent-green">You are up to date</span>
            {checkButton}
          </div>
        );
      case 'unsupported':
        return (
          <div className="flex flex-col gap-2">
            <span className="text-meta text-text-secondary">
              No installer for this platform in the latest release.
            </span>
            <div className="flex gap-2">
              <OpenReleasesButton url={RELEASES_PAGE_URL} />
              {checkButton}
            </div>
          </div>
        );
      case 'failed':
        return (
          <div className="flex flex-col gap-2">
            <span className="text-meta text-accent-red">
              {status.retryable ? 'Update check failed' : 'Update rejected'}
            </span>
            <span className="text-meta text-text-muted break-words">{status.message}</span>
            {status.retryable ? checkButton : null}
          </div>
        );
      case 'available': {
        const { release, installMode } = status;
        const released = formatReleaseDate(release.pubDateUnix);
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <ArrowDown size={13} className="text-accent-blue" aria-hidden />
              <span className="text-ui-md font-semibold text-text-primary">
                Neeko v{release.version}
              </span>
              <span className="text-meta text-text-muted">Available</span>
            </div>
            <span className="text-meta text-text-muted">
              Current version v{release.currentVersion}
              {released ? ` · Released ${released}` : ''}
            </span>
            {installMode === 'manual' ? <ManualInstallNote /> : null}
            <div className="mt-1 flex items-center justify-between gap-2">
              {installMode === 'inPlace' ? (
                <DownloadInstallButton onClick={onDownload} disabled={busy} />
              ) : (
                <OpenReleasesButton url={release.releaseUrl} variant="primary" />
              )}
              <div className="flex items-center gap-1">
                {onOpenChangelog ? <ViewChangelogButton onClick={onOpenChangelog} /> : null}
                <SkipVersionToggle
                  version={release.version}
                  skipped={skippedVersion === release.version}
                  onSkip={onSkip}
                  onUnskip={onUnskip}
                />
              </div>
            </div>
          </div>
        );
      }
      case 'downloading':
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-text-primary">
              <Download size={13} className="text-accent-blue" aria-hidden />
              <span className="text-ui-md font-semibold">
                Downloading v{status.release.version}
              </span>
            </div>
            <DownloadProgress
              downloaded={status.downloaded}
              total={status.total}
              percent={percent}
            />
            <span className="text-meta text-text-muted">
              You can keep working — Neeko only restarts when you choose to.
            </span>
          </div>
        );
      case 'ready':
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <RotateCw size={13} className="text-accent-green" aria-hidden />
              <span className="text-ui-md font-semibold text-text-primary">
                v{status.release.version} is ready
              </span>
            </div>
            <span className="text-meta text-text-muted">
              Signature verified. Neeko will restart and restore your sessions.
            </span>
            <div className="flex items-center gap-2">
              <RestartToUpdateButton onClick={onInstall} disabled={busy} />
              {onOpenChangelog ? <ViewChangelogButton onClick={onOpenChangelog} /> : null}
            </div>
          </div>
        );
      case 'installing':
        return (
          <div className="flex items-center gap-2 text-meta text-text-secondary">
            <Loader2 size={13} className="animate-spin" aria-hidden />
            Installing… Neeko will restart automatically.
          </div>
        );
      default:
        return null;
    }
  })();

  return (
    <div
      className={cn(
        'flex flex-col gap-2 rounded-lg border border-border bg-bg-primary p-3 shadow-xl',
        status.kind === 'failed' && 'border-accent-red/40',
        status.kind === 'ready' && 'border-accent-green/40',
        className,
      )}
    >
      {body}
      {actionError ? <ActionErrorText message={actionError} /> : null}
    </div>
  );
}
