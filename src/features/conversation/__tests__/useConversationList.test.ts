import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useConversationList } from '@/features/conversation/hooks/useConversationList';
import type { ConversationMeta, ScanReport } from '@/features/conversation/types';
import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

const mockInvoke = vi.mocked(invoke);

function createMeta(id: string, overrides: Partial<ConversationMeta> = {}): ConversationMeta {
  return {
    id,
    nativeSessionId: id.split(':')[1] ?? id,
    agentId: id.split(':')[0] ?? 'unknown',
    title: `Conversation ${id}`,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    messageCount: 5,
    preview: 'A preview of the conversation',
    filePath: `/tmp/sessions/${id}.json`,
    projectPath: '/tmp/project',
    userTitle: null,
    tags: [],
    ...overrides,
  };
}

/** 扫描报告：wire 是 camelCase（Rust `#[serde(rename_all = "camelCase")]`）。 */
function scanReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    agentId: 'claude-code',
    sessionsFound: 0,
    errors: [],
    transcriptRoot: '/home/u/.claude/projects',
    rootExists: true,
    ...overrides,
  };
}

function pageOf(
  items: ConversationMeta[],
  overrides: Partial<{ total: number; offset: number; limit: number; hasMore: boolean }> = {},
) {
  return {
    items,
    total: overrides.total ?? items.length,
    offset: overrides.offset ?? 0,
    limit: overrides.limit ?? items.length,
    hasMore: overrides.hasMore ?? false,
  };
}

