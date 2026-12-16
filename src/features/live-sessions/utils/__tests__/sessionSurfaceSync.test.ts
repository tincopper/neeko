// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  syncSessionSurfaces: vi.fn(),
  reportFrontendError: vi.fn(),
}));

vi.mock('@/features/live-sessions/api/liveSessionsApi', () => ({
  syncSessionSurfaces: mocks.syncSessionSurfaces,
}));
vi.mock('@/shared/utils/errorReporting', () => ({
  reportFrontendError: mocks.reportFrontendError,
}));

import { installSessionSurfaceSync } from '@/features/live-sessions/utils/sessionSurfaceSync';
import { useEditorStore } from '@/shared/store/editorStore';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { Tab } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createSessionView } from '@/testing/factories';

const WS = WorkspaceSession.of('p1', null);
const KEY = WS.key;

function terminalTab(id: string, ptySessionId: string): Tab {
  return {
    id,
    scope: { kind: 'workspace', session: WS },
    title: id,
    data: { kind: 'terminal', agentId: null, ptySessionId },
  };
}

/** 建一条中心 tab（`addTab` 总是落中心组）。 */
function addCenterTab(ptySessionId: string): string {
  const tab = terminalTab(`tab-${ptySessionId}`, ptySessionId);
  useEditorStore.getState().addTab(tab, 'left');
  return tab.id;
}

/** 让「后端注册了这条会话」这一事实到达（快照变化 = 订阅点之一）。 */
function seedSnapshot(...sessionIds: string[]): void {
  useLiveSessionsStore.setState({
    version: useLiveSessionsStore.getState().version + 1,
    sessions: sessionIds.map((sessionId) => createSessionView({ sessionId })),
    hydratedAt: Date.now(),
  });
}

let dispose: (() => void) | null = null;

beforeEach(() => {
  mocks.syncSessionSurfaces.mockReset();
  mocks.syncSessionSurfaces.mockResolvedValue(false);
  mocks.reportFrontendError.mockReset();
  useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null });
  useLiveSessionsStore.setState({ version: 0, sessions: [], hydratedAt: null });
});

afterEach(() => {
  dispose?.();
  dispose = null;
});

describe('installSessionSurfaceSync — 布局 → 会话 surface 事实的写回', () => {
  it('空布局 ⇒ 一个 IPC 都不发（启动期绝不能把库里的标记擦成 false）', () => {
    dispose = installSessionSurfaceSync();
    // 哪怕随后快照变化（hydrate 一次空快照），载荷仍为空 ⇒ 不发。
    seedSnapshot();
    expect(mocks.syncSessionSurfaces).not.toHaveBeenCalled();
  });

  it('dock-only tab ⇒ 发 [{ sessionId, dockedOnly: true }]', () => {
    const tabId = addCenterTab('pty-1');
    dispose = installSessionSurfaceSync();

    useEditorStore.getState().dockTab(KEY, tabId, 'right');

    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(1);
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledWith([
      { sessionId: 'pty-1', dockedOnly: true },
    ]);
  });

  it('中心 tab ⇒ dockedOnly: false（拖回中心 ⇒ 重新列出）', () => {
    dispose = installSessionSurfaceSync();
    addCenterTab('pty-center');

    expect(mocks.syncSessionSurfaces).toHaveBeenCalledWith([
      { sessionId: 'pty-center', dockedOnly: false },
    ]);
  });

  it('载荷不变不重复发（每次无关的 store 通知都不该变成 IPC）', () => {
    // 先让后端快照里已经有这条会话：否则第一次写回会被当成「条目还没注册」（另一条用例）。
    seedSnapshot('pty-1');
    dispose = installSessionSurfaceSync();
    addCenterTab('pty-1');
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(1);

    // 快照变化（与 tab 承载关系无关）⇒ 去抖 key 未变、也没有待注册条目 ⇒ 不发。
    seedSnapshot('pty-1');
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(1);

    // 把 tab 在中心组内重排（不是会话事实的变化）⇒ 也不发。
    useEditorStore.setState((state) => ({
      editorLayout: {
        ...state.editorLayout,
        [KEY]: { ...state.editorLayout[KEY]!, splitRatio: 0.42 },
      },
    }));
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(1);
  });

  it('tab 先有 sessionId、条目后注册 ⇒ 快照到达时补发一次', () => {
    const tabId = addCenterTab('pty-late');
    dispose = installSessionSurfaceSync();

    useEditorStore.getState().dockTab(KEY, tabId, 'right');
    // 此刻后端还没有这条会话：注册表快照里找不到它。
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(1);

    seedSnapshot('pty-late');
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(2);
    expect(mocks.syncSessionSurfaces).toHaveBeenLastCalledWith([
      { sessionId: 'pty-late', dockedOnly: true },
    ]);
  });

  it('写失败只降级：报错 + 清去抖 key，下一次变化重发', async () => {
    mocks.syncSessionSurfaces.mockRejectedValueOnce(new Error('ipc down'));
    const tabId = addCenterTab('pty-1');
    dispose = installSessionSurfaceSync();

    useEditorStore.getState().dockTab(KEY, tabId, 'right');
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(1);
    await Promise.resolve();

    expect(mocks.reportFrontendError).toHaveBeenCalledWith(
      'live-sessions.surfaceSync',
      expect.any(Error),
    );

    // 同 key 再触发一次 store 通知（与 surface 无关的变更）⇒ 必须重发。
    // 这里刻意不改承载关系：若实现没有清掉 `lastKey`，key 相等会被去抖掉 —— 本用例
    // 就是钉住「失败后清 key」那一行（换 key 的用例无论如何都会绿，没有判别力）。
    useEditorStore.getState().updateTab(KEY, tabId, { title: '改名不影响承载' });
    expect(mocks.syncSessionSurfaces).toHaveBeenCalledTimes(2);
    expect(mocks.syncSessionSurfaces).toHaveBeenLastCalledWith([
      { sessionId: 'pty-1', dockedOnly: true },
    ]);
  });

  it('卸载后不再写回（GLOBAL_OWNERS 的 cleanup 契约）', () => {
    dispose = installSessionSurfaceSync();
    dispose();
    dispose = null;

    addCenterTab('pty-1');
    expect(mocks.syncSessionSurfaces).not.toHaveBeenCalled();
  });
});
