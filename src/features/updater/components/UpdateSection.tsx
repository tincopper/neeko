import React from 'react';

import { useUpdater } from '../hooks/useUpdater';

import { UpdateCard } from './UpdateCard';

/**
 * About 页的 Updates 区块：手动检查 + 更新卡片。
 *
 * 与顶部栏入口消费同一份 store 快照（`useUpdater`），卡片复用 `UpdateCard` ——
 * 状态展示与按钮语义只写一次。
 */
export const UpdateSection: React.FC = React.memo(() => {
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

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-4 py-2">
        <span className="text-[0.86em] text-text-secondary">Check for updates</span>
        <span className="text-[0.86em] text-text-muted">
          {status.kind === 'checking'
            ? 'Checking…'
            : 'Checks on launch, every 6 hours, and when the window regains focus'}
        </span>
      </div>
      <UpdateCard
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
    </div>
  );
});

UpdateSection.displayName = 'UpdateSection';
