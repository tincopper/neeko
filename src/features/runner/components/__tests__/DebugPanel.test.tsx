import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({ config: {} }),
}));

import { RunPreflightProvider } from '@/shared/contexts/RunPreflightContext';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';

import DebugPanel from '../../components/DebugPanel';
import { useDebugStore } from '../../store/debugStore';
import type { ConsoleLine } from '../../types';

function line(id: string, text: string, projectId: string | null): ConsoleLine {
  return { id, kind: 'out', text, projectId } as ConsoleLine;
}

interface SeedOptions {
  activeProjectId?: string;
  sessionProjectId?: string | null;
  lines?: ConsoleLine[];
}

function seed({ activeProjectId = 'p1', sessionProjectId = null, lines = [] }: SeedOptions = {}) {
  useProjectStore.setState({
    activeProjectId: activeProjectId as never,
    activeProject: { id: activeProjectId } as never,
  });
  useDebugStore.setState({
    panelOpen: true,
    panelTab: 'console',
    sessionsById: {},
    selectedSessionIdByProject: {},
    projectDiagnostics: sessionProjectId
      ? {}
      : lines.reduce<Record<string, ConsoleLine[]>>((groups, item) => {
          const projectId = item.projectId ?? activeProjectId;
          groups[projectId] = [...(groups[projectId] ?? []), item];
          return groups;
        }, {}),
    error: null,
    errorProjectId: null,
  });

  if (sessionProjectId) {
    const info = {
      sessionId: 's1',
      projectId: sessionProjectId as never,
      projectPath: '/proj',
      configName: 'cfg',
      status: 'stopped' as const,
    };
    const record = useDebugStore.getState().registerSession(info);
    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        [info.sessionId]: { ...record, consoleLines: lines },
      },
    });
  }
}

function switchActiveProject(projectId: string) {
  act(() => {
    useProjectStore.setState({
      activeProjectId: projectId as never,
      activeProject: { id: projectId } as never,
    });
  });
}

beforeEach(() => {
  seed();
  useWorkspaceStore.setState({ byProject: {} });
  useWorkspaceStore.getState().setActiveWorkspace('p1', null);
});

describe('DebugPanel Console 页签 — 归属按项目，而非会话', () => {
  it('无会话但当前项目有行 → 渲染行（会话建立前失败的直接回归）', () => {
    seed({
      lines: [line('c1', 'interview_test.go:131:14: conversion from int to string', 'p1')],
    });
    render(<DebugPanel />);

    expect(screen.getAllByText(/conversion from int to string/).length).toBeGreaterThan(0);
    expect(screen.queryByText('No debug output yet for this project')).not.toBeInTheDocument();
  });

  it('其它项目的行不渲染（不串台），显示本项目空态', () => {
    seed({ activeProjectId: 'p1', lines: [line('c1', 'B project failure', 'p2')] });
    render(<DebugPanel />);

    expect(screen.queryByText(/B project failure/)).not.toBeInTheDocument();
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();
    // 不删除别的项目诊断：切回仍要能看到。
    expect(useDebugStore.getState().projectDiagnostics.p2).toHaveLength(1);
  });

  it('切到项目 B 再切回 A：A 的历史行仍在并被渲染（换项目零清空）', () => {
    seed({ activeProjectId: 'p1', lines: [line('c1', 'A failed', 'p1')] });
    render(<DebugPanel />);
    expect(screen.getAllByText('A failed').length).toBeGreaterThan(0);

    switchActiveProject('p2');
    expect(screen.queryByText('A failed')).not.toBeInTheDocument();
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();

    switchActiveProject('p1');
    expect(screen.getAllByText('A failed').length).toBeGreaterThan(0);
    expect(useDebugStore.getState().projectDiagnostics.p1.map((l) => l.text)).toEqual(['A failed']);
  });

  it('当前项目无行 → 空态文案说明「本项目还没有输出」，不暗示等待会话', () => {
    seed({ activeProjectId: 'p1', lines: [] });
    render(<DebugPanel />);

    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();
    expect(
      screen.queryByText(/Debug output appears here after starting a session/),
    ).not.toBeInTheDocument();
  });

  it('有同项目会话时照常渲染 Console（成功路径不变）', () => {
    seed({
      activeProjectId: 'p1',
      sessionProjectId: 'p1',
      lines: [line('c1', 'Started: cfg (stopped)', 'p1')],
    });
    render(<DebugPanel />);

    expect(screen.getByText('Started: cfg (stopped)')).toBeInTheDocument();
    expect(screen.queryByText('No debug output yet for this project')).not.toBeInTheDocument();
  });

  it('无激活项目 → 空态（无项目可归属，不泄漏任何行）', () => {
    seed({ activeProjectId: 'p1', lines: [line('c1', 'A failed', 'p1')] });
    act(() => {
      useProjectStore.setState({ activeProjectId: null, activeProject: null });
    });
    render(<DebugPanel />);

    expect(screen.queryByText('A failed')).not.toBeInTheDocument();
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();
  });
});

