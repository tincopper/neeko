import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { cn } from '@/lib/utils';
import { ArrowDown, Download, Loader2, RotateCw } from '@/shared/components/icons';

import { formatBytes, formatReleaseDate } from '../model/format';
import type { UpdateStatus } from '../types';

import { ghostButton, primaryButton, secondaryButton } from './buttonStyles';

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
  const checkButton = (
    <button type="button" className={secondaryButton} onClick={onCheck} disabled={busy}>
      检查更新
    </button>
  );

  const body = (() => {
    switch (status.kind) {
      case 'idle':
        return (
          <div className="flex items-center justify-between gap-3">
            <span className="text-meta text-text-secondary">尚未检查更新</span>
            {checkButton}
          </div>
        );
      case 'checking':
        return (
          <div className="flex items-center gap-2 text-meta text-text-secondary">
            <Loader2 size={13} className="animate-spin" aria-hidden />
            正在检查更新…
          </div>
        );
      case 'upToDate':
        return (
          <div className="flex items-center justify-between gap-3">
            <span className="text-meta text-accent-green">当前已是最新版本</span>
            {checkButton}
          </div>
        );
      case 'unsupported':
        return (
          <div className="flex flex-col gap-2">
            <span className="text-meta text-text-secondary">最新版本未提供当前平台的安装包。</span>
            <div className="flex gap-2">
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  void openInDefaultBrowser(RELEASES_PAGE_URL);
                }}
              >
                打开发布页面
              </button>
              {checkButton}
            </div>
          </div>
        );
      case 'failed':
        return (
          <div className="flex flex-col gap-2">
            <span className="text-meta text-accent-red">
              {status.retryable ? '检查更新失败' : '更新被拒绝'}
            </span>
            <span className="text-meta text-text-muted break-words">{status.message}</span>
            {status.retryable ? checkButton : null}
          </div>
        );
      case 'available': {
        const { release, installMode } = status;
        const skipped = skippedVersion === release.version;
        const released = formatReleaseDate(release.pubDateUnix);
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <ArrowDown size={13} className="text-accent-blue" aria-hidden />
              <span className="text-ui-md font-semibold text-text-primary">
                Neeko v{release.version}
              </span>
              <span className="text-meta text-text-muted">可用</span>
            </div>
            <span className="text-meta text-text-muted">
              当前版本 v{release.currentVersion}
              {released ? ` · 发布于 ${released}` : ''}
            </span>
            {installMode === 'manual' ? (
              <span className="text-meta text-text-muted">
                当前版本由包管理器安装，请前往发布页面下载新版本。
              </span>
            ) : null}
            <div className="mt-1 flex items-center justify-between gap-2">
              {installMode === 'inPlace' ? (
                <button
                  type="button"
                  className={primaryButton}
                  onClick={onDownload}
                  disabled={busy}
                >
                  <Download size={13} aria-hidden />
                  下载并安装
                </button>
              ) : (
                <button
                  type="button"
                  className={primaryButton}
                  onClick={() => {
                    void openInDefaultBrowser(release.releaseUrl);
                  }}
                >
                  打开发布页面
                </button>
              )}
              <div className="flex items-center gap-1">
                {onOpenChangelog ? (
                  <button type="button" className={ghostButton} onClick={onOpenChangelog}>
                    查看更新内容
                  </button>
                ) : null}
                {skipped ? (
                  <button type="button" className={ghostButton} onClick={onUnskip}>
                    撤销跳过
                  </button>
                ) : (
                  <button
                    type="button"
                    className={ghostButton}
                    onClick={() => onSkip(release.version)}
                  >
                    跳过此版本
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      }
      case 'downloading': {
        const value = percent ?? 0;
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-text-primary">
              <Download size={13} className="text-accent-blue" aria-hidden />
              <span className="text-ui-md font-semibold">正在下载 v{status.release.version}</span>
            </div>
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
                style={percent === null ? undefined : { width: `${value}%` }}
              />
            </div>
            <div className="flex justify-between font-mono text-meta text-text-muted">
              <span>
                {formatBytes(status.downloaded)}
                {status.total ? ` / ${formatBytes(status.total)}` : ''}
              </span>
              <span>{percent === null ? '' : `${percent}%`}</span>
            </div>
            <span className="text-meta text-text-muted">
              可以继续工作 —— 只有在你选择重启时 Neeko 才会重启。
            </span>
          </div>
        );
      }
      case 'ready':
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <RotateCw size={13} className="text-accent-green" aria-hidden />
              <span className="text-ui-md font-semibold text-text-primary">
                v{status.release.version} 已准备就绪
              </span>
            </div>
            <span className="text-meta text-text-muted">
              签名校验通过。Neeko 将重启，会话随后恢复。
            </span>
            <div className="flex items-center gap-2">
              <button type="button" className={primaryButton} onClick={onInstall} disabled={busy}>
                <RotateCw size={13} aria-hidden />
                重启以更新
              </button>
              {onOpenChangelog ? (
                <button type="button" className={ghostButton} onClick={onOpenChangelog}>
                  查看更新内容
                </button>
              ) : null}
            </div>
          </div>
        );
      case 'installing':
        return (
          <div className="flex items-center gap-2 text-meta text-text-secondary">
            <Loader2 size={13} className="animate-spin" aria-hidden />
            正在安装… Neeko 将自动重启。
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
      {actionError ? (
        <span className="text-meta text-accent-red break-words">{actionError}</span>
      ) : null}
    </div>
  );
}
