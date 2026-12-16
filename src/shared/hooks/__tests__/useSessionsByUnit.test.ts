import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useSessionsByUnit } from '@/shared/hooks/useSessionsByUnit';
import { useEditorStore } from '@/shared/store/editorStore';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { SessionView } from '@/shared/types/liveSessions';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

const MAIN_KEY = WorkspaceSession.of('p1', null).key;
const WT_KEY = WorkspaceSession.of('p1', '/proj/.worktrees/dev').key;

function session(sessionId: string, workspaceKey: string): SessionView {
  return {
    sessionId,
    kind: 'terminal',
    attribution: { kind: 'user' },
    agentId: null,
    workspaceKey,
    title: `title-${sessionId}`,
    titleSource: 'prompt',
    state: 'running',
    startedAt: '2026-10-31T10:00:00.000Z',
    updatedAt: '2026-10-31T10:00:00.000Z',
    // 侧栏列出要求「首轮已跑完」；本组用例测的是分组，不测可见性。
    turnCount: 1,
    hasUserInput: true,
    dockedOnly: false,
  };
}

function seed(sessions: SessionView[], version = 1): void {
  useLiveSessionsStore.setState({ version, sessions, hydratedAt: null }, false);
}

describe('useSessionsByUnit', () => {
  beforeEach(() => {
    useLiveSessionsStore.setState({ version: 0, sessions: [], hydratedAt: null }, false);
    useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null }, false);
  });

  it('按 workspaceKey 分组（每单元的会话保持快照顺序）', () => {
    seed([session('a', MAIN_KEY), session('b', WT_KEY), session('c', MAIN_KEY)]);
    const { result } = renderHook(() => useSessionsByUnit());

    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['a', 'c']);
    expect(result.current.get(WT_KEY)?.map((s) => s.sessionId)).toEqual(['b']);
  });

  it('同一份快照复用同一个 Map（行组件的 memo 才有效）', () => {
    seed([session('a', MAIN_KEY)]);
    const { result, rerender } = renderHook(() => useSessionsByUnit());
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });

  it('快照被替换后重新分组（新 Map，新内容）', () => {
    seed([session('a', MAIN_KEY)]);
    const { result } = renderHook(() => useSessionsByUnit());
    const first = result.current;

    act(() => {
      useLiveSessionsStore
        .getState()
        .apply({ version: 2, sessions: [session('a', MAIN_KEY), session('b', WT_KEY)] });
    });

    expect(result.current).not.toBe(first);
    expect(result.current.get(WT_KEY)?.map((s) => s.sessionId)).toEqual(['b']);
  });

  it('乱序回包被 store 丢弃 ⇒ 分组结果不变', () => {
    seed([session('a', MAIN_KEY)], 5);
    const { result } = renderHook(() => useSessionsByUnit());
    const first = result.current;

    act(() => {
      // 版本更旧的回包不得覆盖当前快照（store 的唯一职责）
      useLiveSessionsStore.getState().apply({ version: 4, sessions: [] });
    });

    expect(result.current).toBe(first);
  });

  /**
   * 右侧 dock 是主会话的辅助工作面：只由 dock 承载的会话不进左侧列表。
   * 判据是快照里的 `dockedOnly` 字段（写回者 `sessionSurfaceSync` 负责写，跨重启有效）。
   */
  it('dockedOnly 的会话不进分组', () => {
    seed([{ ...session('docked', MAIN_KEY), dockedOnly: true }]);
    const { result } = renderHook(() => useSessionsByUnit());

    expect(result.current.get(MAIN_KEY) ?? []).toEqual([]);
  });

  it('写回后字段变回 false ⇒ 同一单元下重新出现（拖回中心的那条路径）', () => {
    seed([{ ...session('docked', MAIN_KEY), dockedOnly: true }]);
    const { result } = renderHook(() => useSessionsByUnit());
    expect(result.current.get(MAIN_KEY) ?? []).toEqual([]);

    act(() => {
      useLiveSessionsStore
        .getState()
        .apply({ version: 2, sessions: [session('docked', MAIN_KEY)] });
    });

    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['docked']);
  });

  it('dockedOnly 变 true ⇒ 会话从分组里隐藏（不必等重启）', () => {
    seed([session('center', MAIN_KEY)]);
    const { result } = renderHook(() => useSessionsByUnit());
    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['center']);

    act(() => {
      useLiveSessionsStore
        .getState()
        .apply({ version: 2, sessions: [{ ...session('center', MAIN_KEY), dockedOnly: true }] });
    });

    expect(result.current.get(MAIN_KEY) ?? []).toEqual([]);
  });

  it('tab 布局变化不再参与分组（中心 tab 关闭后的恢复条目仍留在分组）', () => {
    seed([session('restorable', MAIN_KEY)]);
    const { result } = renderHook(() => useSessionsByUnit());
    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['restorable']);

    // 关 tab 只是收起视图：会话字段没变 ⇒ 左侧那一行仍是「点回来」的入口。
    act(() => {
      useEditorStore.setState({ tabs: {}, editorLayout: {} }, false);
    });

    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['restorable']);
  });
});
