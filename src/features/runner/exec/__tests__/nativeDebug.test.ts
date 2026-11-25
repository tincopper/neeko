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
