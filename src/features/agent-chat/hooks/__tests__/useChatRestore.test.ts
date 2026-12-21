import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import type { ConversationMeta } from '@/shared/types/session';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';
import { deferred, flushMicrotasks } from '@/testing/async';
import { createProject } from '@/testing/factories';

import { useChatRestore } from '../useChatRestore';

/**
 * 空聊天「最近会话」列表的过滤条件：
 * **有 `nativeSessionId` 且该 agent 支持 chat 恢复**。
 *
 * 只按 `nativeSessionId` 过滤会列出 claude-code / codex 这类「CLI 能 `--resume`，
 * 但 chat 侧没有恢复实现」的会话 —— 点进去只会得到一句
 * `does not support resuming into Agent Chat`（死入口）。
 *
 * # 恢复执行（两阶段提交）
 *
 * 会话身份写入**不在**这里：恢复把 owner（`prepareExternalSession` /
 * `bindSession` / `abortExternalSession` / `isCurrent`）注入进来，因此下面既能
 * 断言「只 bind 一次」，也能构造「代号过期」「历史失败」这类交错。
 */

const {
  listConversationsMock,
  scanConversationsMock,
  supportsMock,
  historyMock,
  resumeMock,
  modelsMock,
  editorMock,
} = vi.hoisted(() => ({
  listConversationsMock:
    vi.fn<(path?: string, agentId?: string, opts?: unknown) => Promise<unknown>>(),
  scanConversationsMock: vi.fn<(agentId?: string, projectId?: string) => Promise<unknown>>(),
  supportsMock: vi.fn<(agentId: string) => Promise<boolean>>(),
  historyMock: vi.fn<(id: string) => Promise<unknown>>(),
  resumeMock: vi.fn<(req: unknown, nativeSessionId: string) => Promise<string>>(),
  modelsMock: vi.fn<(agentId: string) => Promise<unknown>>(),
  editorMock: { updateTab: vi.fn() },
}));

vi.mock('@/features/conversation/api/conversationApi', () => ({
  listConversations: listConversationsMock,
  scanConversations: scanConversationsMock,
  getConversationMessages: historyMock,
}));

vi.mock('@/features/agent/api/agentApi', () => ({
  listAgentModels: modelsMock,
}));

vi.mock('../../utils/chatResumeSupport', () => ({
  supportsChatResume: supportsMock,
}));

vi.mock('../../api/agentChatApi', () => ({
  resumeAgentChat: resumeMock,
}));

// 历史转换本身有独立单测；这里只关心「转换结果是否在**提交阶段**写入」。
vi.mock('../../utils/historyConvert', () => ({
  convertHistory: vi.fn(() => [{ id: 'from-history' }]),
}));

// 唯一写入点是 owner 的 bindSession；tab data 的提交仍走 editorStore（这里只观察）。
vi.mock('@/shared/store/editorStore', () => ({
  useEditorStore: { getState: () => editorMock },
}));

function conv(agentId: string, nativeSessionId: string): ConversationMeta {
  return {
    id: `${agentId}:${nativeSessionId}`,
    nativeSessionId,
    agentId,
    title: `${agentId} conversation`,
    startedAt: 1,
    updatedAt: 1,
    messageCount: 2,
    preview: 'hi',
    filePath: `/sessions/${agentId}/${nativeSessionId}.jsonl`,
    projectPath: '/p1',
    userTitle: null,
    tags: [],
    supportsResume: true,
  };
}

/** owner 的四个动作：默认「总是当前代号 + bind 成功」。 */
function makeOwner() {
  const token = { generation: 1, agentId: 'pi' };
  return {
    prepareExternalSession: vi.fn(() => token),
    bindSession: vi.fn(() => true),
    abortExternalSession: vi.fn(),
    isCurrent: vi.fn(() => true),
  };
}

type RestoreParams = Parameters<typeof useChatRestore>[0];

