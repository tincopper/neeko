import React from 'react';

import { GitLogPanel } from '@/features/git';
import { useActiveProject } from '@/features/project';
import { useActiveWorkspaceKey } from '@/shared/store/workspaceStore';

/**
 * Bottom Git log panel adapter (zero props): injects the active workspace's commands and
 * identity. Mounted by `PanelHost` only while the bottom slot owner is `git-log`.
 */
const GitLogPanelWrapper: React.FC = React.memo(() => {
  const { project, commands, connectionContext, worktreePath } = useActiveProject();
  const workspaceKey = useActiveWorkspaceKey(project?.id ?? null);

  if (!project || !commands || !workspaceKey) {
    return (
      <div className="shrink-0 mx-11 px-px pb-0.5" data-testid="git-log-panel-empty">
        <div className="flex h-[240px] items-center justify-center rounded-lg bg-bg-secondary text-[calc(var(--font-size)-1px)] text-text-muted">
          No project selected
        </div>
      </div>
    );
  }

  if (!project.gitInfo) {
    return (
      <div className="shrink-0 mx-11 px-px pb-0.5" data-testid="git-log-panel-empty">
        <div className="flex h-[240px] items-center justify-center rounded-lg bg-bg-secondary text-[calc(var(--font-size)-1px)] text-text-muted">
          Current project is not a Git repository
        </div>
      </div>
    );
  }

  return (
    <GitLogPanel
      projectId={project.id}
      commands={commands}
      workspaceKey={workspaceKey}
      connectionContext={connectionContext}
      checkoutPath={worktreePath}
    />
  );
});
GitLogPanelWrapper.displayName = 'GitLogPanelWrapper';

export default GitLogPanelWrapper;
export { GitLogPanelWrapper };
