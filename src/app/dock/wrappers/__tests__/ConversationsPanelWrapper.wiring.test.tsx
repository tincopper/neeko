import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 上下文里的 agents 必须可变：`useChatResumableAgents` 按 agent 配置查能力，
 * 空数组会让「Open in Agent Chat」入口永远不出现（那样测的就不是去重接线了）。
 */
const context = vi.hoisted(() => ({ agents: [] as AgentConfig[] }));

vi.mock('@/shared/contexts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/contexts')>();
  return {
    ...actual,
    useAppContext: () => ({ agents: context.agents, showToast: vi.fn() }),
  };
});

import { panelView } from '@/shared/dock';
import { useDockStore } from '@/shared/store/dockStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { selectActiveTab } from '@/shared/store/editorTabSelectors';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession, useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { Tab } from '@/shared/types';
import type { AgentConfig } from '@/shared/types/agent';
import type { SessionView } from '@/shared/types/liveSessions';
import type { ConversationMeta } from '@/shared/types/session';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';
import { invoke } from '@/testing/tauriCore';

import { ConversationsPanelWrapper } from '../ConversationsPanelWrapper';

/**
 * 生产接线级验收：**History 面板的范围是项目身份，不是「当前单元路径」**。
 *
 * 修之前这里是 `worktreePath ?? project.path` —— 一条从前端当前视图推出的路径。
 * 后果不是「少一条分支」，而是结构性的：团队根按设计落在项目目录之外
 * （`~/.neeko/worktrees/<name>`），路径前缀永远匹配不上，于是「在这个工作树上开的团队」
 * 的 transcript 在 History 里根本不存在。路径是项目的一个属性，不是它的身份（红线 12）。
 *
 * | 判据 | 少了它会怎样 |
 * | --- | --- |
 * | `list_conversations` 收到 `{kind:'project', projectId}`（不是 path）| 后端只能按路径过滤 ⇒ 外部工作树的会话丢失 |
 * | `scan_conversations` 第二个参数是 `projectId` | 扫描只覆盖当前单元 ⇒ 列表永远缺另一个工作区 |
 * | 同一项目内切工作区**不重拉**列表 | 一次切换多两次 IPC，且用户看到列表闪一次（其实范围没变）|
 * | 换项目才重拉 | 列表不刷新 ⇒ 看到上一个项目的会话 |
 * | 没有激活项目 ⇒ 零 IPC | 空态按钮之外还发一次必然失败的请求 |
 */
const mockInvoke = vi.mocked(invoke);
const P1 = 'p1' as ProjectId;
const P2 = 'p2' as ProjectId;

/** 所有 `list_conversations` 调用的 scope 参数。 */
function listScopes(): unknown[] {
  return mockInvoke.mock.calls
    .filter(([cmd]) => cmd === 'list_conversations')
    .map(([, args]) => (args as { scope: unknown }).scope);
}

/** 所有 `scan_conversations` 调用的入参。 */
function scanPayloads(): unknown[] {
  return mockInvoke.mock.calls
    .filter(([cmd]) => cmd === 'scan_conversations')
    .map(([, args]) => args);
}

function setActiveProject(id: ProjectId, path: string): void {
  useProjectStore.setState({
    activeProjectId: id,
    activeProject: createProject({ id, path }),
  });
  // 面板可见性门控 = `isViewVisible`（槽前台 + 展开），而视图现场**按项目分槽** ——
  // 所以「History 面板可见」这个前置必须对每个被激活的项目各自成立。只在 beforeEach 里
  // 给 P1 摆好，切到 P2 就变成「那个项目从没打开过 History」，测的就不再是「换项目重拉」。
  useDockStore.getState().moveView(panelView('conversations'), 'right', 0);
  useDockStore.getState().activateView(panelView('conversations'));
}

