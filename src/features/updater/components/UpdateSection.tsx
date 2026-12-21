import React, { useCallback, useState } from 'react';

import { useUpdater } from '../hooks/useUpdater';

import { UpdateCard } from './UpdateCard';
import { UpdateDialog } from './UpdateDialog';

/**
 * About 页的 Updates 区块：手动检查 + 更新卡片 + 更新详情弹窗。
 *
 * 与顶部栏入口消费同一份 store 快照（`useUpdater`），卡片复用 `UpdateCard` ——
 * 状态展示与按钮语义只写一次；弹窗按需拉取 changelog。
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
  const [dialogOpen, setDialogOpen] = useState(false);
  const openDialog = useCallback(() => setDialogOpen(true), []);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-4 py-2">
        <span className="text-[0.86em] text-text-secondary">Check for updates</span>
        <span className="text-[0.86em] text-text-muted">
          {status.kind === 'checking'
            ? 'Checking…'
            : 'Checked at startup, every 6 hours, and when the window regains focus'}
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
        onOpenChangelog={openDialog}
      />
      <UpdateDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
});

UpdateSection.displayName = 'UpdateSection';
