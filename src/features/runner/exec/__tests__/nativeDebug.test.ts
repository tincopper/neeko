// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { RunTarget } from '../../runTarget';
import { useDebugStore } from '../../store/debugStore';
import type { TestActionContext } from '../context';
import { runNativeDebug, type NativeDebugHooks } from '../nativeDebug';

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

/** 只实现编排会用到的三个 hook；构建结果由用例注入。 */
function hooks(build: NativeDebugHooks['build']): NativeDebugHooks {
  return {
    build,
    parse: () => ({ ok: true, path: '/tmp/bin' }),
    launchConfig: () => ({
      name: 'Debug test',
      type: 'go',
      request: 'launch',
      program: '/tmp/bin',
      cwd: '/repo',
      mode: 'exec',
      args: [],
      stopOnEntry: false,
    }),
  };
}

const slotOwner = (projectId: ProjectId) =>
  selectBottomPanelOwner(useBottomPanelStore.getState(), projectId);

const diagnostics = () => useDebugStore.getState().projectDiagnostics.p1 ?? [];
const errorLines = () =>
  diagnostics()
    .filter((line) => line.kind === 'err')
    .map((line) => line.text);

beforeEach(() => {
  useDebugStore.setState({
    projectDiagnostics: {},
    projectErrors: {},
    pendingLaunchLinesByProject: {},
    buildProgressByProject: {},
    launchingProjects: {},
    sessionsById: {},
    selectedSessionIdByProject: {},
    earlyTerminalSessionIds: {},
    panelTab: 'session',
  });
  useBottomPanelStore.setState({ ownerByProject: {} });
  useNotificationStore.setState({ notifications: [], unreadCount: 0 });
});