function renderRestore(
  opts: {
    workspace?: WorkspaceSession;
    owner?: ReturnType<typeof makeOwner>;
    setMessages?: RestoreParams['setMessages'];
    setSelectedModel?: RestoreParams['setSelectedModel'];
    resumeConversationId?: string;
    resumeNativeSessionId?: string;
  } = {},
) {
  const owner = opts.owner ?? makeOwner();
  const workspace = opts.workspace ?? WorkspaceSession.of('p1', null);
  const utils = renderHook(() =>
    useChatRestore({
      workspace,
      tabKey: 'p1',
      tabId: 'tab-1',
      fallbackAgentId: 'pi',
      resumeConversationId: opts.resumeConversationId,
      resumeNativeSessionId: opts.resumeNativeSessionId,
      setMessages: opts.setMessages ?? (() => {}),
      setSelectedModel: opts.setSelectedModel ?? (() => {}),
      ...owner,
    }),
  );
  return { ...utils, owner };
}

/** 某次 `updateTab` 是否清除了恢复 target（成功提交的唯一可见标志之一）。 */
function targetCleared(): boolean {
  return editorMock.updateTab.mock.calls.some(([, , partial]) => {
    const p = partial as Record<string, unknown>;
    return (
      'resumeConversationId' in p &&
      p.resumeConversationId === undefined &&
      'resumeNativeSessionId' in p &&
      p.resumeNativeSessionId === undefined
    );
  });
}

