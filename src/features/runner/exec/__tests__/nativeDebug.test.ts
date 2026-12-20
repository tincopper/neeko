// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type * as DebugApi from '../../api/debugApi';
import type { DebugAttemptDto } from '../../debug/operationContracts';
import type { RunTarget } from '../../runTarget';
import { useDebugStore } from '../../store/debugStore';
import type { TestActionContext } from '../context';
import { runNativeDebug } from '../nativeDebug';

const debugStart = vi.hoisted(() => vi.fn());

vi.mock('../../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  debugStart,
}));

const P1 = 'p1' as ProjectId;

const ctx: TestActionContext = {
  projectId: P1,
  filePath: '/repo/interview/interview_test.go',
  projectPath: '/repo',
};

const target: RunTarget = {
  kind: 'test',
  testCase: { name: 'Test1', line: 10, lang: 'go' },
};

const diagnostics = () => useDebugStore.getState().projectDiagnostics.p1 ?? [];
const errorLines = () =>
  diagnostics()
    .filter((line) => line.kind === 'err')
    .map((line) => line.text);

function attemptOf(
  request: { requestId: string; projectId: string },
  patch: Partial<DebugAttemptDto> = {},
): DebugAttemptDto {
  return {
    attemptId: 'a1',
    requestId: request.requestId,
    projectId: request.projectId,
    seq: 1,
    revision: 1,
    cause: 'initial',
    state: 'requested',
    artifact: null,
    sessionId: null,
    error: null,
    ...patch,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  debugStart.mockImplementation(async (request: { requestId: string; projectId: string }) => ({
    attemptId: 'a1',
    requestId: request.requestId,
    projectId: request.projectId,
    seq: 1,
    revision: 1,
  }));
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    attemptsById: {},
    pendingAttemptByRequest: {},
    pendingOperationsByRequest: {},
    projectDiagnostics: {},
    projectErrors: {},
    pendingLaunchLinesByProject: {},
    buildProgressByProject: {},
    earlyTerminalSessionIds: {},
    panelTab: 'session',
  });
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
});

describe('runNativeDebug — submits a backend debug operation', () => {
  it('submits the semantic native request without a resolved program', async () => {
    await runNativeDebug('Debug test: interview.Test1', target, ctx, 'p1|test|go|file|Test1');

    expect(debugStart).toHaveBeenCalledTimes(1);
    const request = debugStart.mock.calls[0][0];
    expect(request).toMatchObject({
      projectId: P1,
      worktreePath: null,
      originSource: ctx.filePath,
      submissionKey: 'p1|test|go|file|Test1',
      label: 'Debug test: interview.Test1',
      target: {
        kind: 'native',
        language: 'go',
        targetKind: 'test',
        sourceFile: ctx.filePath,
        selector: 'Test1',
        variant: null,
      },
    });
    expect(request).not.toHaveProperty('program');

    const state = useDebugStore.getState();
    expect(state.buildProgressByProject.p1?.label).toBe('Building test binary…');
    expect(state.launchingProjects.p1).toBe(true);
    expect(state.pendingOperationsByRequest[request.requestId]).toMatchObject({
      attemptId: 'a1',
      kind: 'native-test',
      label: 'Debug test: interview.Test1',
    });
    expect(diagnostics().map((line) => line.text)).toContain('Building test binary…');
  });

  it('uses the main build label and main target kind', async () => {
    await runNativeDebug(
      'Debug main: cmd/agent',
      { kind: 'main', entry: { line: 3, language: 'go' } },
      {
        ...ctx,
        filePath: '/repo/cmd/agent/main.go',
      },
    );

    const request = debugStart.mock.calls[0][0];
    expect(request.target).toMatchObject({
      kind: 'native',
      targetKind: 'main',
      sourceFile: '/repo/cmd/agent/main.go',
      selector: '',
    });
    expect(useDebugStore.getState().buildProgressByProject.p1?.label).toBe('Building main binary…');
  });

  it('cleans up launch state and reports admission failures', async () => {
    debugStart.mockRejectedValueOnce(new Error('ipc down'));

    await runNativeDebug('Debug test', target, ctx);

    const state = useDebugStore.getState();
    expect(state.buildProgressByProject.p1).toBeUndefined();
    expect(state.launchingProjects.p1).toBe(false);
    expect(state.pendingOperationsByRequest).toEqual({});
    expect(state.projectErrors.p1).toContain('ipc down');
    expect(errorLines()).toEqual(['ipc down']);
    expect(useNotificationStore.getState().notifications[0]?.message).toContain('ipc down');
  });

  it('ignores a second submission while the project launch guard is active', async () => {
    useDebugStore.getState().setLaunchingFor(P1, true);
    await runNativeDebug('Debug test', target, ctx);
    expect(debugStart).not.toHaveBeenCalled();
  });
});

