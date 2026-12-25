import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockReadFileContent, mockRecreateSessionTab, mockReportError } = vi.hoisted(() => ({
  mockReadFileContent: vi.fn(),
  mockRecreateSessionTab: vi.fn(),
  mockReportError: vi.fn(),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readFileContent: mockReadFileContent,
}));

vi.mock('@/features/live-sessions', () => ({
  recreateSessionTab: mockRecreateSessionTab,
}));

vi.mock('@/shared/utils/errorReporting', () => ({
  reportFrontendError: mockReportError,
}));

import { useAppViewStore } from '@/shared/store/appViewStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { SessionView } from '@/shared/types/liveSessions';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

import { useOpenPagesRestore } from '../useOpenPagesRestore';

const PROJECT_ID = 'p1';

function projectFixture(overrides: { worktrees?: { path: string; branch: string }[] } = {}) {
  return {
    id: PROJECT_ID,
    name: 'P1',
    path: '/repo/p1',
    environment: { type: 'Local' },
    git_info: {
      current_branch: 'main',
      branches: [],
      worktrees: overrides.worktrees ?? [],
      git_provider: '',
    },
    terminal: { id: 't', pid: null, status: 'Idle', history: [], agent: null },
    selected_agents: [],
    selected_ide: null,
    active_view: 'Terminal',
    collapsed: false,
  };
}

function liveSession(overrides: Partial<SessionView>): SessionView {
  return {
    sessionId: 'session-1',
    kind: 'terminal',
    attribution: { kind: 'user' },
    agentId: 'pi',
    workspaceKey: WorkspaceSession.of(PROJECT_ID, null).key,
    title: 'Terminal',
    titleSource: 'placeholder',
    state: 'stopped',
    startedAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    turnCount: 0,
    hasUserInput: true,
    dockedOnly: false,
    nativeSessionId: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();

  useProjectStore.setState({
    projects: [],
    activeProjectId: null,
    activeProject: null,
    statuses: {},
  });
  useWorkspaceStore.setState({ byProject: {}, activeTeam: null });
  useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null });
  useAppViewStore.setState({ appView: 'normal' });
  useLiveSessionsStore.setState({ version: 1, sessions: [], hydratedAt: Date.now() });

  mockReadFileContent.mockResolvedValue({
    path: 'src/a.ts',
    content: 'export const a = 1;',
    size: 19,
    is_binary: false,
  });
  // 模拟真实的 session tab factory：它**会**往 store 里建一条 tab，并返回实际 id。
  // 布局映射依赖「注册表里有这条 tab」，所以这里必须模拟出这个副作用。
  mockRecreateSessionTab.mockImplementation(
    async (_session: SessionView, workspace: WorkspaceSession) => {
      useEditorStore.getState().addTab({
        id: 'rebuilt-tab',
        scope: { kind: 'workspace', session: workspace },
        title: 'rebuilt',
        data: { kind: 'browser', url: 'https://rebuilt.example' },
      });
      return 'rebuilt-tab';
    },
  );
});

describe('useOpenPagesRestore — 无快照 / 降级', () => {
  it('没有快照时直接完成，不建任何 tab', async () => {
    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);
    expect(useEditorStore.getState().tabs).toEqual({});
    expect(mockReadFileContent).not.toHaveBeenCalled();
  });

  it('快照损坏时按无记录处理，仍标记完成', async () => {
    window.localStorage.setItem('neeko.open-pages.v1', '{broken');

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);
    expect(useEditorStore.getState().tabs).toEqual({});
  });

  it('enabled=false 时不恢复', () => {
    const { result } = renderHook(() => useOpenPagesRestore({ enabled: false }));
    expect(result.current).toBe(false);
  });

  it('项目列表尚未装载时等待（不把「还没加载」当成「项目已删」）', async () => {
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: null },
            tabs: [{ kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' }],
            layout: {},
          },
        ],
      }),
    );

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    expect(result.current).toBe(false);

    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);
    expect(useEditorStore.getState().tabs[WorkspaceSession.of(PROJECT_ID, null).key]).toBeDefined();
  });
});