describe('ConversationsPanelWrapper — 历史按项目身份归属', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useWorkspaceStore.setState({ byProject: {} });
    // 会话 tab 是跨用例污染源：每个用例从空 tab 空间开始。
    useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null });
    useLiveSessionsStore.setState({ sessions: [], version: 0, hydratedAt: null });
    context.agents = [];
    setActiveProject(P1, '/repo/main');
    useDockStore.getState().setSlotExpanded('right', true);
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'list_conversations') {
        return { items: [], total: 0, offset: 0, limit: 40, hasMore: false };
      }
      if (cmd === 'scan_conversations') return [];
      return undefined;
    });
  });

  it('列表与扫描都只拿 projectId（不是路径）', async () => {
    render(<ConversationsPanelWrapper />);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(listScopes().length).toBeGreaterThan(0);
    expect(scanPayloads().length).toBeGreaterThan(0);

    // 项目级 = 该项目的**全部**工作区（后端按注册根解析），所以这里没有路径。
    expect(listScopes()).toEqual(expect.arrayContaining([{ kind: 'project', projectId: P1 }]));
    expect(scanPayloads()).toEqual(expect.arrayContaining([{ agentId: undefined, projectId: P1 }]));
    // 反向判据：路径一个都不许出现在载荷里（否则「按当前单元」的老行为悄悄回来了）。
    expect(JSON.stringify(mockInvoke.mock.calls)).not.toContain('/repo/main');
  });

  it('同一项目内切换工作区：不重拉列表（范围没变）', async () => {
    render(<ConversationsPanelWrapper />);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(listScopes().length).toBeGreaterThan(0);
    const listCallsBefore = listScopes().length;
    const scanCallsBefore = scanPayloads().length;

    // 切到一个 linked worktree（同一项目的另一个工作区）。
    await act(async () => {
      useWorkspaceStore.getState().setActiveWorkspace(P1, '/repo/worktrees/feat-x', 'feat-x');
    });

    // 同一个 projectId ⇒ 同一个加载键 ⇒ 一次新的 IPC 都不该发。
    expect(listScopes().length).toBe(listCallsBefore);
    expect(scanPayloads().length).toBe(scanCallsBefore);
    expect(useWorkspaceStore.getState().byProject[P1]?.activePath).toBe('/repo/worktrees/feat-x');
  });

  it('换项目才重拉，且用新项目的身份', async () => {
    render(<ConversationsPanelWrapper />);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(listScopes()).toEqual(expect.arrayContaining([{ kind: 'project', projectId: P1 }]));

    await act(async () => {
      setActiveProject(P2, '/repo/other');
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(listScopes()).toEqual(expect.arrayContaining([{ kind: 'project', projectId: P2 }]));
  });

  it('没有激活项目：空态理由可见，且一次 list / scan 都不发', async () => {
    useProjectStore.setState({ activeProjectId: null, activeProject: null });

    render(<ConversationsPanelWrapper />);

    // 置灰必须有**可见文字理由**（空态句，而不是一个啥也不显示的空白面板）。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('No project selected')).toBeVisible();
    expect(listScopes()).toEqual([]);
    expect(scanPayloads()).toEqual([]);
  });

  /**
   * 「Open in Agent Chat」必须幂等：同一条历史会话已经在这个单元里打开就只能激活它。
   * 以前每次点击都无条件 `openAgentChatTab` —— 连点 N 次得到 N 个 Agent Chat 页，
   * 同一原生会话被 resume 多次（2026-12 反馈）。
   *
   * 去重判据分两段，缺一不可：
   * - 恢复中 / 待重试 ⇒ `resumeConversationId`；
   * - 恢复完成 ⇒ 持久 `conversationId` **且** 它绑定的 chat 会话仍在 live 快照里。
   *   只看持久字段会把重启前残留的旧 tab 当成「还开着」（那个 sessionId 已失效）。
   */
  async function arrangeChatRow(): Promise<{
    button: HTMLElement;
    tabKey: string;
    chatTabs: () => Tab[];
  }> {
    context.agents = [
      {
        id: 'pi',
        name: 'Pi',
        enabled: true,
        command: 'pi',
        args: [],
        env: {},
        chat: {} as AgentConfig['chat'],
        chat_enabled: true,
      },
    ];
    const meta: ConversationMeta = {
      id: 'pi:native-1',
      nativeSessionId: 'native-1',
      agentId: 'pi',
      title: 'Fix the login race',
      startedAt: 0,
      updatedAt: 1,
      messageCount: 2,
      preview: '',
      filePath: '',
      projectPath: null,
      userTitle: null,
      tags: [],
    };
    mockInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'list_conversations') {
        return { items: [meta], total: 1, offset: 0, limit: 40, hasMore: false };
      }
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'agent_chat_supports_resume') return true;
      return undefined;
    });
    const tabKey = activeWorkspaceSession(P1).key;
    render(<ConversationsPanelWrapper />);
    await act(async () => {
      await flushMicrotasks();
    });
    return {
      // 行内动作在 hover 才显形（opacity 0），但 DOM 里始终存在，可直接点击。
      button: screen.getByTitle('Open in Agent Chat'),
      tabKey,
      chatTabs: () => useEditorStore.getState().tabs[tabKey]?.tabs ?? [],
    };
  }

  function liveChatSession(sessionId: string): SessionView {
    return {
      sessionId,
      kind: 'chat',
      attribution: { kind: 'user' },
      agentId: 'pi',
      workspaceKey: activeWorkspaceSession(P1).key,
      title: 'Fix the login race',
      titleSource: 'prompt',
      state: 'ready',
      startedAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-10T10:00:00.000Z',
      turnCount: 1,
      hasUserInput: true,
      dockedOnly: false,
      nativeSessionId: 'native-1',
    };
  }

  it('恢复中再次点击：复用那条恢复 tab，不重复建页', async () => {
    const { button, tabKey, chatTabs } = await arrangeChatRow();

    fireEvent.click(button);
    expect(chatTabs()).toHaveLength(1);
    const firstTabId = chatTabs()[0].id;
    expect(chatTabs()[0].data).toMatchObject({
      kind: 'agent-chat',
      conversationId: 'pi:native-1',
      resumeConversationId: 'pi:native-1',
    });

    fireEvent.click(button);
    expect(chatTabs()).toHaveLength(1);
    expect(selectActiveTab(useEditorStore.getState(), tabKey)?.id).toBe(firstTabId);
  });

  it('恢复完成后（持久 conversationId + live 会话）再次点击：仍复用，不新建', async () => {
    // 预置「恢复已完成」现场：resume* 已清，只剩持久来源 + 活着的 chat 会话。
    const workspace = activeWorkspaceSession(P1);
    useEditorStore.getState().addTab({
      id: 'tab_live',
      scope: { kind: 'workspace', session: workspace },
      title: 'Fix the login race',
      data: {
        kind: 'agent-chat',
        agentId: 'pi',
        conversationId: 'pi:native-1',
        sessionId: 'ac_live',
      },
    });
    useLiveSessionsStore.setState({
      sessions: [liveChatSession('ac_live')],
      version: 1,
      hydratedAt: Date.now(),
    });

    const { button, tabKey, chatTabs } = await arrangeChatRow();

    fireEvent.click(button);
    expect(chatTabs()).toHaveLength(1);
    expect(selectActiveTab(useEditorStore.getState(), tabKey)?.id).toBe('tab_live');
  });

  /**
   * 历史会话的**查看器** tab 也必须幂等：同一行点两次只切回去，不再堆副本。
   * 「点 A → 点 B → 再点 A」曾得到三份 A（用户说的「不能切换」）。
   *
   * 变异验证：删掉 handleOpenConversationTab 的 existingViewer 分支 → 第二个断言红。
   */
  it('同一历史会话点击两次：复用查看器 tab，不重复建页', async () => {
    const { tabKey } = await arrangeChatRow();
    const viewers = () =>
      (useEditorStore.getState().tabs[tabKey]?.tabs ?? []).filter(
        (tab) => tab.data.kind === 'conversation',
      );

    fireEvent.click(screen.getByText('Fix the login race'));
    expect(viewers()).toHaveLength(1);
    const firstId = viewers()[0].id;

    fireEvent.click(screen.getByText('Fix the login race'));
    expect(viewers()).toHaveLength(1);
    expect(selectActiveTab(useEditorStore.getState(), tabKey)?.id).toBe(firstId);
  });

  it('重启后残留的旧 tab（sessionId 已失效）不拦新恢复', async () => {
    // 持久化 tab 还在，但它绑定的 chat 会话不在 live 快照里 —— 激活它只会得到一个
    // 没有历史、也续写不了的页面。正确行为是新建一条并重新走恢复目标。
    const workspace = activeWorkspaceSession(P1);
    useEditorStore.getState().addTab({
      id: 'tab_stale',
      scope: { kind: 'workspace', session: workspace },
      title: 'Fix the login race',
      data: {
        kind: 'agent-chat',
        agentId: 'pi',
        conversationId: 'pi:native-1',
        sessionId: 'ac_dead',
      },
    });

    const { button, chatTabs } = await arrangeChatRow();

    fireEvent.click(button);
    expect(chatTabs()).toHaveLength(2);
    expect(chatTabs()[1].data).toMatchObject({
      kind: 'agent-chat',
      resumeConversationId: 'pi:native-1',
    });
  });
});