describe('useChatRestore.loadResumableList', () => {
  beforeEach(() => {
    listConversationsMock.mockReset();
    scanConversationsMock.mockReset();
    scanConversationsMock.mockResolvedValue([]);
    supportsMock.mockReset();

    const project = createProject({ id: 'p1' as ProjectId, path: '/p1' });
    useProjectStore.setState({
      projects: [project],
      activeProjectId: project.id,
      activeProject: project,
    });
  });

  it('keeps only conversations whose agent supports chat resume', async () => {
    listConversationsMock.mockResolvedValue({
      items: [conv('pi', 'n1'), conv('codex', 'n2'), conv('opencode', 'n3')],
      total: 3,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
    supportsMock.mockImplementation(async (id: string) => id !== 'codex');

    const { result } = renderRestore();
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(result.current.resumableList.map((c) => c.agentId)).toEqual(['pi', 'opencode']);
  });

  /** 没有原生会话 id 的条目**仍然**被过滤（既有的必要条件不因本次改动回退）。 */
  it('still drops conversations without a native session id', async () => {
    listConversationsMock.mockResolvedValue({
      items: [conv('pi', ''), conv('pi', 'n2')],
      total: 2,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
    supportsMock.mockResolvedValue(true);

    const { result } = renderRestore();
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(result.current.resumableList.map((c) => c.nativeSessionId)).toEqual(['n2']);
    // 没有 id 的条目不该白问一次能力 —— 先按 id 过滤，再问 agent。
    expect(supportsMock).toHaveBeenCalledTimes(1);
  });

  it('yields an empty list when the capability query says no', async () => {
    listConversationsMock.mockResolvedValue({
      items: [conv('claude-code', 'n1')],
      total: 1,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
    supportsMock.mockResolvedValue(false);

    const { result } = renderRestore();
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(result.current.resumableList).toEqual([]);
    expect(result.current.resumableLoading).toBe(false);
  });

  /** 列表查询失败不抛：空列表 + 结束 loading（与改动前一致）。 */
  it('degrades to an empty list when the query fails', async () => {
    listConversationsMock.mockRejectedValue(new Error('scan failed'));
    supportsMock.mockResolvedValue(true);

    const { result } = renderRestore();
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(result.current.resumableList).toEqual([]);
    expect(result.current.resumableLoading).toBe(false);
  });

  /**
   * 恢复列表读的是 conversation 索引，**必须先按项目扫描**再列举：
   * 只 list 会让「从未打开过 History 的项目」永远看不到任何会话
   *（实测：pi 会话文件已写入，但索引里没有该项目的行）。
   */
  it('scans the project before listing so a fresh project is not empty', async () => {
    listConversationsMock.mockResolvedValue({
      items: [conv('pi', 'n1')],
      total: 1,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
    supportsMock.mockResolvedValue(true);

    const { result } = renderRestore();
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(scanConversationsMock).toHaveBeenCalledWith(undefined, 'p1');
    // 顺序：扫描必须先于列举（否则列到的还是旧索引）。
    const scanOrder = scanConversationsMock.mock.invocationCallOrder[0];
    const listOrder = listConversationsMock.mock.invocationCallOrder[0];
    expect(scanOrder).toBeLessThan(listOrder);
    expect(result.current.resumableList.map((c) => c.nativeSessionId)).toEqual(['n1']);
  });

  /** 扫描失败不是空列表的理由：缓存里可能已有上一次扫描的行。 */
  it('still lists cached rows when the scan fails', async () => {
    scanConversationsMock.mockRejectedValue(new Error('scan boom'));
    listConversationsMock.mockResolvedValue({
      items: [conv('pi', 'n1')],
      total: 1,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
    supportsMock.mockResolvedValue(true);

    const { result } = renderRestore();
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(result.current.resumableList.map((c) => c.nativeSessionId)).toEqual(['n1']);
  });

  /** 检索基准是 tab 的 Workspace **地址**，而且请求里**只有**地址（`kind: 'unit'`）：
   * 项目级与单元级是互斥语义，同时传两者会让后端静默丢一个维度。
   */
  it('queries by the tab workspace address, and only that', async () => {
    listConversationsMock.mockResolvedValue({
      items: [conv('pi', 'n1')],
      total: 1,
      offset: 0,
      limit: 20,
      hasMore: false,
    });
    supportsMock.mockResolvedValue(true);

    const { result } = renderRestore({
      workspace: WorkspaceSession.of('p1', '/p1/.worktrees/dev'),
    });
    await act(async () => {
      await result.current.loadResumableList();
    });

    expect(listConversationsMock).toHaveBeenCalledWith(
      {
        kind: 'unit',
        workspace: WorkspaceSession.of('p1', '/p1/.worktrees/dev'),
      },
      undefined,
      { limit: 20 },
    );
  });
});

describe('useChatRestore.restoreConversation', () => {
  beforeEach(() => {
    historyMock.mockReset();
    resumeMock.mockReset();
    modelsMock.mockReset();
    editorMock.updateTab.mockReset();
    supportsMock.mockReset();
    scanConversationsMock.mockReset();
    scanConversationsMock.mockResolvedValue([]);
    modelsMock.mockResolvedValue({ kind: 'unavailable' });
  });

  /**
   * **单飞**：恢复期间的重复点击（两次 `restoreConversation` 并发）只能产生
   * 一次历史读取与一次 `agent_chat_resume`。旧实现没有锁，双击会建两条后端会话。
   */
  it('runs history read and resume exactly once for concurrent calls', async () => {
    const slowHistory = deferred<unknown[]>();
    historyMock.mockImplementation(() => slowHistory.promise);
    resumeMock.mockResolvedValue('sid-1');

    const { result, owner } = renderRestore();
    // 两次点击都发生在第一次还没完成时（不 await：await 会把交错变成顺序执行）。
    act(() => {
      void result.current.restoreConversation(conv('pi', 'n1'));
    });
    act(() => {
      void result.current.restoreConversation(conv('pi', 'n1'));
    });

    await act(async () => {
      slowHistory.resolve([]);
      await flushMicrotasks();
    });

    expect(owner.prepareExternalSession).toHaveBeenCalledTimes(1);
    expect(historyMock).toHaveBeenCalledTimes(1);
    expect(resumeMock).toHaveBeenCalledTimes(1);
  });

  /**
   * **历史失败 = 恢复失败**：不启动 resume，错误可见，target 留在 tab 上可 Retry。
   * 旧实现吞掉历史错误继续 resume，用户拿到「空消息 + 已续写的会话」的半成功态。
   */
  it('fails without resuming when the history read fails', async () => {
    historyMock.mockRejectedValue(new Error('page boom'));

    const { result, owner } = renderRestore();
    await act(async () => {
      await result.current.restoreConversation(conv('pi', 'n1'));
    });

    expect(resumeMock).not.toHaveBeenCalled();
    expect(owner.abortExternalSession).toHaveBeenCalledTimes(1);
    expect(result.current.restoreError).toContain('page boom');
    expect(result.current.restoring).toBe(false);
    // target 未被清除（成功提交才清）
    expect(targetCleared()).toBe(false);
  });

  /**
   * 侧栏会话行可能来自**从未被 History 扫过**的项目：索引里没有该 id 时
   * `getConversationMessages` 报 "not found in cache"。此时必须先补扫再读一次，
   * 否则「点回来」永远只会得到 Retry 横幅。
   *
   * 变异验证：删掉 catch 里的 scan + 重试 → 本用例红（restoreError 非空、未 bind）。
   */
  it('scans the project and retries history when the conversation index misses the id', async () => {
    historyMock.mockRejectedValueOnce(new Error('Conversation not found in cache'));
    historyMock.mockResolvedValueOnce([]);
    resumeMock.mockResolvedValue('sid-1');

    const { result, owner } = renderRestore();
    await act(async () => {
      await result.current.restoreConversation(conv('pi', 'n1'));
    });

    expect(scanConversationsMock).toHaveBeenCalledWith('pi', 'p1');
    expect(historyMock).toHaveBeenCalledTimes(2);
    expect(owner.bindSession).toHaveBeenCalledWith('sid-1', { generation: 1, agentId: 'pi' });
    expect(result.current.restoreError).toBeNull();
    expect(targetCleared()).toBe(true);
  });

  /** 补扫后仍读不到 ⇒ 按历史读取失败处理（不 resume、不 bind、target 保留）。 */
  it('still fails when the retried history read fails', async () => {
    historyMock.mockRejectedValue(new Error('cannot parse transcript'));
    resumeMock.mockResolvedValue('sid-1');

    const { result, owner } = renderRestore();
    await act(async () => {
      await result.current.restoreConversation(conv('pi', 'n1'));
    });

    expect(resumeMock).not.toHaveBeenCalled();
    expect(owner.bindSession).not.toHaveBeenCalled();
    expect(result.current.restoreError).toContain('cannot parse transcript');
    expect(targetCleared()).toBe(false);
  });

  /** resume 失败同样保留 target 并交还半初始化的会话（下次 Retry 才能重建）。 */
  it('aborts and keeps the target when the resume call fails', async () => {
    historyMock.mockResolvedValue([]);
    resumeMock.mockRejectedValue(new Error('resume boom'));

    const { result, owner } = renderRestore();
    await act(async () => {
      await result.current.restoreConversation(conv('pi', 'n1'));
    });

    expect(owner.bindSession).not.toHaveBeenCalled();
    expect(owner.abortExternalSession).toHaveBeenCalledWith({ generation: 1, agentId: 'pi' });
    expect(result.current.restoreError).toContain('resume boom');
    expect(targetCleared()).toBe(false);
    // Retry 用的是同一份目标
    expect(result.current.retryRestore).toBeTypeOf('function');
  });

  /**
   * 成功：历史 → messages，模型 → composer，会话身份 → owner 的 `bindSession`，
   * 最后才清掉 tab 上的恢复 target（顺序是「先绑定、后提交」）。
   */
  it('commits history, model, session and clears the target on success', async () => {
    historyMock.mockResolvedValue([]);
    resumeMock.mockResolvedValue('sid-1');
    modelsMock.mockResolvedValue({
      kind: 'available',
      models: [{ id: 'gpt-x', name: 'GPT X' }],
    });
    const setMessages = vi.fn();
    const setSelectedModel = vi.fn();

    const { result, owner } = renderRestore({ setMessages, setSelectedModel });
    await act(async () => {
      await result.current.restoreConversation({
        ...conv('pi', 'n1'),
        model: 'gpt-x',
      });
    });

    expect(owner.bindSession).toHaveBeenCalledWith('sid-1', { generation: 1, agentId: 'pi' });
    // 历史转换结果经 setMessages 写入（原子提交，不在读完就写）
    const updater = setMessages.mock.calls[0][0] as (prev: unknown[]) => unknown[];
    expect(updater([])).toEqual([{ id: 'from-history' }]);
    expect(setSelectedModel).toHaveBeenCalledWith({ id: 'gpt-x', name: 'GPT X' });
    expect(targetCleared()).toBe(true);
    expect(result.current.restoreError).toBeNull();
    expect(result.current.restoring).toBe(false);
    // agent 与续写通道都指向 meta 的 agent
    expect(editorMock.updateTab).toHaveBeenCalledWith('p1', 'tab-1', { agentId: 'pi' });
    expect(resumeMock.mock.calls[0][1]).toBe('n1');
  });

  /**
   * 代号过期（期间用户切了 agent / 另起恢复）：**不 bind、不提交**，
   * 且把这次操作的半初始化状态交给 `abortExternalSession`。
   */
  it('falls back to the first currently available model when the historical model is unavailable', async () => {
    historyMock.mockResolvedValue([]);
    resumeMock.mockResolvedValue('sid-fallback');
    const availableModel = { id: 'provider/current-model', name: 'Current model' };
    modelsMock.mockResolvedValue({ kind: 'available', models: [availableModel] });
    const setSelectedModel = vi.fn();
    const { result } = renderRestore({ setSelectedModel });

    await act(async () => {
      await result.current.restoreConversation({
        ...conv('opencode', 'native-1'),
        model: 'missing-provider/retired-model',
      });
    });

    expect(resumeMock.mock.calls[0][0]).toMatchObject({ modelId: 'provider/current-model' });
    expect(setSelectedModel).toHaveBeenCalledWith(availableModel);
  });

  it('discards the result when the token is no longer current', async () => {
    historyMock.mockResolvedValue([]);
    const owner = makeOwner();
    owner.isCurrent.mockReturnValue(false);
    const setMessages = vi.fn();

    const { result } = renderRestore({ owner, setMessages });
    await act(async () => {
      await result.current.restoreConversation(conv('pi', 'n1'));
    });

    expect(resumeMock).not.toHaveBeenCalled();
    expect(owner.bindSession).not.toHaveBeenCalled();
    expect(owner.abortExternalSession).toHaveBeenCalledTimes(1);
    expect(setMessages).not.toHaveBeenCalled();
    expect(targetCleared()).toBe(false);
  });

  /** bind 被拒（代号在 resume 期间过期）→ 不写 messages/model，target 保留。 */
  it('does not commit when bind rejects the resumed session', async () => {
    historyMock.mockResolvedValue([]);
    resumeMock.mockResolvedValue('sid-stale');
    const owner = makeOwner();
    owner.bindSession.mockReturnValue(false);
    const setMessages = vi.fn();

    const { result } = renderRestore({ owner, setMessages });
    await act(async () => {
      await result.current.restoreConversation(conv('pi', 'n1'));
    });

    expect(owner.bindSession).toHaveBeenCalledWith('sid-stale', { generation: 1, agentId: 'pi' });
    expect(setMessages).not.toHaveBeenCalled();
    expect(targetCleared()).toBe(false);
  });
});

describe('useChatRestore auto restore', () => {
  beforeEach(() => {
    historyMock.mockReset();
    resumeMock.mockReset();
    modelsMock.mockReset();
    editorMock.updateTab.mockReset();
    supportsMock.mockReset();
    modelsMock.mockResolvedValue({ kind: 'unavailable' });
    resumeMock.mockResolvedValue('sid-1');
    historyMock.mockResolvedValue([]);
  });

  /**
   * Histor 入口：tab 带恢复目标 → 自动跑一次；`doneRef` 保证重渲染不重复触发。
   * 成功后才清 target（`restoreConversation` 内部提交）。
   */
  it('auto-restores once and clears the target only after success', async () => {
    supportsMock.mockResolvedValue(true);
    const { rerender } = renderRestore({
      resumeConversationId: 'pi:n1',
      resumeNativeSessionId: 'n1',
    });

    await act(async () => {
      await flushMicrotasks(12);
    });
    expect(resumeMock).toHaveBeenCalledTimes(1);
    expect(targetCleared()).toBe(true);

    rerender();
    await act(async () => {
      await flushMicrotasks(12);
    });
    expect(resumeMock).toHaveBeenCalledTimes(1);
  });
});
