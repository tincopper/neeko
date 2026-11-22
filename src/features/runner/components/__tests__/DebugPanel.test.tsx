import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/contexts/AppContext', () => ({
  useAppContext: () => ({ config: {} }),
}));

import { useProjectStore } from '@/shared/store/projectStore';

import DebugPanel from '../../components/DebugPanel';
import { useDebugStore } from '../../store/debugStore';
import type { ConsoleLine } from '../../types';

function line(id: string, text: string, projectId: string | null): ConsoleLine {
  return { id, kind: 'err', text, projectId } as ConsoleLine;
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
    session: sessionProjectId
      ? {
          sessionId: 's1',
          projectId: sessionProjectId as never,
          projectPath: '/proj',
          configName: 'cfg',
          status: 'stopped',
        }
      : null,
    consoleLines: lines,
    error: null,
    errorProjectId: null,
  });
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
});

describe('DebugPanel Console 页签 — 归属按项目，而非会话', () => {
  it('无会话但当前项目有行 → 渲染行（会话建立前失败的直接回归）', () => {
    seed({
      lines: [line('c1', 'interview_test.go:131:14: conversion from int to string', 'p1')],
    });
    render(<DebugPanel />);

    expect(screen.getByText(/conversion from int to string/)).toBeInTheDocument();
    expect(screen.queryByText('No debug output yet for this project')).not.toBeInTheDocument();
  });

  it('其它项目的行不渲染（不串台），显示本项目空态', () => {
    seed({ activeProjectId: 'p1', lines: [line('c1', 'B project failure', 'p2')] });
    render(<DebugPanel />);

    expect(screen.queryByText(/B project failure/)).not.toBeInTheDocument();
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();
    // 不删除别的项目的行：切回仍要能看到。
    expect(useDebugStore.getState().consoleLines).toHaveLength(1);
  });

  it('切到项目 B 再切回 A：A 的历史行仍在并被渲染（换项目零清空）', () => {
    seed({ activeProjectId: 'p1', lines: [line('c1', 'A failed', 'p1')] });
    render(<DebugPanel />);
    expect(screen.getByText('A failed')).toBeInTheDocument();

    switchActiveProject('p2');
    expect(screen.queryByText('A failed')).not.toBeInTheDocument();
    expect(screen.getByText('No debug output yet for this project')).toBeInTheDocument();

    switchActiveProject('p1');
    expect(screen.getByText('A failed')).toBeInTheDocument();
    expect(useDebugStore.getState().consoleLines.map((l) => l.text)).toEqual(['A failed']);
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
