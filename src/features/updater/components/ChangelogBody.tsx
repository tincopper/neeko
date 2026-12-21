import React from 'react';

import { Loader2 } from '@/shared/components/icons';

import type { ChangelogState } from '../hooks/useChangelog';
import { CHANGELOG_CATEGORY_LABELS, groupChangelog } from '../model/changelogGroups';
import { formatChangelogRange } from '../model/format';

import { OpenReleasesButton, RetryButton } from './UpdateActions';

export interface ChangelogBodyProps {
  state: ChangelogState;
  releaseUrl: string;
  onReload: () => void;
}

/**
 * 更新弹窗正文：版本汇总 + 按类别分组的条目列表（每条带来源版本角标）。
 *
 * 加载 / 失败 / 空内容分别降级，不阻断下载与安装主流程。
 */
export const ChangelogBody: React.FC<ChangelogBodyProps> = React.memo(
  ({ state, releaseUrl, onReload }) => {
    if (state.status === 'idle' || state.status === 'loading') {
      return (
        <div className="flex items-center gap-2 text-meta text-text-secondary">
          <Loader2 size={13} className="animate-spin" aria-hidden />
          Loading changelog…
        </div>
      );
    }

    if (state.status === 'error' || !state.changelog) {
      return (
        <div className="flex flex-col gap-2">
          <span className="text-meta text-accent-red">Failed to load the changelog</span>
          {state.message ? (
            <span className="text-meta text-text-muted break-words">{state.message}</span>
          ) : null}
          <div className="flex items-center gap-2">
            <OpenReleasesButton url={releaseUrl} />
            <RetryButton onClick={onReload} variant="ghost" />
          </div>
        </div>
      );
    }

    const changelog = state.changelog;
    const groups = groupChangelog(changelog);
    const range = formatChangelogRange(changelog);

    if (groups.length === 0) {
      return (
        <div className="flex flex-col gap-2">
          <span className="text-meta text-text-muted">No changelog for this version</span>
          <OpenReleasesButton url={releaseUrl} />
        </div>
      );
    }

    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-meta text-text-muted">
            {range.total} releases · showing latest {range.shown}, {range.from} – {range.to}
          </span>
          {changelog.source === 'latestNotes' ? (
            <span className="text-meta text-text-muted">
              Showing the latest release&apos;s changelog only
            </span>
          ) : null}
        </div>
        {groups.map((group) => (
          <section key={group.category} className="flex flex-col gap-1.5">
            <h4 className="text-ui-md font-semibold text-text-primary">
              {CHANGELOG_CATEGORY_LABELS[group.category]} {group.entries.length}
            </h4>
            <ul className="flex flex-col gap-1.5">
              {group.entries.map((entry, index) => (
                <li
                  key={`${entry.version}-${index}`}
                  className="flex items-start gap-2 text-meta leading-relaxed"
                >
                  <span
                    className="mt-[0.45em] h-1 w-1 shrink-0 rounded-full bg-text-muted"
                    aria-hidden
                  />
                  <span className="text-text-primary break-words">
                    {entry.text}
                    <span className="ml-1.5 font-mono text-text-muted">v{entry.version}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  },
);

ChangelogBody.displayName = 'ChangelogBody';
