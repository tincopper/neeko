// eslint-disable-next-line no-restricted-imports -- 测试需直接断言 invoke 被调用（setup 已全局 mock）
import { invoke } from '@tauri-apps/api/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/shared/store/agentStore';
import { useEditorStore } from '@/shared/store/editorStore';
import type { SequencedEvent, StreamEvent } from '@/shared/types/agentChat';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

import AgentChatTabView, { clearMessageCache } from '../AgentChatTabView';

/**
 * 队列的**接线**测试（真实 editorStore + 真实事件流）。
 *
 * 单元用例已经钉住 reducer / coordinator 的行为，这里钉的是「接上了没有」：
 *
 * 1. 运行中提交 → PromptQueue 真的出现在 composer 上方（文可见、可删）；
 * 2. `turn_end(completed)` → 队首真的被自动发出（`agent_stream` 调用次数与参数）；
 * 3. Stop → 队列保留但不自动发送（用户显式 Continue 才继续）。
 *
 * 为什么不用 mock 的 editorStore：队列的事实源是 tab data，若 store 被 mock 成
 * 「只记 updateTab 调用」，就永远测不到「写进去的数据驱动了下一次发送」。
 */
const SESSION = WorkspaceSession.of('test-project', null);
const TAB_KEY = SESSION.key;
const TAB_ID = 't1';

const CHAT_AGENTS = [
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    args: [],
    env: {},
    enabled: true,
    chat: { program: 'opencode', args: ['serve'] },
  },
] as never[];

vi.mock('@/features/agent/api/agentApi', () => ({
  listAgentModels: vi.fn(() => Promise.resolve([])),
  resolveAgentIconSrc: vi.fn(() => null),
}));

vi.mock('@/features/file/api/fileApi', () => ({
  readDirTree: vi.fn(() => Promise.resolve({ nodes: [], truncated: false })),
  readFileContent: vi.fn(() =>
    Promise.resolve({ path: 'src/a.ts', content: '', size: 0, is_binary: false }),
  ),
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: (selector: (s: { projects: { id: string; path: string }[] }) => unknown) =>
    selector({ projects: [{ id: 'test-project', path: '/proj' }] }),
}));

// 捕获 agent-chat 事件通道的 handler（唯一 `listen` 点，见 useAgentChat）。
const mockListen = vi.fn();
vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
  emit: vi.fn(),
}));

/** 可控 rAF：流式批处理依赖它（本文件只发非 delta 事件，仍要能 flush）。 */
let rafCallbacks: Array<() => void> = [];
const rafStub = vi.fn((cb: FrameRequestCallback) => {
  rafCallbacks.push(() => cb(0));
  return rafCallbacks.length;
});

function flushRaf() {
  const cbs = rafCallbacks;
  rafCallbacks = [];
  for (const cb of cbs) cb();
}

function emitEvent(payload: StreamEvent) {
  const handler = mockListen.mock.calls[0]?.[1] as
    | ((e: { payload: SequencedEvent }) => void)
    | undefined;
  expect(handler).toBeDefined();
  act(() => handler({ payload: { seq: 0, ...payload } }));
  act(() => flushRaf());
}

function agentStreamCalls(): unknown[][] {
  return vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'agent_stream');
}

function seededPrompt(): string {
  const args = agentStreamCalls()[agentStreamCalls().length - 1][1] as {
    req: { prompt: string };
  };
  return args.req.prompt;
}

const SESSION_START = (multiTurn: boolean): StreamEvent => ({
  type: 'session_start',
  session_id: 's1',
  capabilities: {
    approvals: true,
    command_echo: false,
    diff: true,
    resume: false,
    commands: true,
    multi_turn: multiTurn,
    config: 'session_config',
  },
  config_options: [],
});

/** 订阅真实 store 的 tab data 再渲染 —— 生产形态由 `PaneContent` 提供。 */
function Harness() {
  const data = useEditorStore((s) => {
    const tab = s.tabs[TAB_KEY]?.tabs.find((t) => t.id === TAB_ID);
    return tab?.data.kind === 'agent-chat' ? tab.data : null;
  });
  if (!data) return null;
  return (
    <AgentChatTabView
      tabKey={TAB_KEY}
      session={SESSION}
      tabId={TAB_ID}
      projectId="test-project"
      data={data}
    />
  );
}

function renderView(): void {
  useAgentStore.setState({ agents: CHAT_AGENTS, loading: false });
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  useEditorStore.getState().addTab({
    id: TAB_ID,
    scope: { kind: 'workspace', session: SESSION },
    title: 'Agent Chat',
    data: { kind: 'agent-chat', agentId: 'opencode' },
  });
  render(<Harness />);
}

