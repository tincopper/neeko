/**
 * `useLinearIssues`：Linear 账户级工作项的可用性 + 列表。
 *
 * 只 mock **api 层**（`shared/api/integrationsApi`）：状态与列表都是外部调用，
 * 在这一层替换即可，`invoke` 不必也不该 mock。
 *
 * 钉住的四条（反面都是真实坏行为）：
 * 1. 未配置 ⇒ **不发列表请求**（后端本来也不发匿名请求，前端不该先打一次）；
 * 2. 已连接 ⇒ 拉一次并映射成 `TaskItem`；
 * 3. 刷新（显式动作）重拉；
 * 4. 失败保留旧列表（一次抖动不该清空看板）。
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

  it('刷新重拉一次', async () => {
    const { result } = renderHook(() => useLinearIssues());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.linearListWorkItems).toHaveBeenCalledTimes(1);

    act(() => result.current.refresh());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.linearListWorkItems).toHaveBeenCalledTimes(2);
  });

  it('失败保留旧列表并给可读错误', async () => {
    api.linearListWorkItems.mockResolvedValueOnce([issue()]);
    const { result } = renderHook(() => useLinearIssues());
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.items).toHaveLength(1);

    api.linearListWorkItems.mockRejectedValueOnce('network down');
    act(() => result.current.refresh());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.error).toBe('network down');
    expect(result.current.items).toHaveLength(1);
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
