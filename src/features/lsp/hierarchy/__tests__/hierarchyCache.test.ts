// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HierarchyResult } from '../../types';
import {
  __resetHierarchyCachesForTests,
  getOrFetchHierarchy,
  hierarchyCacheKey,
} from '../hierarchyCache';

function result(uri: string): HierarchyResult {
  return {
    role: 'interface',
    targets: [{ uri, line: 0, character: 0, preview: '' }],
    truncated: false,
  };
}

const EMPTY: HierarchyResult = { role: 'interface', targets: [], truncated: false };

describe('hierarchyCache', () => {
  beforeEach(() => {
    __resetHierarchyCachesForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('同 key 第二次命中缓存（不再请求）', async () => {
    const fetchFn = vi.fn(async () => result('file:///a.rs'));
    const key = hierarchyCacheKey('/p', 'forward', 'file:///a.rs', 1, 2);

    const first = await getOrFetchHierarchy(key, fetchFn);
    const second = await getOrFetchHierarchy(key, fetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('空结果也缓存（连按两次不重复打服务器）', async () => {
    const fetchFn = vi.fn(async () => EMPTY);
    const key = hierarchyCacheKey('/p', 'reverse', 'file:///a.rs', 1, 2);

    await getOrFetchHierarchy(key, fetchFn);
    await getOrFetchHierarchy(key, fetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('并发同 key 共享同一个 promise', async () => {
    const fetchFn = vi.fn(async () => result('file:///a.rs'));
    const key = hierarchyCacheKey('/p', 'forward', 'file:///a.rs', 1, 2);

    const [a, b] = await Promise.all([
      getOrFetchHierarchy(key, fetchFn),
      getOrFetchHierarchy(key, fetchFn),
    ]);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('方向进 key：正反向互不污染', async () => {
    const fetchFn = vi.fn(async () => result('file:///a.rs'));
    await getOrFetchHierarchy(hierarchyCacheKey('/p', 'forward', 'file:///a.rs', 1, 2), fetchFn);
    await getOrFetchHierarchy(hierarchyCacheKey('/p', 'reverse', 'file:///a.rs', 1, 2), fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('失败不缓存（下一次按键必须能重试）', async () => {
    const fetchFn = vi
      .fn<() => Promise<HierarchyResult>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(result('file:///a.rs'));
    const key = hierarchyCacheKey('/p', 'forward', 'file:///a.rs', 1, 2);

    await expect(getOrFetchHierarchy(key, fetchFn)).rejects.toThrow('boom');
    await expect(getOrFetchHierarchy(key, fetchFn)).resolves.toMatchObject({
      targets: [{ uri: 'file:///a.rs' }],
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('TTL 过期后重新请求', async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async () => result('file:///a.rs'));
    const key = hierarchyCacheKey('/p', 'forward', 'file:///a.rs', 1, 2);

    await getOrFetchHierarchy(key, fetchFn);
    vi.advanceTimersByTime(3001);
    await getOrFetchHierarchy(key, fetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
