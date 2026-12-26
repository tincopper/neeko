/**
 * `useProviderFeed`：三个外部 provider（GitHub PR / GitLab MR / Linear issue）共用的**唯一**
 * 读路径骨架。去重、按槽分桶、失败保留、loading/error 派生都在这里 —— 三个 provider 各抄
 * 一遍时，这三处每处都能独立写错且「看起来在工作」，所以判据只在这里钉一次。
 *
 * provider 各自的**配置**（探测门控、偏好开关、参数与映射）不归本文件，见
 * `useGithubPrs.test.ts` / `useGitlabMrs.test.ts` / `useLinearIssues.test.ts`。
 *
 * 钉住的契约（反面都是一类真实坏行为）：
 * 1. 前置条件不成立（`ready` / `visible` / `slot`）⇒ **一次都不发请求**；
 * 2. 就绪后只拉一次；**重复渲染与 `ready` 抖动都不重拉**（去重判据是「上一次已发出」）；
 * 3. `refresh()` 绕过去重（显式动作必须拿到新数据）；
 * 4. 失败**同槽保留旧列表**、**跨槽必须清空**（旧列表属于别人，留着就是串台）；
 * 5. 槽位切换时旧槽结果**不得**出现在新槽上；**迟到**的旧槽结果必须丢弃（竞态）；
 * 6. `loading` / `error` 的派生：请求在飞时不说「失败」，未就绪时不说「加载中」。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deferred, flushMicrotasks } from '@/testing/async';

import { useProviderFeed } from '../useProviderFeed';

const fetchItems = vi.hoisted(() => vi.fn<() => Promise<string[]>>());
const describeError = vi.hoisted(() => vi.fn<(err: unknown, fallback: string) => string>());

const FALLBACK = 'Failed to load';

interface FeedProps {
  slot: string | null;
  ready: boolean;
  visible: boolean;
  /** 覆盖 `fetch`（用来模拟消费侧没 `useCallback`、引用每轮都换）。 */
  fetchImpl?: () => Promise<string[]>;
}

function useFeed(props: FeedProps) {
  return useProviderFeed<string>({
    slot: props.slot,
    ready: props.ready,
    visible: props.visible,
    fetch: props.fetchImpl ?? fetchItems,
    fallbackError: FALLBACK,
    describeError,
  });
}

const READY: FeedProps = { slot: 'slot-a', ready: true, visible: true };

/** 让一轮 effect → fetch → 落地的链路推进完（全链路都是微任务）。 */
async function settle(): Promise<void> {
  await act(async () => {
    await flushMicrotasks();
  });
}

beforeEach(() => {
  fetchItems.mockReset();
  describeError.mockReset();
  fetchItems.mockResolvedValue(['item']);
  describeError.mockImplementation((_err, fallback) => fallback);
});

