import { openInDefaultBrowser } from '@/features/browser/api/browserApi';
import { cn } from '@/lib/utils';
import { Download, Loader2, RotateCw, ArrowDown } from '@/shared/components/icons';

import { formatBytes, formatReleaseDate } from '../model/format';
import type { UpdateStatus } from '../types';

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
  className?: string;
}

const primaryButton =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-accent-blue text-[var(--text-on-accent)] text-meta font-medium transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue disabled:opacity-50 disabled:pointer-events-none';
const secondaryButton =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-border text-text-primary text-meta transition-colors hover:bg-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue disabled:opacity-50 disabled:pointer-events-none';
const ghostButton =
  'inline-flex items-center h-7 px-2 rounded-md text-text-secondary text-meta transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue';

/** 把 Release notes 压平为纯文本块（不引入 Markdown 渲染依赖）。 */
function Notes({ notes }: { notes: string | null }) {
  if (!notes) return null;
  return (
    <div className="mt-2 max-h-40 overflow-auto rounded-md bg-bg-secondary px-3 py-2 text-meta text-text-secondary whitespace-pre-wrap break-words">
      {notes}
    </div>
  );
}

/**
 * 更新卡片：顶部栏弹出层与 About 页共用同一份渲染（状态机与按钮语义只写一次）。
 *
 * 只消费 `UpdateStatus` 与回调，不自己发请求 —— 所有操作由 `useUpdater` 提供。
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
  className,
}: UpdateCardProps) {
  const checkButton = (
    <button type="button" className={secondaryButton} onClick={onCheck} disabled={busy}>
      Check for updates
    </button>
  );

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
            <span className="text-meta text-accent-green">Neeko is up to date</span>
            {checkButton}
          </div>
        );
      case 'unsupported':
        return (
          <div className="flex flex-col gap-2">
            <span className="text-meta text-text-secondary">
              No update package for this platform in the latest release.
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className={secondaryButton}
                onClick={() => {
                  void openInDefaultBrowser('https://github.com/tincopper/neeko/releases');
                }}
              >
                Open releases
              </button>
              {checkButton}
            </div>
          </div>
        );
      case 'failed':
        return (
          <div className="flex flex-col gap-2">
            <span className="text-meta text-accent-red">
              {status.retryable ? 'Could not check for updates' : 'Update rejected'}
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
              <span className="text-meta text-text-muted">available</span>
            </div>
            <span className="text-meta text-text-muted">
              You have v{release.currentVersion}
              {released ? ` · released ${released}` : ''}
            </span>
            <Notes notes={release.notes} />
            {installMode === 'manual' ? (
              <span className="text-meta text-text-muted">
                Installed from a package manager — download the new package from the release page.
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
                  Download and install
                </button>
              ) : (
                <button
                  type="button"
                  className={primaryButton}
                  onClick={() => {
                    void openInDefaultBrowser(release.releaseUrl);
                  }}
                >
                  Open release page
                </button>
              )}
              {skipped ? (
                <button type="button" className={ghostButton} onClick={onUnskip}>
                  Undo skip
                </button>
              ) : (
                <button
                  type="button"
                  className={ghostButton}
                  onClick={() => onSkip(release.version)}
                >
                  Skip this version
                </button>
              )}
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
              <span className="text-ui-md font-semibold">
                Downloading v{status.release.version}
              </span>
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
            <div className="flex justify-between text-meta text-text-muted font-mono">
              <span>
                {formatBytes(status.downloaded)}
                {status.total ? ` / ${formatBytes(status.total)}` : ''}
              </span>
              <span>{percent === null ? '' : `${percent}%`}</span>
            </div>
            <span className="text-meta text-text-muted">
              You can keep working — Neeko restarts only when you choose to.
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
                v{status.release.version} is ready
              </span>
            </div>
            <span className="text-meta text-text-muted">
              Signature verified. Neeko restarts; sessions are restored afterwards.
            </span>
            <button type="button" className={primaryButton} onClick={onInstall} disabled={busy}>
              <RotateCw size={13} aria-hidden />
              Restart to update
            </button>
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
      {actionError ? (
        <span className="text-meta text-accent-red break-words">{actionError}</span>
      ) : null}
    </div>
  );
}
