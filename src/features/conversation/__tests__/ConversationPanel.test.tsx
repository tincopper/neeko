import { fireEvent, render, screen, act } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '@/features/agent/types';
import ConversationPanel from '@/features/conversation/components/ConversationPanel';
import type { ConversationMeta } from '@/features/conversation/types';
import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

const mockInvoke = vi.mocked(invoke);

const agents: AgentConfig[] = [
  createAgent(),
  createAgent({ id: 'codex', name: 'Codex', icon: 'codex.png', command: 'codex' }),
];

function createMeta(overrides: Partial<ConversationMeta> = {}): ConversationMeta {
  return {
    id: 'claude-code:abc',
    nativeSessionId: 'abc',
    agentId: 'claude-code',
    title: 'Auth refactor',
    startedAt: Date.now(),
    updatedAt: Date.now(),
    messageCount: 3,
    preview: 'Let me help with authentication',
    filePath: '/tmp/s.json',
    projectPath: '/tmp/project',
    userTitle: null,
    tags: [],
    supportsResume: true,
    ...overrides,
  };
}

function createAgent(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    id: 'claude-code',
    name: 'Claude Code',
    command: 'claude',
    args: [],
    env: {},
    icon: 'claude-code.png',
    enabled: true,
    ...overrides,
  };
}

function renderPanel(overrides: Partial<ComponentProps<typeof ConversationPanel>> = {}) {
  const props: ComponentProps<typeof ConversationPanel> = {
    projectId: 'p1',
    agents,
    isActive: true,
    showToast: vi.fn(),
    onOpenConversationTab: vi.fn(),
    onResumeConversation: vi.fn(async () => undefined),
    ...overrides,
  };
  return render(<ConversationPanel {...props} />);
}

describe('ConversationPanel', () => {
  const list: ConversationMeta[] = [
    createMeta({
      id: 'claude-code:1',
      agentId: 'claude-code',
      title: 'Auth refactor',
      preview: 'auth module',
    }),
    createMeta({ id: 'codex:2', agentId: 'codex', title: 'Ship release', preview: 'bump version' }),
  ];

  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'list_conversations') {
        const agentId = args?.agentId as string | undefined;
        const items = agentId ? list.filter((c) => c.agentId === agentId) : list;
        return {
          items,
          total: items.length,
          offset: 0,
          limit: items.length,
          hasMore: false,
        };
      }
      return undefined;
    });
  });

  it('filters list by search query on title/preview', async () => {
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();
    expect(screen.getByText('Ship release')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ship' } });

    expect(screen.queryByText('Auth refactor')).not.toBeInTheDocument();
    // Title is split by <mark> highlight, match against element textContent.
    const titleEls = screen.getAllByText((content, el) => el?.textContent === 'Ship release');
    expect(titleEls.length).toBeGreaterThan(0);
  });

  /**
   * 「Open in Agent Chat」是行内动作，必须先标选中再交给容器层。
   * 旧实现只让整行点击（`handleView`）更新 `activeId`，点行尾图标时那一行不亮 ——
   * 用户看到的是「会话没有选中状态」（2026-12 反馈）。
   *
   * 变异验证：去掉 handleChatResume 里的 setActiveId → 本用例红。
   */
  it('marks the row selected when opening it in Agent Chat', async () => {
    const onChatResumeConversation = vi.fn();
    renderPanel({
      onChatResumeConversation,
      canChatResume: () => true,
    });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();

    fireEvent.click(screen.getAllByTitle('Open in Agent Chat')[0]);
    expect(onChatResumeConversation).toHaveBeenCalledTimes(1);
    const row = screen.getByRole('button', { name: /Auth refactor/ });
    expect(row).toHaveClass('bg-bg-selected');
  });

  it('filters list by agent chip', async () => {
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Ship release')).toBeInTheDocument();

    // The agent filter chip is the pressable (aria-pressed) button labelled Codex,
    // distinct from the conversation rows which are also role=button.
    const codexChip = screen
      .getAllByRole('button', { name: /Codex/i })
      .find((el) => el.getAttribute('aria-pressed') !== null);
    fireEvent.click(codexChip!);

    // Agent filter reloads a project-scoped page from the backend.
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByText('Auth refactor')).not.toBeInTheDocument();
    expect(screen.getByText('Ship release')).toBeInTheDocument();
  });

  it('shows clear-filters when nothing matches', async () => {
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzzz-no-match' } });

    expect(screen.getByText('No matching conversations')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Clear filters'));
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();
  });

  it('clears the search query when Escape is pressed in the search box', async () => {
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();

    const box = screen.getByRole('searchbox') as HTMLInputElement;
    fireEvent.change(box, { target: { value: 'ship' } });
    expect(screen.queryByText('Auth refactor')).not.toBeInTheDocument();

    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box.value).toBe('');
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();
  });

  it('shows a result count while filtering', async () => {
    renderPanel();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Ship release')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ship' } });

    expect(screen.getByText(/1 of 2/i)).toBeInTheDocument();
  });
});

const deleteRows: ConversationMeta[] = [
  createMeta({ id: 'claude-code:abc', title: 'Auth refactor', deleteSupport: 'storage' }),
  createMeta({
    id: 'claude-code:def',
    title: 'Ship release',
    filePath: '/tmp/def.json',
    deleteSupport: 'storage',
  }),
];

describe('ConversationPanel delete orchestration', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'list_conversations') {
        return {
          items: deleteRows,
          total: deleteRows.length,
          offset: 0,
          limit: deleteRows.length,
          hasMore: false,
        };
      }
      return undefined;
    });
  });

  /**
   * 删除成功 → 行消失、计数减一，**不整页刷新**（AC: R5.3）。
   *
   * 变异验证：去掉面板里的 `removeConversation(meta.id)` → 本用例红。
   */
  it('removes the row locally after a successful delete', async () => {
    const onDelete = vi.fn(async () => true);
    renderPanel({ onDeleteConversation: onDelete });

    const before = await screen.findAllByText('Auth refactor');
    expect(before.length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByTitle('Delete')[0]);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByText('Auth refactor')).not.toBeInTheDocument();
    // 另一行仍在（不是清空列表）。
    expect(screen.getByText('Ship release')).toBeInTheDocument();
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  /**
   * 删除失败 → 行必须还在（失败不乐观移除，AC7）。
   *
   * 变异验证：把 `if (!deleted) return;` 去掉 → 本用例红。
   */
  it('keeps the row when the delete fails', async () => {
    const onDelete = vi.fn(async () => false);
    renderPanel({ onDeleteConversation: onDelete });

    await screen.findAllByText('Auth refactor');
    fireEvent.click(screen.getAllByTitle('Delete')[0]);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Auth refactor')).toBeInTheDocument();
    expect(screen.getByText('Ship release')).toBeInTheDocument();
  });

  it('hides the delete entry when the container provides no handler', async () => {
    renderPanel();

    await screen.findAllByText('Auth refactor');
    expect(screen.queryByTitle('Delete')).not.toBeInTheDocument();
  });
});