function typeIntoComposer(text: string): void {
  const dom = screen.getByRole('textbox') as HTMLElement & {
    editor?: { commands: { insertContent: (t: string, o?: { emitUpdate?: boolean }) => void } };
  };
  const editor = dom.editor;
  if (!editor) throw new Error('editor instance unavailable');
  act(() => {
    editor.commands.insertContent(text, { emitUpdate: true });
  });
}

describe('AgentChatTabView × prompt 队列', () => {
  beforeEach(() => {
    clearMessageCache();
    rafCallbacks = [];
    vi.stubGlobal('requestAnimationFrame', rafStub);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'agent_chat_open':
        case 'agent_stream':
          return 's1';
        case 'agent_chat_supports_resume':
          return false;
        case 'list_conversations':
          return [];
        default:
          return undefined;
      }
    });
    mockListen.mockReset();
    mockListen.mockImplementation(() => Promise.resolve(() => {}));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('运行中提交进入队列，turn_end 后下一条自动发出', async () => {
    renderView();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('agent-chat-tab');

    typeIntoComposer('first prompt');
    fireEvent.click(screen.getByTitle('Send'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(agentStreamCalls()).toHaveLength(1);
    expect(seededPrompt()).toBe('first prompt');

    // 运行中空输入：只剩 Stop（没有可提交内容时不并排两个圆钮）
    expect(screen.getByTitle('Stop')).toBeInTheDocument();
    expect(screen.queryByTitle('Send')).not.toBeInTheDocument();

    // 能力位到达前：有草稿时入口出现但禁用（fail-closed，不建假队列）
    typeIntoComposer('second prompt');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTitle('Queueing unavailable')).toBeDisabled();

    emitEvent(SESSION_START(true));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTitle('Queue message')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Queue message'));

    // 入队立即可见，且没有立刻发请求
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('prompt-queue')).toBeInTheDocument();
    expect(screen.getByText('second prompt')).toBeInTheDocument();
    expect(agentStreamCalls()).toHaveLength(1);

    // 回合结算 → 队首自动发送（同一会话续写）
    emitEvent({ type: 'turn_end', session_id: 's1', turn_id: 'turn-1', reason: 'completed' });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(agentStreamCalls()).toHaveLength(2);
    expect(seededPrompt()).toBe('second prompt');
    const sent = agentStreamCalls()[1][1] as {
      req: { sessionId?: string; workspace: WorkspaceSession };
    };
    expect(sent.req.sessionId).toBe('s1');
    expect(sent.req.workspace.key).toBe(TAB_KEY);

    // 队列项已被消费（不残留重复副本）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByTestId('prompt-queue')).not.toBeInTheDocument();
  });

  it('Stop 暂停队列：保留可见、不自动发送后续 prompt', async () => {
    renderView();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('agent-chat-tab');

    typeIntoComposer('first prompt');
    fireEvent.click(screen.getByTitle('Send'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(agentStreamCalls()).toHaveLength(1);

    emitEvent(SESSION_START(true));
    typeIntoComposer('second prompt');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTitle('Queue message')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Queue message'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('prompt-queue')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Stop'));
    // Stop 会取消后端会话（manager 注销该 id）
    expect(invoke).toHaveBeenCalledWith('agent_stream_cancel', { sessionId: 's1' });

    const before = agentStreamCalls().length;
    emitEvent({ type: 'turn_end', session_id: 's1', turn_id: 'turn-1', reason: 'stopped' });
    emitEvent({ type: 'turn_end', session_id: 's1', turn_id: 'turn-1', reason: 'completed' });

    expect(agentStreamCalls()).toHaveLength(before);
    // 队列保留（暂停态），用户仍能删除或显式 Continue
    expect(screen.getByTestId('prompt-queue')).toBeInTheDocument();
    expect(screen.getByText('second prompt')).toBeInTheDocument();
    expect(screen.getByText('Paused')).toBeInTheDocument();
  });

  it('能力位为 false：运行中按钮禁用，不产生自动队列', async () => {
    renderView();
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('agent-chat-tab');

    typeIntoComposer('first prompt');
    fireEvent.click(screen.getByTitle('Send'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(agentStreamCalls()).toHaveLength(1);

    emitEvent(SESSION_START(false));
    // 空输入时没有发送入口；敲入草稿后入口出现并禁用（说明「排队不可用」）
    expect(screen.queryByTitle('Queueing unavailable')).not.toBeInTheDocument();
    typeIntoComposer('second prompt');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTitle('Queueing unavailable')).toBeDisabled();
    expect(screen.queryByTestId('prompt-queue')).not.toBeInTheDocument();
  });
});
