import { cn } from '@/lib/utils';
import { GitBranch } from '@/shared/components/icons';
import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';

/**
 * Right cluster: Git log bottom panel toggle.
 * Hidden for non-git projects (same self-guard as Console/Problems); highlighted while the
 * active project's bottom slot is owned by `git-log`.
 */
export function GitLogItem() {
  const activeProject = useProjectStore((s) => s.activeProject);
  const activeProjectId = activeProject?.id ?? null;
  const panelOpen = useBottomPanelStore(
    (s) => selectBottomPanelOwner(s, activeProjectId) === 'git-log',
  );
  const toggleGitLogPanel = useBottomPanelStore((s) => s.togglePanel);

  if (!activeProjectId || !activeProject?.git_info) return null;

  return (
    <button
      type="button"
      data-testid="git-log-item"
      title={panelOpen ? 'Hide git log' : 'Show git log'}
      aria-pressed={panelOpen}
      className={cn(
        'relative flex items-center gap-1.5 hover:text-text-primary cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-blue',
        panelOpen ? 'text-text-primary' : '',
      )}
      onClick={() => toggleGitLogPanel(activeProjectId, 'git-log')}
    >
      <GitBranch size={12} className="shrink-0" />
      <span>Git Log</span>
    </button>
  );
}