describe('useOpenPagesRestore — 普通 tab', () => {
  it('文件 tab 从磁盘重开，内容取当前版本且不是脏文件', async () => {
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: null },
            tabs: [
              {
                kind: 'file',
                id: 'f1',
                title: 'a.ts',
                filePath: 'src/a.ts',
                fileName: 'a.ts',
              },
            ],
            layout: {
              isSplit: false,
              ratio: 0.5,
              activeGroupId: 'left',
              groups: {
                left: { tabIds: ['f1'], activeTabId: 'f1' },
                right: { tabIds: [], activeTabId: null },
              },
              docked: {
                left: { tabIds: [], activeTabId: null },
                right: { tabIds: [], activeTabId: null },
              },
              pinnedTabIds: [],
              pinnedActiveTabId: null,
              pinnedPanelRatio: 0.35,
            },
          },
        ],
      }),
    );
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    const key = WorkspaceSession.of(PROJECT_ID, null).key;
    const tab = useEditorStore.getState().tabs[key]?.tabs[0];
    expect(tab?.id).toBe('f1');
    expect(tab?.data.kind).toBe('file');
    if (tab?.data.kind === 'file') {
      expect(tab.data.content.content).toBe('export const a = 1;');
      expect(tab.data.isDirty).toBe(false);
    }
    expect(mockReadFileContent).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID }),
      'src/a.ts',
    );
    expect(useEditorStore.getState().editorLayout[key].groups.left.activeTabId).toBe('f1');
  });

  it('文件已被删除时只跳过这一条', async () => {
    mockReadFileContent.mockRejectedValue(new Error('not found'));
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: null },
            tabs: [
              {
                kind: 'file',
                id: 'gone',
                title: 'gone.ts',
                filePath: 'gone.ts',
                fileName: 'gone.ts',
              },
              { kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' },
            ],
            layout: {
              isSplit: false,
              ratio: 0.5,
              activeGroupId: 'left',
              groups: {
                left: { tabIds: ['gone', 'b1'], activeTabId: 'b1' },
                right: { tabIds: [], activeTabId: null },
              },
              docked: {
                left: { tabIds: [], activeTabId: null },
                right: { tabIds: [], activeTabId: null },
              },
              pinnedTabIds: [],
              pinnedActiveTabId: null,
              pinnedPanelRatio: 0.35,
            },
          },
        ],
      }),
    );
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    const key = WorkspaceSession.of(PROJECT_ID, null).key;
    const tabs = useEditorStore.getState().tabs[key]?.tabs ?? [];
    expect(tabs.map((tab) => tab.id)).toEqual(['b1']);
    // 布局里的失效 id 被过滤掉，前台落到仍存活的那条
    expect(useEditorStore.getState().editorLayout[key].groups.left.activeTabId).toBe('b1');
  });

  it('Browser tab 只按地址重建', async () => {
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: null },
            tabs: [{ kind: 'browser', id: 'b1', title: 'Docs', url: 'https://docs.example' }],
            layout: {},
          },
        ],
      }),
    );
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    const tab = useEditorStore.getState().tabs[WorkspaceSession.of(PROJECT_ID, null).key]?.tabs[0];
    expect(tab?.data).toMatchObject({ kind: 'browser', url: 'https://docs.example' });
  });

  it('worktree 已被删除时丢弃整个空间', async () => {
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: '/repo/wt/gone' },
            tabs: [{ kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' }],
            layout: {},
          },
        ],
      }),
    );
    useProjectStore.setState({
      projects: [
        projectFixture({ worktrees: [{ path: '/repo/wt/other', branch: 'other' }] }),
      ] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    expect(useEditorStore.getState().tabs).toEqual({});
  });
});

