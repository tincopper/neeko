// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IdleRefCountedCache } from '../idleRefCountedCache';

/**
 * 引用计数池的**身份**契约：`release` 必须只释放「本次 acquire 的那一份」。
 *
 * 历史缺陷（本文件用例 7 钉住）：`release(key)` 按 key 查当前条目 —— `invalidate`
 * 删条目后，下一个 `acquire` 会建**新条目**，而旧持有者的 `release(key)` 会把新条目
 * 减到 0 并提前销毁（正在使用的 client 被误杀）。修法是 `acquire` 返回句柄：
 * 释放绑定到具体条目，失效条目的句柄释放是 no-op。
 */
describe('IdleRefCountedCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should_reuse_the_same_value_while_referenced', () => {
    let creates = 0;
    const cache = new IdleRefCountedCache<string>({ destroyDelayMs: 1000 });

    const a = cache.acquire('go', () => {
      creates += 1;
      return 'client-1';
    });
    const b = cache.acquire('go', () => {
      creates += 1;
      return 'client-2';
    });

    expect(a.value).toBe('client-1');
    expect(b.value).toBe('client-1');
    expect(creates).toBe(1);
  });

  it('should_not_destroy_immediately_on_release_to_zero', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    cache.acquire('go', () => 'c1').release();

    expect(destroyed).toEqual([]);
    expect(cache.has('go')).toBe(true);
  });

  it('should_cancel_pending_destroy_when_reacquired', () => {
    const destroyed: string[] = [];
    let creates = 0;
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    cache
      .acquire('go', () => {
        creates += 1;
        return 'c1';
      })
      .release(); // schedule destroy

    // Re-acquire before timer fires (tab switch A → B)
    const again = cache.acquire('go', () => {
      creates += 1;
      return 'c2';
    });

    vi.advanceTimersByTime(1000);

    expect(again.value).toBe('c1');
    expect(creates).toBe(1);
    expect(destroyed).toEqual([]);
  });

  it('should_destroy_after_idle_delay_when_not_reacquired', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 500,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    cache.acquire('go', () => 'c1').release();

    vi.advanceTimersByTime(499);
    expect(destroyed).toEqual([]);
    expect(cache.has('go')).toBe(true);

    vi.advanceTimersByTime(1);
    expect(destroyed).toEqual(['go:c1']);
    expect(cache.has('go')).toBe(false);
  });

  // ── invalidate：值已坏（如 initialize 失败）⇒ 不得再被复用 ──

  /// `invalidate` 是「这个值已经坏了」的声明：取消 idle 计时器、**立即**销毁并
  /// 删条目（不等 15s 的宽限 —— 宽限是给「切 tab 再回来」的，不是给死 client 的）。
  /// 旧句柄随后的释放必须是 no-op，不得重复销毁。
  it('invalidate_destroys_immediately_and_stale_release_becomes_noop', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    const handle = cache.acquire('lua', () => 'dead-client');
    handle.release(); // 已排下 idle 销毁

    handle.invalidate();

    expect(destroyed).toEqual(['lua:dead-client']);
    expect(cache.has('lua')).toBe(false);

    // 旧句柄归还 + 计时器到期都不得再销毁一次（条目已不在表里）。
    handle.release();
    vi.advanceTimersByTime(1000);
    expect(destroyed).toEqual(['lua:dead-client']);
  });

  /// 仍被引用时 `invalidate` 也立即销毁（旧 client 已死，持有者本来就已失去 LSP）；
  /// 下一次 `acquire` 必须拿到**新建**的值，而不是死掉的那个。
  it('invalidate_with_live_references_destroys_once_and_next_acquire_creates_fresh', () => {
    const destroyed: string[] = [];
    let creates = 0;
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    const stale = cache.acquire('lua', () => {
      creates += 1;
      return 'dead-client';
    });
    expect(stale.value).toBe('dead-client');

    stale.invalidate(); // refCount 仍为 1
    expect(destroyed).toEqual(['lua:dead-client']);
    expect(cache.has('lua')).toBe(false);

    const fresh = cache.acquire('lua', () => {
      creates += 1;
      return 'fresh-client';
    });
    expect(fresh.value).toBe('fresh-client');
    expect(creates).toBe(2);

    // 旧句柄的归还是 no-op：新条目仍在被引用。
    stale.release();
    vi.advanceTimersByTime(1000);
    expect(destroyed).toEqual(['lua:dead-client']);
    expect(cache.has('lua')).toBe(true);

    fresh.release();
    vi.advanceTimersByTime(1000);
    expect(destroyed).toEqual(['lua:dead-client', 'lua:fresh-client']);
  });

  /// **回归钉（本文件的理由）**：失效条目的旧句柄归还，不得把同 key 的**新**条目
  /// 减到 0 并提前销毁 —— 那会让正在使用的 client 在 15s 后静默消失（波浪线不见）。
  it('stale_release_does_not_release_a_new_entry_for_the_same_key', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    // 文件 A 打开 → 拿到 client，initialize 失败 → 失效
    const fileA = cache.acquire('lua', () => 'dead-client');
    fileA.invalidate();
    expect(destroyed).toEqual(['lua:dead-client']);

    // 文件 B 打开 → 新建 client（仍被引用）
    const fileB = cache.acquire('lua', () => 'fresh-client');

    // 文件 A 的视图卸载 → 旧句柄归还（顺序与 B 的打开无关）
    fileA.release();
    vi.advanceTimersByTime(10_000);

    // B 的 client 必须活着：旧句柄的归还只影响它自己那一份。
    expect(destroyed).toEqual(['lua:dead-client']);
    expect(cache.has('lua')).toBe(true);

    fileB.release();
    vi.advanceTimersByTime(1000);
    expect(destroyed).toEqual(['lua:dead-client', 'lua:fresh-client']);
  });

  /// **同一原理的第二扇门**：失效也必须绑定身份。旧句柄的 `invalidate()` 不得删掉
  /// 同 key 的**新**条目 —— 否则某个慢 initialize 的迟到失败会当场杀掉刚建好的 client。
  it('stale_invalidate_does_not_destroy_a_new_entry_for_the_same_key', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    const stale = cache.acquire('lua', () => 'dead-client');
    stale.invalidate();
    expect(destroyed).toEqual(['lua:dead-client']);

    // 新一次打开：新 client 已入池并被引用
    const fresh = cache.acquire('lua', () => 'fresh-client');

    // 旧句柄的第二次失效（慢 initialize 迟到）必须 no-op
    stale.invalidate();
    expect(destroyed).toEqual(['lua:dead-client']);
    expect(cache.has('lua')).toBe(true);

    fresh.release();
    vi.advanceTimersByTime(1000);
    expect(destroyed).toEqual(['lua:dead-client', 'lua:fresh-client']);
  });

  it('release_is_idempotent', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    const a = cache.acquire('go', () => 'c1');
    cache.acquire('go', () => 'c1'); // 第二个引用
    a.release();
    a.release(); // 重复归还不得把别人的那一份减掉

    vi.advanceTimersByTime(1000);
    expect(destroyed).toEqual([]);
    expect(cache.has('go')).toBe(true);
  });

  /// 文件在 `initialize` 还在飞时就关掉（release 已排下 idle 销毁），失败随后才到 ——
  /// 仍必须能吊销条目，否则死 client 会活到宽限期结束。
  it('invalidate_after_release_still_destroys_the_entry', () => {
    const destroyed: string[] = [];
    const cache = new IdleRefCountedCache<string>({
      destroyDelayMs: 1000,
      onDestroy: (key, value) => destroyed.push(`${key}:${value}`),
    });

    const handle = cache.acquire('lua', () => 'client');
    handle.release(); // 已排下 idle 销毁
    handle.invalidate(); // 迟到失败：立即吊销
    vi.advanceTimersByTime(5000);

    expect(destroyed).toEqual(['lua:client']);
    expect(cache.has('lua')).toBe(false);
  });
});
