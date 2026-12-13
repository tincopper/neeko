import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useSessionsByUnit } from '@/shared/hooks/useSessionsByUnit';
import { useEditorStore } from '@/shared/store/editorStore';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { createDefaultEditorLayout } from '@/shared/types/editorGroup';
import type { SessionView } from '@/shared/types/liveSessions';
import type { Tab } from '@/shared/types/tab';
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
  };
}

function seed(sessions: SessionView[], version = 1): void {
  useLiveSessionsStore.setState({ version, sessions, hydratedAt: null }, false);
}

/** 一条终端会话 tab（分组只看 `ptySessionId`，标题 / agent 与本组用例无关）。 */
function terminalTab(id: string, ptySessionId: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: WorkspaceSession.fromKey(MAIN_KEY)! },
    title: id,
    data: { kind: 'terminal', agentId: null, ptySessionId },
  };
}

/** 把某条 tab 放到中心或右侧 dock（布局是「列不列左侧」的第二份事实来源）。 */
function seedLayout(tab: Tab, place: 'center' | 'dock'): void {
  const layout = createDefaultEditorLayout();
  if (place === 'center') {
    layout.groups.left = { tabIds: [tab.id], activeTabId: tab.id };
  } else {
    layout.docked.right = { tabIds: [tab.id], activeTabId: tab.id };
  }
  useEditorStore.setState(
    { tabs: { [MAIN_KEY]: { tabs: [tab] } }, editorLayout: { [MAIN_KEY]: layout } },
    false,
  );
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
   * 判据来自 editor 布局 —— 本组用例就是「快照不变、只有布局变」的那条路。
   */
  it('只由右侧 dock 承载的会话不进分组（快照不变也要生效）', () => {
    seed([session('docked', MAIN_KEY)]);
    seedLayout(terminalTab('t1', 'docked'), 'dock');
    const { result } = renderHook(() => useSessionsByUnit());

    expect(result.current.get(MAIN_KEY) ?? []).toEqual([]);
  });

  it('tab 从 dock 移回中心 ⇒ 同一快照下重新出现（订阅布局，不等后端事件）', () => {
    seed([session('docked', MAIN_KEY)]);
    seedLayout(terminalTab('t1', 'docked'), 'dock');
    const { result } = renderHook(() => useSessionsByUnit());
    expect(result.current.get(MAIN_KEY) ?? []).toEqual([]);

    act(() => {
      seedLayout(terminalTab('t1', 'docked'), 'center');
    });

    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['docked']);
  });

  it('tab 从中心移到 dock ⇒ 会话从分组里隐藏', () => {
    seed([session('center', MAIN_KEY)]);
    seedLayout(terminalTab('t1', 'center'), 'center');
    const { result } = renderHook(() => useSessionsByUnit());
    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['center']);

    act(() => {
      seedLayout(terminalTab('t1', 'center'), 'dock');
    });

    expect(result.current.get(MAIN_KEY) ?? []).toEqual([]);
  });

  it('关闭中心 tab（布局里不再有它）⇒ 恢复条目仍留在分组', () => {
    seed([session('restorable', MAIN_KEY)]);
    seedLayout(terminalTab('t1', 'restorable'), 'center');
    const { result } = renderHook(() => useSessionsByUnit());
    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['restorable']);

    act(() => {
      useEditorStore.setState({ tabs: {}, editorLayout: {} }, false);
    });

    expect(result.current.get(MAIN_KEY)?.map((s) => s.sessionId)).toEqual(['restorable']);
  });
});
