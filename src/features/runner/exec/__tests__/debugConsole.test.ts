// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useDebugStore } from '../../store/debugStore';
import { failDebugSession, MAX_BUILD_LOG_TAIL_LINES } from '../debugConsole';

const P1 = 'p1' as ProjectId;
const P2 = 'p2' as ProjectId;

const diagnostics = (projectId: ProjectId) =>
  (useDebugStore.getState().projectDiagnostics[projectId] ?? []).map((line) => line.text);

/** 底部槽位占用者（生产同一 selector）。 */
const slotOwner = (projectId: ProjectId) =>
  selectBottomPanelOwner(useBottomPanelStore.getState(), projectId);

beforeEach(() => {
  useDebugStore.setState({
    projectDiagnostics: {},
    projectErrors: {},
    pendingLaunchLinesByProject: {},
    panelTab: 'session',
  });
  useBottomPanelStore.setState({ ownerByProject: {} });
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
});

describe('failDebugSession — 会话建立前失败的唯一出口', () => {
  it('一次调用完成归属 + 推证据 + 面板 error/自动聚焦 + 通知', () => {
    failDebugSession({
      projectId: P1,
      message: 'Build failed; debug not started',
      detail: {
        stdout: 'compiling…',
        stderr: 'interview_test.go:131:14: conversion from int to string',
      },
    });

    const s = useDebugStore.getState();
    expect(diagnostics(P1)).toEqual([
      'compiling…',
      'interview_test.go:131:14: conversion from int to string',
    ]);
    expect(s.projectErrors[P1]).toBe('Build failed; debug not started');
    expect(slotOwner(P1)).toBe('debug');
    expect(s.panelTab).toBe('console');

    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toBe('Build failed; debug not started');
  });

  it('省略 detail 时以 message 作为证据（Java 前置阻断只有一句可读原因）', () => {
    failDebugSession({ projectId: P1, message: 'Artifact is stale; debug blocked' });

    expect(diagnostics(P1)).toEqual(['Artifact is stale; debug blocked']);
  });

  it('detail 为 [] 时不产生空行（但仍置横幅与通知）', () => {
    failDebugSession({ projectId: P1, message: 'blocked', detail: [] });

    expect(diagnostics(P1)).toEqual([]);
    expect(useDebugStore.getState().projectErrors[P1]).toBe('blocked');
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it('detail 超过上限时只保留尾部（与 MAX_BUILD_LOG_TAIL_LINES 同源）', () => {
    const lines = Array.from({ length: MAX_BUILD_LOG_TAIL_LINES + 10 }, (_, i) => `line-${i + 1}`);
    failDebugSession({ projectId: P1, message: 'failed', detail: lines });

    const texts = diagnostics(P1);
    expect(texts).toHaveLength(MAX_BUILD_LOG_TAIL_LINES);
    expect(texts[0]).toBe('line-11');
    expect(texts[texts.length - 1]).toBe(`line-${MAX_BUILD_LOG_TAIL_LINES + 10}`);
  });

  /**
   * 回归：归属不再由全局单槽推断。
   *
   * 此前 `claimConsole(p2)` 会把「当前项目」改成 p2，之后为 p1 推的失败证据会写进
   * p2 的 bucket（用户看到别人的构建错误）。现在归属由每次调用的 projectId 显式给出。
   */
  it('并发启动另一项目不改变本次失败证据的归属', () => {
    useDebugStore.getState().beginLaunch(P2);
    useDebugStore.getState().pushConsoleFor(P2, 'sys', 'p2: building…');
    failDebugSession({ projectId: P1, message: 'boom', detail: ['detail'] });

    expect(diagnostics(P2)).toEqual(['p2: building…']);
    expect(diagnostics(P1)).toEqual(['detail']);
    expect(useDebugStore.getState().projectErrors[P1]).toBe('boom');
    expect(useDebugStore.getState().projectErrors[P2]).toBeUndefined();
  });
});
