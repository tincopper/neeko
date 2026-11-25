import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useLspStore } from '@/features/lsp/store/lspStore';
import type { LspDiagnostic } from '@/features/lsp/types';
import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { ProblemsItem } from '../items/ProblemsItem';

// projectStore mock：可变单 project 态（部分用例置 null 验证空渲染）。
const projectState: { activeProject: { id: string; path: string } | null } = {
  activeProject: { id: 'p1', path: '/proj' },
};
vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: (selector: (s: typeof projectState) => unknown) => selector(projectState),
}));

const P1 = 'p1' as ProjectId;

/** 当前底部槽位占用者（生产同一 selector）。 */
const slotOwner = () => selectBottomPanelOwner(useBottomPanelStore.getState(), P1);

function diag(severity: number | null): LspDiagnostic {
  return {
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    severity,
    message: 'm',
    source: null,
  };
}

describe('ProblemsItem', () => {
  beforeEach(() => {
    projectState.activeProject = { id: 'p1', path: '/proj' };
    useLspStore.setState({ diagnosticsByProject: {} });
    useBottomPanelStore.setState({ ownerByProject: {} });
  });

  it('renders nothing without an active project', () => {
    projectState.activeProject = null;
    const { container } = render(<ProblemsItem />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows error and warning counts from the active project slice', () => {
    useLspStore.setState({
      diagnosticsByProject: {
        '/proj': {
          'file:///proj/a.go': [diag(1), diag(1), diag(2)],
          'file:///proj/b.go': [diag(2), diag(3)],
        },
      },
    });

    render(<ProblemsItem />);

    // 2 errors / 2 warnings；info/hint 不计入右簇徽标
    const item = screen.getByTestId('problems-item');
    expect(item).toHaveTextContent('2');
    expect(item).toHaveTextContent('2');
  });

  it('click toggles the bottom slot for this project (not a lsp-domain flag)', () => {
    render(<ProblemsItem />);
    fireEvent.click(screen.getByTestId('problems-item'));
    expect(slotOwner()).toBe('problems');
    fireEvent.click(screen.getByTestId('problems-item'));
    expect(slotOwner()).toBeNull();
  });

  it('高亮只反映本项目是否占用槽位（别的项目占着不算）', () => {
    useBottomPanelStore.setState({ ownerByProject: { ['p2']: 'problems' } });
    render(<ProblemsItem />);
    // 高亮判据 = 本项目占用；别的项目占用不得点亮本项目的入口
    expect(slotOwner()).toBeNull();
    expect(screen.getByTestId('problems-item')).not.toHaveClass('text-text-primary');
  });

  it('点击接管槽位：从别的面板切到 problems（互斥由槽位保证）', () => {
    useBottomPanelStore.setState({ ownerByProject: { [P1]: 'task-console' } });
    render(<ProblemsItem />);
    fireEvent.click(screen.getByTestId('problems-item'));
    expect(slotOwner()).toBe('problems');
  });
});
