import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { Project } from '@/shared/types/project';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import { GitLogItem } from '../items/GitLogItem';

const PROJECT_ID = 'p-git' as ProjectId;

function gitProject(overrides?: Partial<Project>): Project {
  return createProject({
    id: PROJECT_ID,
    git_info: {
      current_branch: 'main',
      branches: [{ kind: 'local', name: 'main' }],
      worktrees: [],
      git_provider: 'GitHub',
    },
    ...overrides,
  });
}

function setActive(project: Project | null) {
  useProjectStore.setState({
    projects: project ? [project] : [],
    activeProjectId: project?.id ?? null,
    activeProject: project,
  });
}

describe('GitLogItem', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ byProject: {} });
    setActive(gitProject());
  });

  it('renders nothing without an active project or for non-git projects', () => {
    setActive(null);
    const { container, rerender } = render(<GitLogItem />);
    expect(container).toBeEmptyDOMElement();

    setActive(gitProject({ git_info: null }));
    rerender(<GitLogItem />);
    expect(container).toBeEmptyDOMElement();
  });

  it('toggles the git-log bottom panel and reflects the active state', () => {
    render(<GitLogItem />);
    const button = screen.getByTestId('git-log-item');
    expect(button).toHaveTextContent('Git Log');
    expect(button).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button);
    expect(selectBottomPanelOwner(useBottomPanelStore.getState(), PROJECT_ID)).toBe('git-log');
    expect(button).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(button);
    expect(selectBottomPanelOwner(useBottomPanelStore.getState(), PROJECT_ID)).toBeNull();
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  it('is not highlighted when another bottom panel owns the slot', () => {
    useBottomPanelStore.getState().openPanel(PROJECT_ID, 'problems');
    render(<GitLogItem />);
    expect(screen.getByTestId('git-log-item')).toHaveAttribute('aria-pressed', 'false');
  });
});
