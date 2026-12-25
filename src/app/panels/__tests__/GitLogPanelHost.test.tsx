import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';

vi.mock('@/app/dock/wrappers/GitLogPanelWrapper', () => ({
  default: () => <div data-testid="git-log-panel" />,
}));
vi.mock('@/features/lsp', () => ({
  ProblemsPanel: () => <div data-testid="problems-panel" />,
}));

import PanelHost from '../PanelHost';
import { fixedPanelRegistry } from '../registry';

const P1 = createProject({ id: 'p1' as ProjectId, path: '/proj/one' });

describe('PanelHost + git-log registry entry', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ byProject: {} });
    useProjectStore.setState({
      projects: [P1],
      activeProjectId: P1.id,
      activeProject: P1,
    });
  });

  it('registry contains the bottom git-log panel', () => {
    const entry = fixedPanelRegistry.find((p) => p.id === 'git-log');
    expect(entry).toBeDefined();
    expect(entry?.placement).toBe('bottom');
  });

  it('mounts git-log when it owns the bottom slot and unmounts on takeover/close', async () => {
    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'git-log');
    });
    render(<PanelHost placement="bottom" />);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('git-log-panel')).toBeInTheDocument();

    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'problems');
    });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('problems-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('git-log-panel')).not.toBeInTheDocument();

    act(() => {
      useBottomPanelStore.getState().closePanel(P1.id, 'problems');
    });
    expect(screen.queryByTestId('problems-panel')).not.toBeInTheDocument();
  });
});