describe('useConversationList', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('returns empty array when projectId is null', async () => {
    const { result } = renderHook(() => useConversationList(null, true));

    // flush hook effect 内的 deferred setState（Promise.resolve().then）
    await act(async () => {});

    expect(result.current.conversations).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(false);
  });

  it('starts in loading when active with a project (skeleton spine)', async () => {
    mockInvoke.mockImplementation(async () => new Promise(() => {}));
    const { result } = renderHook(() => useConversationList('p1', true));
    // flush hook effect 内的 deferred setState
    await act(async () => {});
    expect(result.current.loading).toBe(true);
  });

  it('hydrates list before scan completes (fishbone)', async () => {
    const mockList: ConversationMeta[] = [
      createMeta('claude-code:1', { startedAt: 1000 }),
      createMeta('gemini:2', { startedAt: 2000 }),
    ];

    let resolveScan: (v: unknown) => void = () => {};
    const scanPromise = new Promise((resolve) => {
      resolveScan = resolve;
    });

    let listCalls = 0;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_conversations') {
        listCalls += 1;
        return pageOf(mockList);
      }
      if (cmd === 'scan_conversations') {
        await scanPromise;
        return [scanReport({ sessionsFound: 1 })];
      }
      return undefined;
    });

    const { result } = renderHook(() => useConversationList('p1', true));

    // After first list (hydrate), rows are visible while scan still pending.
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.conversations).toHaveLength(2);
    expect(result.current.refreshing).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(listCalls).toBeGreaterThanOrEqual(1);

    // Order: list first, then scan (not scan-then-list).
    const cmds = mockInvoke.mock.calls.map(([c]) => c);
    const firstList = cmds.indexOf('list_conversations');
    const firstScan = cmds.indexOf('scan_conversations');
    expect(firstList).toBeGreaterThanOrEqual(0);
    expect(firstScan).toBeGreaterThan(firstList);

    resolveScan([scanReport({ sessionsFound: 1 })]);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.conversations).toHaveLength(2);
    expect(result.current.total).toBe(2);
    expect(result.current.hasMore).toBe(false);
  });

  it('keeps loading true when hydrate is empty until scan finishes', async () => {
    let resolveScan: (v: unknown) => void = () => {};
    const scanPromise = new Promise((resolve) => {
      resolveScan = resolve;
    });

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_conversations') return pageOf([]);
      if (cmd === 'scan_conversations') {
        await scanPromise;
        return [];
      }
      return undefined;
    });

    const { result } = renderHook(() => useConversationList('p1', true));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.refreshing).toBe(true);
    // Empty cache: stay in hard-loading so UI shows skeleton, not "No conversations yet".
    expect(result.current.conversations).toEqual([]);
    expect(result.current.loading).toBe(true);

    resolveScan([]);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it('filters by agentId when provided', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'list_conversations') return pageOf([]);
      return undefined;
    });

    renderHook(() => useConversationList('p1', true, 'claude-code'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockInvoke).toHaveBeenCalledWith('scan_conversations', {
      agentId: undefined,
      projectId: 'p1',
    });
    expect(mockInvoke).toHaveBeenCalledWith(
      'list_conversations',
      expect.objectContaining({
        // 范围是单值判别联合：项目级显式声明，没有「两个可选过滤参数」并存。
        scope: { kind: 'project', projectId: 'p1' },
        agentId: 'claude-code',
        offset: 0,
        limit: 40,
      }),
    );
  });

  it('passes projectId on scan for project-scoped discovery', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'list_conversations') return pageOf([]);
      return undefined;
    });

    renderHook(() => useConversationList('p1', true));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockInvoke).toHaveBeenCalledWith('scan_conversations', {
      agentId: undefined,
      projectId: 'p1',
    });
  });

  it('forceRefresh re-scans even within throttle window', async () => {
    const firstList: ConversationMeta[] = [createMeta('claude-code:1')];
    const secondList: ConversationMeta[] = [createMeta('claude-code:1'), createMeta('gemini:2')];

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'list_conversations') {
        const calls = mockInvoke.mock.calls.filter(([c]) => c === 'list_conversations').length;
        return pageOf(calls <= 2 ? firstList : secondList);
      }
      return undefined;
    });

    const { result } = renderHook(() => useConversationList('p1', true));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.conversations).toHaveLength(1);

    await act(async () => {
      await result.current.forceRefresh();
    });

    expect(result.current.conversations).toHaveLength(2);
  });

  it('loadMore appends next page without rescanning', async () => {
    const page0 = [createMeta('claude-code:1'), createMeta('claude-code:2')];
    const page1 = [createMeta('claude-code:3')];
    let listCalls = 0;

    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'scan_conversations') return [];
      if (cmd === 'list_conversations') {
        listCalls += 1;
        const offset = Number(args?.offset ?? 0);
        if (offset === 0) {
          return pageOf(page0, { total: 3, hasMore: true, limit: 40 });
        }
        return pageOf(page1, { total: 3, offset, hasMore: false, limit: 40 });
      }
      return undefined;
    });

    const { result } = renderHook(() => useConversationList('p1', true));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.refreshing).toBe(false);
    expect(result.current.conversations).toHaveLength(2);
    expect(result.current.hasMore).toBe(true);

    const scanCallsBefore = mockInvoke.mock.calls.filter(
      ([c]) => c === 'scan_conversations',
    ).length;

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.conversations.map((c) => c.id)).toEqual([
      'claude-code:1',
      'claude-code:2',
      'claude-code:3',
    ]);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.total).toBe(3);
    const scanCallsAfter = mockInvoke.mock.calls.filter(([c]) => c === 'scan_conversations').length;
    expect(scanCallsAfter).toBe(scanCallsBefore);
    expect(listCalls).toBeGreaterThanOrEqual(3); // hydrate + post-scan + loadMore
  });

  it('keeps previous rows when scan fails after hydrate', async () => {
    const mockList: ConversationMeta[] = [createMeta('claude-code:1')];
    let listCalls = 0;

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_conversations') {
        listCalls += 1;
        return pageOf(mockList);
      }
      if (cmd === 'scan_conversations') {
        throw new Error('scan boom');
      }
      return undefined;
    });

    const { result } = renderHook(() => useConversationList('p1', true));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.refreshing).toBe(false);

    await act(async () => {});

    expect(result.current.conversations).toHaveLength(1);
    expect(result.current.error).toMatch(/scan boom/);
    expect(listCalls).toBeGreaterThanOrEqual(1);
  });

  it('handles total invoke failure with empty list when no prior rows', async () => {
    mockInvoke.mockRejectedValue(new Error('Network error'));

    const { result } = renderHook(() => useConversationList('p1', true));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(false);

    expect(result.current.conversations).toEqual([]);
    expect(result.current.error).toBeTruthy();
  });

  it('does not load when isActive is false', async () => {
    renderHook(() => useConversationList('p1', false));

    // flush hook effect 内的 deferred setState（isActive=false 分支同样会 reset）
    await act(async () => {});

    expect(mockInvoke).not.toHaveBeenCalled();
  });
});
