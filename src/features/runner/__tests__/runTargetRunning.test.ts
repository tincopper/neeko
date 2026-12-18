// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import type { TestActionContext } from '../exec/context';
import { debugSubmissionKey } from '../exec/launch';
import type { RunTarget } from '../runTarget';
import { isRunTargetRunning, runningSignatureForFile } from '../runTargetRunning';
import { useDebugStore } from '../store/debugStore';
import { useTestResultsStore } from '../store/testResults';

const P1 = 'p1' as ProjectId;
const FILE = 'src/lib.rs';
const CTX: TestActionContext = { projectId: P1, filePath: FILE, projectPath: '/proj' };

const testTarget: RunTarget = {
  kind: 'test',
  testCase: { name: 'parse_simple', line: 2, lang: 'rust' },
};
const otherTarget: RunTarget = {
  kind: 'test',
  testCase: { name: 'other', line: 5, lang: 'rust' },
};

beforeEach(() => {
  useDebugStore.setState({
    sessionsById: {},
    selectedSessionIdByProject: {},
    launchingProjects: {},
    earlyTerminalSessionIds: {},
  });
  useTestResultsStore.setState({ files: {}, versions: {} });
});

describe('isRunTargetRunning', () => {
  it('debug：同 submissionKey 的 live 会话在跑 → true，终态后 → false', () => {
    const key = debugSubmissionKey(testTarget, CTX);
    useDebugStore.getState().registerSession(
      {
        sessionId: 'dbg-1',
        projectId: P1,
        projectPath: '/proj',
        configName: 'Debug test: parse_simple',
        status: 'running',
      },
      true,
      null,
      'beginFlow',
      key,
    );

    expect(isRunTargetRunning(P1, FILE, testTarget)).toBe(true);
    expect(isRunTargetRunning(P1, FILE, otherTarget)).toBe(false);

    useDebugStore.setState((s) => ({
      sessionsById: {
        ...s.sessionsById,
        'dbg-1': {
          ...s.sessionsById['dbg-1'],
          info: { ...s.sessionsById['dbg-1'].info, status: 'terminated' },
        },
      },
    }));
    expect(isRunTargetRunning(P1, FILE, testTarget)).toBe(false);
  });

  it('run：beginRun 给定单跑目标时只有该用例 running（兄弟用例不误伤），未给定回落文件级', () => {
    useTestResultsStore.getState().beginRun(P1, FILE, 'parse_simple');
    expect(isRunTargetRunning(P1, FILE, testTarget)).toBe(true);
    expect(isRunTargetRunning(P1, FILE, otherTarget)).toBe(false);

    useTestResultsStore.getState().beginRun(P1, FILE);
    expect(isRunTargetRunning(P1, FILE, otherTarget)).toBe(true);
  });

  it('run：testResults 中该用例 running → true；main 目标不受 testResults 影响', () => {
    useTestResultsStore.getState().beginRun(P1, FILE);
    expect(isRunTargetRunning(P1, FILE, testTarget)).toBe(true);

    useTestResultsStore
      .getState()
      .applyResults(P1, FILE, [{ caseName: 'parse_simple', status: 'passed' }]);
    expect(isRunTargetRunning(P1, FILE, testTarget)).toBe(false);

    useTestResultsStore.getState().beginRun(P1, FILE);
    const mainTarget: RunTarget = { kind: 'main', entry: { line: 1, language: 'rust' } };
    expect(isRunTargetRunning(P1, FILE, mainTarget)).toBe(false);
  });
});

describe('runningSignatureForFile', () => {
  it('debug 会话启停与 testResults 版本变化都改变签名，无关文件不变', () => {
    const before = runningSignatureForFile(P1, FILE);
    expect(runningSignatureForFile(P1, FILE)).toBe(before);

    const key = debugSubmissionKey(testTarget, CTX);
    useDebugStore.getState().registerSession(
      {
        sessionId: 'dbg-1',
        projectId: P1,
        projectPath: '/proj',
        configName: 'Debug test: parse_simple',
        status: 'running',
      },
      true,
      null,
      'beginFlow',
      key,
    );
    const during = runningSignatureForFile(P1, FILE);
    expect(during).not.toBe(before);

    // console 行推送不改变 live 键集合：签名稳定（输出洪流不触发 gutter 重建）。
    useDebugStore.getState().pushSessionConsole('dbg-1', 'out', 'hello');
    useDebugStore.getState().pushSessionConsole('dbg-1', 'out', 'world');
    expect(runningSignatureForFile(P1, FILE)).toBe(during);

    // 别的文件的 live 会话不改变本文件签名（按提交键的文件段收窄）。
    useDebugStore.getState().registerSession(
      {
        sessionId: 'dbg-other',
        projectId: P1,
        projectPath: '/proj',
        configName: 'Debug test: other.TestX',
        status: 'running',
      },
      false,
      null,
      'beginFlow',
      'p1|test|go|src/other.rs|TestX',
    );
    expect(runningSignatureForFile(P1, FILE)).toBe(during);

    useTestResultsStore.getState().beginRun(P1, 'src/other.rs');
    expect(runningSignatureForFile(P1, FILE)).toBe(during);

    useTestResultsStore.getState().beginRun(P1, FILE);
    expect(runningSignatureForFile(P1, FILE)).not.toBe(during);
  });
});
