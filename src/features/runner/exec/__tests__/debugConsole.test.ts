// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useDebugStore } from '../../store/debugStore';
import { failDebugSession, MAX_BUILD_LOG_TAIL_LINES } from '../debugConsole';

const P1 = 'p1' as ProjectId;
const P2 = 'p2' as ProjectId;

beforeEach(() => {
  useDebugStore.setState({
    consoleLines: [],
    consoleProjectId: null,
    error: null,
    errorProjectId: null,
    panelOpen: false,
    panelTab: 'session',
  });
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
});

describe('failDebugSession — 会话建立前失败的唯一出口', () => {
  it('一次调用完成认领 + 推证据 + 面板 error/自动聚焦 + 通知', () => {
    failDebugSession({
      projectId: P1,
      message: 'Build failed; debug not started',
      detail: {
        stdout: 'compiling…',
        stderr: 'interview_test.go:131:14: conversion from int to string',
      },
    });

    const s = useDebugStore.getState();
    expect(s.consoleProjectId).toBe(P1);
    expect(s.consoleLines.map((l) => [l.kind, l.text, l.projectId])).toEqual([
      ['err', 'compiling…', P1],
      ['err', 'interview_test.go:131:14: conversion from int to string', P1],
    ]);
    expect(s.error).toBe('Build failed; debug not started');
    expect(s.errorProjectId).toBe(P1);
    expect(s.panelOpen).toBe(true);
    expect(s.panelTab).toBe('console');

    const notifications = useNotificationStore.getState().notifications;
    expect(notifications).toHaveLength(1);
    expect(notifications[0].message).toBe('Build failed; debug not started');
  });

  it('省略 detail 时以 message 作为证据（Java 前置阻断只有一句可读原因）', () => {
    failDebugSession({ projectId: P1, message: 'Artifact is stale; debug blocked' });

    expect(useDebugStore.getState().consoleLines.map((l) => l.text)).toEqual([
      'Artifact is stale; debug blocked',
    ]);
  });

  it('detail 为 [] 时不产生空行（但仍置横幅与通知）', () => {
    failDebugSession({ projectId: P1, message: 'blocked', detail: [] });

    expect(useDebugStore.getState().consoleLines).toEqual([]);
    expect(useDebugStore.getState().error).toBe('blocked');
    expect(useNotificationStore.getState().notifications).toHaveLength(1);
  });

  it('detail 超过上限时只保留尾部（与 MAX_BUILD_LOG_TAIL_LINES 同源）', () => {
    const lines = Array.from({ length: MAX_BUILD_LOG_TAIL_LINES + 10 }, (_, i) => `line-${i + 1}`);
    failDebugSession({ projectId: P1, message: 'failed', detail: lines });

    const texts = useDebugStore.getState().consoleLines.map((l) => l.text);
    expect(texts).toHaveLength(MAX_BUILD_LOG_TAIL_LINES);
    expect(texts[0]).toBe('line-11');
    expect(texts[texts.length - 1]).toBe(`line-${MAX_BUILD_LOG_TAIL_LINES + 10}`);
  });

  it('写入盖戳到失败项目：此前认领的是别的项目也不串台', () => {
    useDebugStore.getState().claimConsole(P2);
    failDebugSession({ projectId: P1, message: 'boom', detail: ['detail'] });

    expect(useDebugStore.getState().consoleLines.map((l) => l.projectId)).toEqual([P1]);
    expect(useDebugStore.getState().consoleProjectId).toBe(P1);
  });
});