describe('useProviderFeed — 前置条件门控', () => {
  it('未就绪（ready=false）⇒ 不发请求，items 为空且引用稳定', async () => {
    const { result, rerender } = renderHook(useFeed, {
      initialProps: { ...READY, ready: false } satisfies FeedProps,
    });
    await settle();

    expect(fetchItems).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
    // 未就绪时每次 render 必须给同一个数组引用：下游 memo 才有意义
    const firstRef = result.current.items;
    rerender({ ...READY, ready: false });
    expect(result.current.items).toBe(firstRef);
    // 未就绪不是「加载中」：没有请求在飞，loading 为 true 就是谎报
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('没有身份（slot=null）⇒ 不发请求', async () => {
    const { result } = renderHook(useFeed, {
      initialProps: { ...READY, slot: null } satisfies FeedProps,
    });
    await settle();

    expect(fetchItems).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
  });

  it('页面不可见 ⇒ 不发请求；变为可见后拉一次', async () => {
    const { result, rerender } = renderHook(useFeed, {
      initialProps: { ...READY, visible: false } satisfies FeedProps,
    });
    await settle();
    expect(fetchItems).not.toHaveBeenCalled();

    rerender({ ...READY, visible: true });
    await settle();
    expect(fetchItems).toHaveBeenCalledTimes(1);
    expect(result.current.items).toEqual(['item']);
  });
});

describe('useProviderFeed — 拉取与去重', () => {
  it('就绪后拉一次，结果落到 items，loading 归零', async () => {
    const { result } = renderHook(useFeed, { initialProps: READY });
    // 请求在飞：说「加载中」，且此时不携带任何旧错误
    expect(result.current.loading).toBe(true);
    expect(result.current.error).toBeNull();

    await settle();
    expect(fetchItems).toHaveBeenCalledTimes(1);
    expect(result.current.items).toEqual(['item']);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('`fetch` 引用每轮都换（消费侧没 useCallback）也不重拉', async () => {
    // 去重判据是「上一次**已发出**的请求」而不是「上一次落地的结果」：依赖身份变了
    // （effect 会重跑）也不能再发一次 —— 否则开关反复 / 渲染抖动都会打外部进程。
    const altFetch = vi.fn(() => Promise.resolve(['item']));
    const newFetchIdentity = () => () => altFetch();
    const { rerender } = renderHook(useFeed, {
      initialProps: { ...READY, fetchImpl: newFetchIdentity() } satisfies FeedProps,
    });
    await settle();

    rerender({ ...READY, fetchImpl: newFetchIdentity() });
    rerender({ ...READY, fetchImpl: newFetchIdentity() });
    await settle();

    // 依赖身份变了三次，但只允许发一次
    expect(altFetch).toHaveBeenCalledTimes(1);
  });

  it('ready 抖动（关→开）不重拉，直接复用上一次的结果', async () => {
    const { result, rerender } = renderHook(useFeed, { initialProps: READY });
    await settle();
    expect(result.current.items).toEqual(['item']);

    rerender({ ...READY, ready: false });
    expect(result.current.items).toEqual([]); // 未就绪不展示（缓存不清，只是不显示）

    rerender(READY);
    await settle();
    // 开关反复不该打外部进程：这正是「关掉不清缓存」的判据
    expect(fetchItems).toHaveBeenCalledTimes(1);
    expect(result.current.items).toEqual(['item']);
  });

  it('refresh 绕过去重再拉一次', async () => {
    const { result } = renderHook(useFeed, { initialProps: READY });
    await settle();
    expect(fetchItems).toHaveBeenCalledTimes(1);

    act(() => result.current.refresh());
    await settle();

    expect(fetchItems).toHaveBeenCalledTimes(2);
  });
});

describe('useProviderFeed — 失败与错误派生', () => {
  it('同槽失败保留旧列表，并把可读原因挂到 error', async () => {
    const { result } = renderHook(useFeed, { initialProps: READY });
    await settle();
    expect(result.current.items).toEqual(['item']);

    fetchItems.mockRejectedValueOnce('network down');
    act(() => result.current.refresh());
    await settle();

    expect(result.current.error).toBe(FALLBACK);
    // 一次抖动不该清空看板：旧列表仍在
    expect(result.current.items).toEqual(['item']);
    expect(result.current.loading).toBe(false);
  });

  it('describeError 收到原始 rejection 与兜底文案（原文不改写）', async () => {
    fetchItems.mockRejectedValueOnce('network down');
    renderHook(useFeed, { initialProps: READY });
    await settle();

    expect(describeError).toHaveBeenCalledWith('network down', FALLBACK);
  });

  it('首次就失败 ⇒ 空列表 + 错误（没有旧结果可保留）', async () => {
    fetchItems.mockRejectedValueOnce(new Error('boom'));
    const { result } = renderHook(useFeed, { initialProps: READY });
    await settle();

    expect(result.current.items).toEqual([]);
    expect(result.current.error).toBe(FALLBACK);
  });

  it('跨槽失败必须清空：旧列表属于别的身份', async () => {
    const { result, rerender } = renderHook(useFeed, { initialProps: READY });
    await settle();
    expect(result.current.items).toEqual(['item']);

    fetchItems.mockRejectedValueOnce('network down');
    rerender({ ...READY, slot: 'slot-b' });
    await settle();

    expect(result.current.items).toEqual([]);
    expect(result.current.error).toBe(FALLBACK);
  });
});

describe('useProviderFeed — 槽位与竞态', () => {
  it('换槽后旧槽结果不显示：加载中给空列表，新结果落地才展示', async () => {
    const { result, rerender } = renderHook(useFeed, { initialProps: READY });
    await settle();
    expect(result.current.items).toEqual(['item']);

    fetchItems.mockResolvedValueOnce(['other']);
    rerender({ ...READY, slot: 'slot-b' });

    // 新槽还没有结果：不能拿旧槽的列表顶上去（否则切 worktree 会看到上一个单元的 PR）
    expect(result.current.items).toEqual([]);
    expect(result.current.loading).toBe(true);

    await settle();
    expect(result.current.items).toEqual(['other']);
  });

  it('迟到的旧槽结果必须丢弃（旧请求最后落地，不许覆盖新槽结果）', async () => {
    const slowA = deferred<string[]>();
    const fastB = deferred<string[]>();
    fetchItems.mockReturnValueOnce(slowA.promise).mockReturnValueOnce(fastB.promise);

    const { result, rerender } = renderHook(useFeed, { initialProps: READY });
    await act(async () => {
      await flushMicrotasks();
    }); // 槽 A 的请求已发出，未落地

    rerender({ ...READY, slot: 'slot-b' });
    await act(async () => {
      await flushMicrotasks();
    }); // 槽 B 的请求已发出，未落地

    // 新槽先落地：看板必须有数据
    await act(async () => {
      fastB.resolve(['fresh-b']);
      await flushMicrotasks();
    });
    expect(result.current.items).toEqual(['fresh-b']);

    // 旧槽**最后**才落地：它的结果属于别人，写进来就会把上面的结果覆盖掉
    // （表现为「看板突然空了且一直加载中」）。effect cleanup 已 cancel，必须丢弃。
    await act(async () => {
      slowA.resolve(['stale-a']);
      await flushMicrotasks();
    });
    expect(result.current.items).toEqual(['fresh-b']);
    expect(result.current.loading).toBe(false);
  });

  it('请求在飞时旧错误自动隐去（同时说「失败」和「加载中」自相矛盾）', async () => {
    const { result } = renderHook(useFeed, { initialProps: READY });
    await settle();

    fetchItems.mockRejectedValueOnce('network down');
    act(() => result.current.refresh());
    await settle();
    expect(result.current.error).toBe(FALLBACK);

    // 再刷一次：新请求在飞时不能继续显示上一次的错误
    fetchItems.mockResolvedValueOnce(['recovered']);
    act(() => result.current.refresh());
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);

    await settle();
    expect(result.current.items).toEqual(['recovered']);
    expect(result.current.error).toBeNull();
  });
});
