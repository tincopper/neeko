/**
 * `useLinearIssues`：Linear 账户级工作项的可用性 + 列表。
 *
 * 只 mock **api 层**（`shared/api/integrationsApi`）：状态与列表都是外部调用，
 * 在这一层替换即可，`invoke` 不必也不该 mock。
 *
 * 钉住的四条（反面都是真实坏行为）：
 * 1. 未配置 ⇒ **不发列表请求**（后端本来也不发匿名请求，前端不该先打一次）；
 * 2. 密钥无效 ⇒ 同样不请求；
 * 3. 已连接 ⇒ 拉一次并映射成 `TaskItem`；
 * 4. 状态命令异常 ⇒ 按不可用处理，不崩。
 *
 * **刷新绕过去重 / 失败保留 / loading·error 派生不在这里钉**：它们住在共享骨架
 * `useProviderFeed`，判据只在 `useProviderFeed.test.ts` 钉一次。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  linearStatus: vi.fn(),
  linearListWorkItems: vi.fn(),
}));

vi.mock('@/shared/api/integrationsApi', () => api);

import { flushMicrotasks } from '@/testing/async';

import { useLinearIssues } from '../useLinearIssues';

function issue(overrides: Record<string, unknown> = {}) {
  return {
    id: 'uuid-1',
    identifier: 'ENG-123',
    title: 'Fix login',
    state: 'In Progress',
    assignee: 'Tin',
    labels: ['bug'],
    createdAt: '2026-11-01T10:00:00Z',
    updatedAt: '2026-11-02T10:00:00Z',
    url: 'https://linear.app/x/issue/ENG-123',
    ...overrides,
  };
}

beforeEach(() => {
  api.linearStatus.mockReset();
  api.linearListWorkItems.mockReset();
  api.linearStatus.mockResolvedValue({ kind: 'connected', accountLabel: 'Tin' });
  api.linearListWorkItems.mockResolvedValue([]);
});

describe('useLinearIssues', () => {
  it('未配置时不发列表请求', async () => {
    api.linearStatus.mockResolvedValue({ kind: 'notConfigured', message: 'Not configured' });

    const { result } = renderHook(() => useLinearIssues());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.connected).toBe(false);
    expect(api.linearListWorkItems).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
  });

  it('密钥无效时同样不请求', async () => {
    api.linearStatus.mockResolvedValue({ kind: 'invalid', message: 'Linear API key is invalid' });

    const { result } = renderHook(() => useLinearIssues());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.connected).toBe(false);
    expect(api.linearListWorkItems).not.toHaveBeenCalled();
  });

  it('已连接时拉一次并映射成 TaskItem', async () => {
    api.linearListWorkItems.mockResolvedValue([issue(), issue({ identifier: 'ENG-124' })]);

    const { result } = renderHook(() => useLinearIssues());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.items).toHaveLength(2);
    expect(api.linearListWorkItems).toHaveBeenCalledTimes(1);
    expect(result.current.items[0].id).toBe('linear:issue:ENG-123');
    expect(result.current.items[0].source).toBe('linear');
    expect(result.current.items[0].stage).toBe('In Progress');
    expect(result.current.loading).toBe(false);
  });

  it('状态命令异常时按不可用处理，不崩', async () => {
    api.linearStatus.mockRejectedValue(new Error('boom'));

    const { result } = renderHook(() => useLinearIssues());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.connected).toBe(false);
    expect(api.linearListWorkItems).not.toHaveBeenCalled();
  });
});
