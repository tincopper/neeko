import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openProjectFile } from '@/features/quick-open';
import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useLspStore } from '../../store/lspStore';
import type { LspDiagnostic } from '../../types';
import ProblemsPanel from '../ProblemsPanel';

vi.mock('@/features/quick-open', () => ({
  openProjectFile: vi.fn(() => Promise.resolve()),
}));

// projectStore mock：面板取 activeProject 的 id（跳转 + 槽位键）与 path（诊断切片键）。
const projectState: { activeProject: { id: string; path: string } | null } = {
  activeProject: { id: 'p1', path: '/proj' },
};
vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: (selector: (s: typeof projectState) => unknown) => selector(projectState),
}));

const P1 = 'p1' as ProjectId;

/** 当前底部槽位占用者（生产同一 selector）。 */
const slotOwner = () => selectBottomPanelOwner(useBottomPanelStore.getState(), P1);

function diag(line: number, character: number, message: string): LspDiagnostic {
  return {
    range: { start: { line, character }, end: { line, character: character + 4 } },
    severity: 1,
    message,
    source: 'gopls',
  };
}

describe('ProblemsPanel', () => {
  beforeEach(() => {
    vi.mocked(openProjectFile).mockClear();
    useLspStore.setState({ diagnosticsByProject: {} });
    useBottomPanelStore.setState({ ownerByProject: {} });
  });

  // 可见性不再是本组件的知识：PanelHost 只在槽位占用 problems 时挂载它。
  it('挂载即可见（可见性判断归 PanelHost 的槽位闸门，不在组件内）', () => {
    render(<ProblemsPanel />);
    expect(screen.getByTestId('problems-panel')).toBeInTheDocument();
  });

  it('renders store diagnostics for the active project', () => {
    useLspStore.setState({
      diagnosticsByProject: {
        '/proj': { 'file:///proj/src/main.go': [diag(0, 0, 'undefined: Printf')] },
      },
    });

    render(<ProblemsPanel />);

    expect(screen.getByTestId('problems-panel')).toBeInTheDocument();
    // VS Code 组头：文件名主色 + 父目录暗色独立段（不再有整路径单文本节点）
    expect(screen.getByText('main.go')).toBeInTheDocument();
    expect(screen.getByText('src')).toBeInTheDocument();
    expect(screen.getByText('undefined: Printf')).toBeInTheDocument();
  });

  it('opens the diagnostic target via openProjectFile with 1-based line and column', () => {
    useLspStore.setState({
      diagnosticsByProject: {
        '/proj': { 'file:///proj/src/main.go': [diag(2, 4, 'boom')] },
      },
    });

    render(<ProblemsPanel />);
    fireEvent.click(screen.getByTestId('diagnostic-row'));

    // LSP line 2 (0-based) → 编辑器行 3（1-based）；character 4 原样透传
    expect(openProjectFile).toHaveBeenCalledWith({
      projectId: 'p1',
      filePath: '/proj/src/main.go',
      line: 3,
      column: 4,
    });
  });

  it('close button releases the bottom slot for this project', () => {
    useBottomPanelStore.setState({ ownerByProject: { [P1]: 'problems' } });

    render(<ProblemsPanel />);
    fireEvent.click(screen.getByTestId('problems-panel-close'));

    expect(slotOwner()).toBeNull();
  });

  it('close button is a no-op when another panel owns the slot', () => {
    // 另一个面板占着槽位（理论上本组件此时不会挂载，但关闭动作必须带 id 守卫）
    useBottomPanelStore.setState({ ownerByProject: { [P1]: 'debug' } });

    render(<ProblemsPanel />);
    fireEvent.click(screen.getByTestId('problems-panel-close'));

    expect(slotOwner()).toBe('debug');
  });
});