describe('useOpenPagesRestore — 会话 tab 走 live session', () => {
  function persistSessionTab(kind: 'terminal' | 'agent-chat', sessionId: string) {
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: null },
            tabs:
              kind === 'terminal'
                ? [{ kind: 'terminal', id: 'old-t', title: 'Term', agentId: 'pi', sessionId }]
                : [{ kind: 'agent-chat', id: 'old-c', title: 'Chat', agentId: 'pi', sessionId }],
            layout: {
              isSplit: false,
              ratio: 0.5,
              activeGroupId: 'left',
              groups: {
                left: {
                  tabIds: [kind === 'terminal' ? 'old-t' : 'old-c'],
                  activeTabId: kind === 'terminal' ? 'old-t' : 'old-c',
                },
                right: { tabIds: [], activeTabId: null },
              },
              docked: {
                left: { tabIds: [], activeTabId: null },
                right: { tabIds: [], activeTabId: null },
              },
              pinnedTabIds: [],
              pinnedActiveTabId: null,
              pinnedPanelRatio: 0.35,
            },
          },
        ],
      }),
    );
  }

  it('终端 tab 按 session id 找到会话并交给 recreateSessionTab', async () => {
    persistSessionTab('terminal', 'session-1');
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [liveSession({ sessionId: 'session-1', kind: 'terminal' })],
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    expect(mockRecreateSessionTab).toHaveBeenCalledTimes(1);
    const [session, workspace] = mockRecreateSessionTab.mock.calls[0] as [
      SessionView,
      WorkspaceSession,
    ];
    expect(session.sessionId).toBe('session-1');
    expect(workspace.key).toBe(WorkspaceSession.of(PROJECT_ID, null).key);

    // 布局 id 从持久化 id 映射到 factory 实际建出来的 id
    const key = WorkspaceSession.of(PROJECT_ID, null).key;
    expect(useEditorStore.getState().editorLayout[key].groups.left.tabIds).toEqual(['rebuilt-tab']);
    expect(useEditorStore.getState().editorLayout[key].groups.left.activeTabId).toBe('rebuilt-tab');
  });

  it('live session 不存在时跳过，不伪造 tab', async () => {
    persistSessionTab('terminal', 'session-gone');
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [liveSession({ sessionId: 'another', kind: 'terminal' })],
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    expect(mockRecreateSessionTab).not.toHaveBeenCalled();
    expect(useEditorStore.getState().tabs).toEqual({});
  });

  it('kind 不匹配（chat 的 id 出现在 terminal tab 上）时跳过', async () => {
    persistSessionTab('terminal', 'session-1');
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [liveSession({ sessionId: 'session-1', kind: 'chat' })],
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    expect(mockRecreateSessionTab).not.toHaveBeenCalled();
  });

  it('Agent Chat tab 同样按 chat 会话恢复', async () => {
    persistSessionTab('agent-chat', 'chat-1');
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });
    useLiveSessionsStore.setState({
      version: 1,
      hydratedAt: Date.now(),
      sessions: [liveSession({ sessionId: 'chat-1', kind: 'chat', agentId: 'pi' })],
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    expect(mockRecreateSessionTab).toHaveBeenCalledTimes(1);
    expect((mockRecreateSessionTab.mock.calls[0] as [SessionView])[0].kind).toBe('chat');
  });

  it('live session 尚未 hydrate 时等待（有界），拿到后仍恢复', async () => {
    persistSessionTab('terminal', 'session-1');
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });
    useLiveSessionsStore.setState({ version: 0, hydratedAt: null, sessions: [] });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));

    useLiveSessionsStore.setState({
      version: 2,
      hydratedAt: Date.now(),
      sessions: [liveSession({ sessionId: 'session-1', kind: 'terminal' })],
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);
    expect(mockRecreateSessionTab).toHaveBeenCalledTimes(1);
  });
});

describe('useOpenPagesRestore — 中心页', () => {
  it('恢复 library 中心页（走既有 toggleView 路径，含左栏互斥）', async () => {
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'library',
        spaces: [],
      }),
    );
    useProjectStore.setState({
      projects: [projectFixture()] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);

    expect(useAppViewStore.getState().appView).toBe('library');
  });

  it('恢复异常时仍标记完成（不阻塞后续快照写入）', async () => {
    // 让 store 读取在恢复过程中抛错：projects 里有对象但 getter 抛
    const broken = {};
    Object.defineProperty(broken, 'id', {
      get() {
        throw new Error('boom');
      },
    });
    window.localStorage.setItem(
      'neeko.open-pages.v1',
      JSON.stringify({
        version: 1,
        appView: 'normal',
        spaces: [
          {
            workspace: { projectId: PROJECT_ID, worktreePath: null },
            tabs: [{ kind: 'browser', id: 'b1', title: 'A', url: 'https://a.example' }],
            layout: {},
          },
        ],
      }),
    );
    useProjectStore.setState({
      projects: [broken] as never,
      activeProjectId: PROJECT_ID as never,
      activeProject: null,
      statuses: {},
    });

    const { result } = renderHook(() => useOpenPagesRestore({ enabled: true }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current).toBe(true);
    expect(mockReportError).toHaveBeenCalledWith('openPages.restore', expect.any(Error));
  });
});
