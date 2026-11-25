import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// mock registry：注入跨 placement 的假清单，测试过滤行为本身
// （真实 registry 当前全为 bottom，用它测过滤会因「恰好没有 left 项」而假绿）。
vi.mock('../registry', () => ({
  fixedPanelRegistry: [
    {
      id: 'task-console',
      placement: 'bottom',
      Component: () => <div data-testid="task-console-panel" />,
    },
    { id: 'debug', placement: 'bottom', Component: () => <div data-testid="debug-panel" /> },
    { id: 'problems', placement: 'bottom', Component: () => <div data-testid="problems-panel" /> },
    { id: 'left-fake', placement: 'left', Component: () => <div data-testid="left-fake-panel" /> },
  ],
}));

// 项目身份与槽位都用真实 store（不 mock）：本组用例的核心语义就是「槽位按项目记忆」，
// mock 掉项目层会让「切项目不继承」这条断言失去判别力。
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';

import PanelHost from '../PanelHost';

const P1 = createProject({ id: 'p1' as ProjectId, path: '/proj/one' });
const P2 = createProject({ id: 'p2' as ProjectId, path: '/proj/two' });

function setActiveProject(project: typeof P1 | null) {
  useProjectStore.setState({
    projects: project ? [P1, P2] : [],
    activeProjectId: project?.id ?? null,
    activeProject: project,
  });
}

describe('PanelHost placement 过滤', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ ownerByProject: {} });
    setActiveProject(P1);
  });

  it('bottom 只渲染 bottom 面板，不渲染其他 placement', () => {
    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'task-console');
    });
    render(<PanelHost placement="bottom" />);
    expect(screen.getByTestId('task-console-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('left-fake-panel')).not.toBeInTheDocument();
  });

  it('left 只渲染 left 面板', () => {
    render(<PanelHost placement="left" />);
    expect(screen.getByTestId('left-fake-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('task-console-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('debug-panel')).not.toBeInTheDocument();
  });

  it('无对应 placement 的面板时渲染 null', () => {
    const { container } = render(<PanelHost placement="right" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('PanelHost 底部单槽互斥', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ ownerByProject: {} });
    setActiveProject(P1);
  });

  it('底部同时只挂载一个面板：打开 problems 后 console 让位', () => {
    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'task-console');
    });
    const { rerender } = render(<PanelHost placement="bottom" />);
    expect(screen.getByTestId('task-console-panel')).toBeInTheDocument();

    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'problems');
    });
    rerender(<PanelHost placement="bottom" />);
    // 两半都必须断言：接管者出现 + 原占用者消失。
    // 只断言「console 消失」会被「owner=problems 时什么都不渲染」的退化实现骗过。
    expect(screen.getByTestId('problems-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('task-console-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('debug-panel')).not.toBeInTheDocument();
  });

  it('无项目时底部为空（即使别的项目占着槽位）', () => {
    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'task-console');
    });
    setActiveProject(null);
    const { container } = render(<PanelHost placement="bottom" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('切到从未打开过面板的项目 → 底部为空；切回原项目 → 恢复', () => {
    act(() => {
      useBottomPanelStore.getState().openPanel(P1.id, 'debug');
    });
    const { rerender } = render(<PanelHost placement="bottom" />);
    expect(screen.getByTestId('debug-panel')).toBeInTheDocument();

    act(() => {
      setActiveProject(P2);
    });
    rerender(<PanelHost placement="bottom" />);
    expect(screen.queryByTestId('debug-panel')).not.toBeInTheDocument();

    act(() => {
      setActiveProject(P1);
    });
    rerender(<PanelHost placement="bottom" />);
    expect(screen.getByTestId('debug-panel')).toBeInTheDocument();
  });
});