describe('runNativeDebug — backend attempt projection', () => {
  it('binds a running attempt to its session record and launch intent', async () => {
    await runNativeDebug('Debug test: interview.Test1', target, ctx, 'target-key');
    const request = debugStart.mock.calls[0][0];
    const state = useDebugStore.getState();

    state.applyAttemptEvent(attemptOf(request, { state: 'building' }));
    expect(useDebugStore.getState().buildProgressByProject.p1).toBeDefined();
    state.applyAttemptEvent(attemptOf(request, { state: 'starting' }));
    expect(useDebugStore.getState().buildProgressByProject.p1).toBeUndefined();
    state.applyAttemptEvent(attemptOf(request, { state: 'running', sessionId: 's1' }));

    const next = useDebugStore.getState();
    const record = next.sessionsById.s1;
    expect(record.requestId).toBe(request.requestId);
    expect(record.attemptId).toBe('a1');
    expect(record.lastLaunch).toEqual({
      projectId: P1,
      label: 'Debug test: interview.Test1',
      kind: 'native-test',
    });
    expect(next.selectedSessionIdByProject.p1).toBe('s1');
    expect(next.pendingOperationsByRequest[request.requestId]).toBeUndefined();
    expect(record.consoleLines.map((line) => line.text)).toEqual(
      expect.arrayContaining(['Building test binary…', 'Starting: Debug test: interview.Test1…']),
    );
  });

  it('reports build failure evidence from the failed attempt snapshot', async () => {
    await runNativeDebug('Debug test: interview.Test1', target, ctx);
    const request = debugStart.mock.calls[0][0];
    const state = useDebugStore.getState();
    state.applyAttemptEvent(attemptOf(request, { state: 'building' }));
    state.applyAttemptEvent(
      attemptOf(request, {
        state: 'failed',
        error: {
          code: 'build_failed',
          message: 'debug build failed',
          stdoutTail: 'stdout tail',
          stderrTail: 'interview_test.go:131:14: conversion from int to string',
        },
      }),
    );

    const next = useDebugStore.getState();
    expect(next.buildProgressByProject.p1).toBeUndefined();
    expect(next.launchingProjects.p1).toBe(false);
    expect(next.projectErrors.p1).toContain('Build failed; debug not started');
    expect(errorLines()).toEqual([
      'stdout tail',
      'interview_test.go:131:14: conversion from int to string',
    ]);
    expect(useNotificationStore.getState().notifications[0]?.message).toContain('Build failed');
    expect(next.pendingOperationsByRequest[request.requestId]).toBeUndefined();
  });

  it('maps Java warming retries to an info notification without failing the project', async () => {
    await runNativeDebug('Debug test: interview.Test1', target, ctx);
    const request = debugStart.mock.calls[0][0];
    useDebugStore.getState().applyAttemptEvent(
      attemptOf(request, {
        state: 'failed',
        error: { code: 'java_backend_warming', message: 'indexing' },
      }),
    );

    expect(useDebugStore.getState().projectErrors.p1).toBeUndefined();
    const notice = useNotificationStore.getState().notifications[0];
    expect(notice?.type).toBe('info');
    expect(notice?.message).toContain('warming up');
  });
});