describe('runNativeDebug — 构建失败的证据必须落进面板', () => {
  it('构建 exit≠0：stderr 原文进 console，面板横幅与通知同源', async () => {
    await runNativeDebug(
      hooks(async () => ({
        exitCode: 1,
        stdout: '',
        stderr:
          '# go-demo/interview\ninterview/interview_test.go:131:14: conversion from int to string yields a string of one rune, not a string of digits',
      })),
      target,
      ctx,
    );

    const s = useDebugStore.getState();
    // 构建开始时的 sys 行保留在缓冲里；失败证据是随后的 err 行（尾部 = stderr 原文）。
    expect(errorLines()).toEqual([
      '# go-demo/interview',
      'interview/interview_test.go:131:14: conversion from int to string yields a string of one rune, not a string of digits',
    ]);
    expect(diagnostics().every((line) => line.projectId === P1)).toBe(true);
    expect(s.projectErrors.p1).toContain('Build failed; debug not started');
    expect(slotOwner(P1)).toBe('debug');
    expect(s.panelTab).toBe('console');
    expect(useNotificationStore.getState().notifications[0].message).toContain('Build failed');
  });

  it('产物缺失：报错且不启动 DAP', async () => {
    const start = vi.spyOn(useDebugStore.getState(), 'startWithConfig').mockResolvedValue(null);
    await runNativeDebug(
      {
        ...hooks(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
        parse: () => ({ ok: false, error: 'binary_not_found' }),
      },
      target,
      ctx,
    );

    expect(useDebugStore.getState().projectErrors.p1).toContain('No unique test binary');
    expect(useDebugStore.getState().panelTab).toBe('console');
    expect(start).not.toHaveBeenCalled();
    start.mockRestore();
  });

  it('产物歧义：报错且不启动 DAP', async () => {
    const start = vi.spyOn(useDebugStore.getState(), 'startWithConfig').mockResolvedValue(null);
    await runNativeDebug(
      {
        ...hooks(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
        parse: () => ({ ok: false, error: 'binary_ambiguous' }),
      },
      target,
      ctx,
    );

    expect(useDebugStore.getState().projectErrors.p1).toContain('Multiple test binaries');
    expect(start).not.toHaveBeenCalled();
    start.mockRestore();
  });

  it('构建成功且产物唯一：只启动一次 DAP', async () => {
    const start = vi.spyOn(useDebugStore.getState(), 'startWithConfig').mockResolvedValue(null);
    await runNativeDebug(
      hooks(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
      target,
      ctx,
    );

    expect(start).toHaveBeenCalledTimes(1);
    start.mockRestore();
  });

  it('构建无法启动（抛错）：错误进 console，不只弹通知', async () => {
    await runNativeDebug(
      hooks(async () => {
        throw new Error('Headless build failed: go not found');
      }),
      target,
      ctx,
    );

    expect(errorLines()).toEqual(['Headless build failed: go not found']);
    expect(useDebugStore.getState().projectErrors.p1).toContain('Headless build failed');
    expect(useDebugStore.getState().panelTab).toBe('console');
  });
});

describe('runNativeDebug — 构建进度与互斥', () => {
  it('exposes build progress while building and blocks re-entry for the same project', async () => {
    let release!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
    const pending = new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      release = resolve;
    });
    const build = vi.fn(() => pending);
    const start = vi.spyOn(useDebugStore.getState(), 'startWithConfig').mockResolvedValue(null);

    const first = runNativeDebug(hooks(build), target, ctx);
    const state = useDebugStore.getState();
    expect(state.buildProgressByProject[P1]?.label).toContain('Building test binary');
    expect(slotOwner(P1)).toBe('debug');
    expect(state.panelTab).toBe('console');

    const second = runNativeDebug(hooks(build), target, ctx);
    await Promise.resolve();
    expect(build).toHaveBeenCalledTimes(1);

    release({ exitCode: 1, stdout: '', stderr: 'compile error' });
    await Promise.all([first, second]);

    expect(useDebugStore.getState().buildProgressByProject[P1]).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    start.mockRestore();
  });

  it('keeps build log and passes reset:false when launching the DAP session', async () => {
    const start = vi.spyOn(useDebugStore.getState(), 'startWithConfig').mockResolvedValue(null);

    await runNativeDebug(
      hooks(async () => ({ exitCode: 0, stdout: '', stderr: '' })),
      target,
      ctx,
    );

    expect(start).toHaveBeenCalledWith(
      P1,
      expect.objectContaining({ name: 'Debug test' }),
      expect.objectContaining({ reset: false, originSource: ctx.filePath }),
    );
    expect(diagnostics().map((line) => line.text)).toContain('Building test binary…');
    start.mockRestore();
  });

  it('rebuilds and relaunches with the latest artifact on rerun', async () => {
    let artifact = '/tmp/bin-1';
    const build = vi.fn(async () => {
      const current = artifact;
      artifact = '/tmp/bin-2';
      return { exitCode: 0, stdout: '', stderr: '', programPath: current };
    });
    const start = vi.spyOn(useDebugStore.getState(), 'startWithConfig').mockResolvedValue({
      sessionId: 's1',
      projectId: P1,
      projectPath: '/repo',
      configName: 'Debug test',
      status: 'running',
    });
    const setLastLaunch = vi.spyOn(useDebugStore.getState(), 'setLastLaunch');
    const nativeHooks: NativeDebugHooks = {
      build,
      parse: (_target, buildResult) => ({ ok: true, path: buildResult.programPath! }),
      launchConfig: (_target, program) => ({
        name: 'Debug test',
        type: 'go',
        request: 'launch',
        program,
        cwd: '/repo',
        mode: 'exec',
        args: [],
        stopOnEntry: false,
      }),
    };

    useDebugStore.getState().registerSession({
      sessionId: 's1',
      projectId: P1,
      projectPath: '/repo',
      configName: 'Debug test',
      status: 'running',
    });
    await runNativeDebug(nativeHooks, target, ctx);
    const intent = setLastLaunch.mock.calls.at(-1)?.[0];
    expect(intent?.recipe.kind).toBe('native');
    expect(build).toHaveBeenCalledTimes(1);

    expect(intent?.recipe).toMatchObject({
      kind: 'native',
      request: expect.objectContaining({ projectId: P1, filePath: ctx.filePath }),
    });
    start.mockRestore();
    setLastLaunch.mockRestore();
  });

  it('waits for the live same-target session to end before building', async () => {
    useDebugStore.getState().registerSession(
      {
        sessionId: 'live-1',
        projectId: P1,
        projectPath: '/repo',
        configName: 'Debug test: Test1',
        status: 'running',
      },
      true,
      null,
      'beginFlow',
      'target-key',
    );
    const build = vi.fn(async () => ({ exitCode: 1, stdout: '', stderr: 'compile error' }));

    const pending = runNativeDebug(hooks(build), target, ctx, 'target-key');
    await Promise.resolve();
    await Promise.resolve();
    // 同目标会话仍在运行：先等待，不构建、不落诊断。
    expect(build).not.toHaveBeenCalled();
    expect(diagnostics()).toEqual([]);

    await useDebugStore.getState().stop('live-1');
    await pending;

    expect(build).toHaveBeenCalledTimes(1);
  });

  it('clears progress even when build cannot start', async () => {
    await runNativeDebug(
      hooks(async () => {
        throw new Error('Headless build failed: go not found');
      }),
      target,
      ctx,
    );

    expect(useDebugStore.getState().buildProgressByProject[P1]).toBeUndefined();
  });
});
