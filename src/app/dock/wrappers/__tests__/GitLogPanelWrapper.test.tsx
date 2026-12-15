import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { Project } from '@/shared/types/project';
import { createProject } from '@/testing/factories';

vi.mock('@/features/git', () => ({
  GitLogPanel: ({ workspaceKey }: { workspaceKey: string }) => (
    <div data-testid="mock-git-log-panel" data-workspace={workspaceKey} />
  ),
}));

import GitLogPanelWrapper from '../GitLogPanelWrapper';

function setActive(project: Project | null) {
  useProjectStore.setState({
    projects: project ? [project] : [],
    activeProjectId: project?.id ?? null,
    activeProject: project,
  });
}

describe('GitLogPanelWrapper', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ byProject: {} });
  });

  it('shows the not-a-git-repo empty state for non-git projects', () => {
    setActive(createProject({ git_info: null }));
    render(<GitLogPanelWrapper />);
    expect(screen.getByTestId('git-log-panel-empty')).toHaveTextContent(
      'Current project is not a Git repository',
    );
  });

  it('shows the no-project empty state without an active project', () => {
    setActive(null);
    render(<GitLogPanelWrapper />);
    expect(screen.getByTestId('git-log-panel-empty')).toHaveTextContent('No project selected');
  });

  it('renders GitLogPanel with the active workspace key for git projects', () => {
    setActive(
      createProject({
        git_info: {
          current_branch: 'main',
          branches: [{ kind: 'local', name: 'main' }],
          worktrees: [],
          git_provider: 'GitHub',
        },
      }),
    );
    render(<GitLogPanelWrapper />);
    expect(screen.getByTestId('mock-git-log-panel')).toBeInTheDocument();
  });
});