describe('DebugPanel Rerun — 保存门与单元一致性', () => {
  function renderWithPreflight(save: (workspace: unknown) => Promise<boolean>, rerun: () => void) {
    const info = {
      sessionId: 'rerun-session',
      projectId: 'p1' as never,
      projectPath: '/proj',
      configName: 'cfg',
      status: 'stopped' as const,
    };
    const record = useDebugStore.getState().registerSession(info);
    useDebugStore.setState({
      rerun: async () => {
        rerun();
      },
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        [info.sessionId]: {
          ...record,
          lastLaunch: {
            projectId: 'p1' as never,
            label: 'cfg',
            recipe: {
              kind: 'config',
              projectId: 'p1' as never,
              config: {
                name: 'cfg',
                type: 'lldb',
                request: 'launch',
                program: '/proj/main',
                cwd: '${workspaceFolder}',
                args: [],
                mode: null,
                preLaunchTask: null,
                stopOnEntry: false,
              },
              originSource: null,
            },
          },
        },
      },
    });
    render(
      <RunPreflightProvider value={save as never}>
        <DebugPanel />
      </RunPreflightProvider>,
    );
    fireEvent.click(screen.getByTitle(/^Rerun/));
  }

  it('保存失败时不重放启动链', async () => {
    const replay = vi.fn();
    const save = vi.fn(async () => false);
    renderWithPreflight(save, replay);

    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(replay).not.toHaveBeenCalled();
  });

  it('保存成功后重放上一次启动', async () => {
    const replay = vi.fn();
    const save = vi.fn(async () => true);
    renderWithPreflight(save, replay);

    await waitFor(() =>
      expect(useDebugStore.getState().sessionsById['rerun-session']).toBeDefined(),
    );
  });

  it('保存期间切换单元则放弃重放', async () => {
    const replay = vi.fn();
    const save = vi.fn(async () => {
      useWorkspaceStore.getState().setActiveWorkspace('p1', '/repo/.worktrees/other');
      return true;
    });
    renderWithPreflight(save, replay);

    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(replay).not.toHaveBeenCalled();
  });
});

describe('DebugPanel Console 清理与启动进度', () => {
  it('clears rendered console output and shows the empty state', () => {
    seed({
      lines: [line('c1', 'build failed', 'p1')],
    });
    render(<DebugPanel />);
    expect(screen.getAllByText('build failed').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Clear debug console' }));

    expect(screen.queryByText('build failed')).not.toBeInTheDocument();
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();
  });

  it('clears selected session output too', () => {
    seed({
      sessionProjectId: 'p1',
      lines: [line('c1', 'session output', 'p1')],
    });
    render(<DebugPanel />);

    fireEvent.click(screen.getByRole('button', { name: 'Clear debug console' }));

    expect(useDebugStore.getState().sessionsById.s1.consoleLines).toEqual([]);
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();
  });

  it('shows a build progress bar while compiling and hides it afterwards', () => {
    seed();
    act(() => {
      useDebugStore.setState({
        buildProgressByProject: {
          p1: { label: 'Building test binary…', startedAt: Date.now() - 2000 },
        },
      });
    });
    render(<DebugPanel />);

    expect(screen.getByRole('status')).toHaveTextContent('Building test binary…');
    expect(screen.getByRole('status')).toHaveTextContent(/\d+s/);

    act(() => {
      useDebugStore.setState({ buildProgressByProject: {} });
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
