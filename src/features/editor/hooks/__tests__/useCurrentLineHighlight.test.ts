import type { EditorView } from '@codemirror/view';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDebugStore } from '@/features/runner/store/debugStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { DapSessionInfo } from '@/shared/types';

const applyDebugCurrentLine = vi.hoisted(() => vi.fn());

vi.mock('../useBreakpointGutter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../useBreakpointGutter')>()),
  applyDebugCurrentLine,
}));

import { useCurrentLineHighlight } from '../useCurrentLineHighlight';

/** 极简 view：本文件只验证「黄线装饰收到哪一行」（装饰真实效果由 gutter 侧测）。 */
const fakeView = { dispatch: vi.fn() } as unknown as EditorView;
const viewRef = { current: fakeView };

function sessionWith(status: string): DapSessionInfo {
  return {
    sessionId: 's1',
    projectId: 'p1',
    projectPath: '/p',
    configName: 'cfg',
    status,
  };
}

/** 播种选中 session 的 record（停点位置/序号都在 session 上）。 */
function seedSession(
  status: string,
  location: { identity: string; line: number; column: number } | null = null,
  seq = 0,
): string {
  useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
  const record = useDebugStore.getState().registerSession(sessionWith(status));
  useDebugStore.setState({
    sessionsById: {
      ...useDebugStore.getState().sessionsById,
      [record.info.sessionId]: { ...record, location, locationSeq: seq },
    },
  });
  return record.info.sessionId;
}

function render(epoch = 0) {
  return renderHook(({ e }: { e: number }) => useCurrentLineHighlight('a.ts', viewRef, e), {
    initialProps: { e: epoch },
  });
}

beforeEach(() => {
  applyDebugCurrentLine.mockClear();
  useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
  useProjectStore.setState({ activeProjectId: 'p1', activeProject: { id: 'p1' } as never });
});

describe('useCurrentLineHighlight — 黄线（停点标记；光标释放已归 useDebugStopReveal）', () => {
  it('停点落在本文件 → 标记停止行；停点移到别的文件 → 清除标记', () => {
    const sessionId = seedSession('stopped', { identity: 'a.ts', line: 2, column: 0 }, 1);
    const { rerender } = render();

    expect(applyDebugCurrentLine).toHaveBeenLastCalledWith(fakeView, 2);

    useDebugStore.setState({
      sessionsById: {
        ...useDebugStore.getState().sessionsById,
        [sessionId]: {
          ...useDebugStore.getState().sessionsById[sessionId],
          location: { identity: 'other.ts', line: 9, column: 0 },
          locationSeq: 2,
        },
      },
    });
    rerender({ e: 0 });

    expect(applyDebugCurrentLine).toHaveBeenLastCalledWith(fakeView, null);
  });

  it('无会话 / 会话不属于当前项目 → 不标记（#14 门控）', () => {
    useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
    render();

    expect(applyDebugCurrentLine).toHaveBeenLastCalledWith(fakeView, null);
  });

  it('视图重建（viewEpoch 变化）→ 重放标记（黄线是幂等装饰）', () => {
    seedSession('stopped', { identity: 'a.ts', line: 5, column: 0 }, 1);
    const { rerender } = render();
    applyDebugCurrentLine.mockClear();

    rerender({ e: 1 });

    expect(applyDebugCurrentLine).toHaveBeenCalledWith(fakeView, 5);
  });

  it('视图尚未创建（ref 为空）→ 不派发装饰（防御分支）', () => {
    seedSession('stopped', { identity: 'a.ts', line: 3, column: 0 }, 1);
    const emptyRef = { current: null };

    renderHook(() => useCurrentLineHighlight('a.ts', emptyRef, 0));

    expect(applyDebugCurrentLine).not.toHaveBeenCalled();
  });

  it('会话运行中 / 已终止 → 不标记', () => {
    seedSession('running', { identity: 'a.ts', line: 5, column: 0 }, 1);
    render();

    expect(applyDebugCurrentLine).toHaveBeenLastCalledWith(fakeView, null);
  });
});
