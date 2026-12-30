// @vitest-environment node
/**
 * 两级缓存的**失效 / 复用 / 在途合并**契约。
 *
 * 断言的是行为（`load` 被调几次、返回的是不是同一个 promise），不是内部字段 ——
 * 这样把缓存实现换成别的结构也不会让用例变成「对实现的复述」。
 */
import { describe, expect, it, vi } from 'vitest';

import type { HierarchyResult } from '@/features/lsp';

import { DocumentSymbolCache, HIERARCHY_LENS_CACHE_MAX, LineResultCache } from '../hierarchyCaches';

const EMPTY: HierarchyResult = { role: 'interface', targets: [], truncated: false };

describe('DocumentSymbolCache（单槽，键 = 文档代）', () => {
  it('同代复用同一次往返', async () => {
    const cache = new DocumentSymbolCache();
    const load = vi.fn(async () => ['sym']);
    const a = cache.get(1, load);
    const b = cache.get(1, load);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
    await expect(a).resolves.toEqual(['sym']);
  });

  it('换代重取（编辑即失效）', async () => {
    const cache = new DocumentSymbolCache();
    const load = vi.fn(async () => ['sym']);
    await cache.get(1, load);
    await cache.get(2, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('失败不缓存：同一代再问一次会重新发起', async () => {
    const cache = new DocumentSymbolCache();
    const load = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(['sym']);

    await expect(cache.get(1, load)).rejects.toThrow('boom');
    // 槽位已清：下一轮同代重试。
    await expect(cache.get(1, load)).resolves.toEqual(['sym']);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('LineResultCache（键 = 文档代|行|列）', () => {
  it('同代同位置复用（缓存的是在途 promise ⇒ 并发轮次共享一次往返）', async () => {
    const cache = new LineResultCache();
    const load = vi.fn(async () => EMPTY);
    const a = cache.get(1, 3, 7, load);
    const b = cache.get(1, 3, 7, load);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
    await a;
  });

  it('不同位置各自一次往返', async () => {
    const cache = new LineResultCache();
    const load = vi.fn(async () => EMPTY);
    await cache.get(1, 3, 7, load);
    await cache.get(1, 4, 7, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('retain 同代不清表（滚动复用）', async () => {
    const cache = new LineResultCache();
    const load = vi.fn(async () => EMPTY);
    await cache.get(1, 3, 7, load);
    cache.retain(1);
    await cache.get(1, 3, 7, load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('retain 换代即整表清空（旧代条目不再占用内存）', async () => {
    const cache = new LineResultCache();
    const load = vi.fn(async () => EMPTY);
    await cache.get(1, 3, 7, load);
    cache.retain(2);
    await cache.get(2, 3, 7, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('clear 后重新发起（卸载 / 显式失效）', async () => {
    const cache = new LineResultCache();
    const load = vi.fn(async () => EMPTY);
    await cache.get(1, 3, 7, load);
    cache.clear();
    await cache.get(1, 3, 7, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('失败不占位：瞬时错误下一次仍要能重试', async () => {
    const cache = new LineResultCache();
    const load = vi
      .fn<() => Promise<HierarchyResult | null>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(EMPTY);

    await expect(cache.get(1, 3, 7, load)).rejects.toThrow('boom');
    await expect(cache.get(1, 3, 7, load)).resolves.toBe(EMPTY);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('超过上限按插入序淘汰最旧条目', async () => {
    const cache = new LineResultCache(2);
    const load = vi.fn(async () => EMPTY);
    await cache.get(1, 0, 0, load);
    await cache.get(1, 1, 0, load);
    await cache.get(1, 2, 0, load);
    expect(load).toHaveBeenCalledTimes(3);

    // 最旧的 (0,0) 已被淘汰 → 重查；最近的两条仍命中。
    await cache.get(1, 1, 0, load);
    await cache.get(1, 2, 0, load);
    expect(load).toHaveBeenCalledTimes(3);

    // 重插 (0,0) 挤掉此刻最旧的 (1,0)：淘汰按插入序，不是按行号。
    await cache.get(1, 0, 0, load);
    expect(load).toHaveBeenCalledTimes(4);
    await cache.get(1, 0, 0, load);
    await cache.get(1, 2, 0, load);
    expect(load).toHaveBeenCalledTimes(4);
    await cache.get(1, 1, 0, load);
    expect(load).toHaveBeenCalledTimes(5);
  });

  it('默认上限是导出的常量（与调度器共用同一份）', async () => {
    const cache = new LineResultCache();
    const load = vi.fn(async () => EMPTY);
    for (let i = 0; i <= HIERARCHY_LENS_CACHE_MAX; i += 1) await cache.get(1, i, 0, load);
    // 第 MAX+1 条挤掉最旧一条 → 最旧的再问一次会重新发起。
    const before = load.mock.calls.length;
    await cache.get(1, 0, 0, load);
    expect(load.mock.calls.length).toBe(before + 1);
    // 未被挤掉的最新一条仍命中。
    await cache.get(1, HIERARCHY_LENS_CACHE_MAX, 0, load);
    expect(load.mock.calls.length).toBe(before + 1);
  });
});
