import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { SessionView } from '@/shared/types/liveSessions';
import { createSessionView } from '@/testing/factories';

import { useSessionListPagination } from '../useSessionListPagination';

function makeSessions(count: number): SessionView[] {
  return Array.from({ length: count }, (_, i) =>
    createSessionView({ sessionId: `s${i}`, title: `会话 ${i}` }),
  );
}

describe('useSessionListPagination', () => {
  it('初始只给一页，并给出剩余条数', () => {
    const sessions = makeSessions(5);
    const { result } = renderHook(() => useSessionListPagination(sessions, null, 2));

    expect(result.current.visibleSessions.map((s) => s.sessionId)).toEqual(['s0', 's1']);
    expect(result.current.remainingCount).toBe(3);
  });

  it('showMore 每次只加一页（页大小不变时回调引用稳定）', () => {
    const sessions = makeSessions(5);
    const { result, rerender } = renderHook(() => useSessionListPagination(sessions, null, 2));
    const showMore = result.current.showMore;

    act(() => showMore());
    expect(result.current.visibleSessions.map((s) => s.sessionId)).toEqual([
      's0',
      's1',
      's2',
      's3',
    ]);
    expect(result.current.remainingCount).toBe(1);

    rerender();
    expect(result.current.showMore).toBe(showMore);

    act(() => showMore());
    expect(result.current.remainingCount).toBe(0);
    expect(result.current.visibleSessions).toHaveLength(5);
  });

  it('条数增长时重置回第一页；条数减少时保持已展开条数', () => {
    let sessions = makeSessions(12);
    const { result, rerender } = renderHook(() => useSessionListPagination(sessions, null, 10));

    act(() => result.current.showMore());
    expect(result.current.visibleSessions).toHaveLength(12);

    sessions = [...makeSessions(1).map((s) => ({ ...s, sessionId: 'new' })), ...sessions];
    rerender();
    expect(result.current.visibleSessions).toHaveLength(10);
    expect(result.current.visibleSessions[0].sessionId).toBe('new');

    act(() => result.current.showMore());
    sessions = sessions.slice(0, 5);
    rerender();
    expect(result.current.visibleSessions).toHaveLength(5);
    expect(result.current.remainingCount).toBe(0);
  });

  it('当前前台会话在后续页时自动纳入可见范围，且不写脏已存分页', () => {
    const sessions = makeSessions(12);
    const { result, rerender } = renderHook(
      ({ active }: { active: SessionView | null }) => useSessionListPagination(sessions, active, 2),
      { initialProps: { active: createSessionView({ sessionId: 's10' }) } },
    );

    expect(result.current.visibleSessions).toHaveLength(11);
    expect(result.current.remainingCount).toBe(1);

    // 前台移走后回落到已展开页大小（active 可见性是派生值，没有写进分页 state）
    rerender({ active: null });
    expect(result.current.visibleSessions.map((s) => s.sessionId)).toEqual(['s0', 's1']);
    expect(result.current.remainingCount).toBe(10);
  });

  it('前台身份按 kind + sessionId 判定（同 id 的另一 kind 不算命中）', () => {
    const sessions = [
      ...Array.from({ length: 4 }, (_, i) => createSessionView({ sessionId: `t${i}` })),
      createSessionView({ sessionId: 'same', kind: 'terminal' }),
    ];
    const active = createSessionView({ sessionId: 'same', kind: 'chat' });
    const { result } = renderHook(() => useSessionListPagination(sessions, active, 2));

    expect(result.current.visibleSessions).toHaveLength(2);
    expect(result.current.remainingCount).toBe(3);
  });
});
