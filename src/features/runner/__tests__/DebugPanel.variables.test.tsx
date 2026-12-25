import { render, screen, fireEvent, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({ config: {} }),
}));

import { useProjectStore } from '@/shared/store/projectStore';
import { flushMicrotasks } from '@/testing/async';

import DebugPanel from '../components/DebugPanel';
import { useDebugStore } from '../store/debugStore';
import type { VariableDto } from '../types';

const child: VariableDto = {
  name: 'fetched_at',
  value: '2026-09-04',
  type: null,
  variablesReference: 0,
};
const root: VariableDto = {
  name: 'm',
  value: '{fetched_at:...}',
  type: 'map[string]string',
  variablesReference: 100,
};

function seed(overrides: Record<string, unknown> = {}) {
  useProjectStore.setState({
    activeProjectId: 'p1',
    activeProject: { id: 'p1' } as never,
  });
  const {
    session: sessionOverride,
    error: _error,
    errorProjectId: _errorProjectId,
    ...recordOverrides
  } = overrides;
  useDebugStore.setState({
    panelOpen: true,
    panelTab: 'session',
    sessionsById: {},
    selectedSessionIdByProject: {},
    projectDiagnostics: {},
    projectErrors: {},
  });
  if (sessionOverride !== null) {
    const info = {
      sessionId: 's1',
      projectId: (sessionOverride as { projectId?: string } | undefined)?.projectId ?? 'p1',
      projectPath:
        (sessionOverride as { projectPath?: string } | undefined)?.projectPath ?? '/proj',
      configName: (sessionOverride as { configName?: string } | undefined)?.configName ?? 'cfg',
      status:
        (
          sessionOverride as
            | { status?: 'starting' | 'running' | 'stopped' | 'terminated' | 'ended' }
            | undefined
        )?.status ?? 'stopped',
    } as const;
    const record = useDebugStore.getState().registerSession(info);
    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        [info.sessionId]: {
          ...record,
          variables: [root],
          ...recordOverrides,
        },
      },
    });
  }

  // 横幅的结构化来源是 `projectErrors`（不是从诊断日志反推）。
  if (_error && _errorProjectId) {
    useDebugStore.setState({ projectErrors: { [_errorProjectId]: _error as string } });
  }
}

beforeEach(() => {
  seed();
});

describe('DebugPanel variables tree', () => {
  it('should_render_chevron_for_expandable_variable_and_plain_indent_for_leaf', () => {
    render(<DebugPanel />);
    expect(screen.getByLabelText('Expand')).toBeInTheDocument();
    // No collapse/expand control rendered for leaf rows.
    expect(screen.queryByLabelText('Collapse')).not.toBeInTheDocument();
  });

  it('should_show_value_in_row_title_for_hover_full_value', () => {
    render(<DebugPanel />);
    expect(screen.getByTitle('{fetched_at:...}')).toBeInTheDocument();
  });

  it('should_render_children_when_reference_expanded', () => {
    seed({
      childrenByRef: { 100: [child] },
      expandedRefs: { 100: true },
    });
    render(<DebugPanel />);
    expect(screen.getByText('fetched_at')).toBeInTheDocument();
    expect(screen.getByText('2026-09-04')).toBeInTheDocument();
    expect(screen.getByLabelText('Collapse')).toBeInTheDocument();
  });

  it('should_toggle_collapse_on_chevron_click', async () => {
    seed({
      childrenByRef: { 100: [child] },
      expandedRefs: { 100: true },
    });
    render(<DebugPanel />);
    // toggleVariableExpand is async — settle via waitFor instead of act.
    fireEvent.click(screen.getByLabelText('Collapse'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByText('fetched_at')).not.toBeInTheDocument();
    expect(useDebugStore.getState().sessionsById.s1.expandedRefs[100]).toBe(false);

    fireEvent.click(screen.getByLabelText('Expand'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useDebugStore.getState().sessionsById.s1.expandedRefs[100]).toBe(true);
  });

  it('should_lazy_fetch_children_on_first_expand', async () => {
    const spy = vi.spyOn(useDebugStore.getState(), 'toggleVariableExpand');
    render(<DebugPanel />);
    fireEvent.click(screen.getByLabelText('Expand'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(spy).toHaveBeenCalledWith(100, 's1');
    spy.mockRestore();
  });

  it('should_render_loading_row_while_fetching_children', () => {
    seed({
      expandedRefs: { 100: true },
      loadingRefs: { 100: true },
    });
    render(<DebugPanel />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });

  it('should_render_error_row_when_expansion_failed', () => {
    seed({
      expandedRefs: { 100: true },
      varErrors: { 100: 'stale ref' },
    });
    render(<DebugPanel />);
    expect(screen.getByText('stale ref')).toBeInTheDocument();
  });
});

describe('DebugPanel — 跨项目会话屏蔽（#14）', () => {
  it('activeProject 与 session.projectId 不同时不渲染会话内容（选 A 项目不显示 B 项目输出）', () => {
    seed({
      session: {
        sessionId: 's1',
        projectId: 'p2',
        projectPath: '/other',
        configName: 'other-cfg',
        status: 'stopped',
      },
    });
    render(<DebugPanel />);
    // B 项目的变量树 / 配置名 / 帧内容被整体屏蔽
    expect(screen.queryByText('{fetched_at:...}')).not.toBeInTheDocument();
    expect(screen.queryByText('other-cfg')).not.toBeInTheDocument();
    expect(screen.getByText(/Start debugging to inspect frames/)).toBeInTheDocument();
  });

  it('session 属于当前项目时正常渲染变量树', () => {
    seed();
    render(<DebugPanel />);
    expect(screen.getByTitle('{fetched_at:...}')).toBeInTheDocument();
    expect(screen.queryByText(/Start debugging to inspect frames/)).not.toBeInTheDocument();
  });

  it('error 属于其他项目时不显示错误横幅', () => {
    seed({
      session: null,
      error: 'Debug adapter for type "go" not found',
      errorProjectId: 'p2',
    });
    render(<DebugPanel />);
    expect(screen.queryByText(/Debug adapter for type/)).not.toBeInTheDocument();
  });

  it('error 属于当前项目时显示错误横幅', () => {
    seed({
      session: null,
      error: 'Debug adapter for type "go" not found',
      errorProjectId: 'p1',
    });
    render(<DebugPanel />);
    expect(screen.getByText(/Debug adapter for type/)).toBeInTheDocument();
  });
});
