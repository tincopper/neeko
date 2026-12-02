/**
 * Ref-counted cache that delays destruction after the last release.
 *
 * Used so that switching tabs of the same language (unmount A → mount B)
 * reuses the same value instead of destroy+recreate, which was a major
 * cost in go-to-definition cross-file navigation.
 *
 * # 为什么 `acquire` 返回句柄，而不是裸值 + `release(key)`
 *
 * 两条生命周期操作都必须**绑定到本次取到的那一份**：
 *
 * - `release`：按 key 归还时，若条目已被失效删除、同 key 又建了新条目，
 *   旧持有者会把**新条目**减到 0 并提前销毁 —— 正在使用的值在 idle 宽限期后静默消失
 *   （实测形态：切 tab 后波浪线不见）。
 * - `invalidate`：同理 —— 一个慢 `initialize` 的迟到失败若按 key 失效，会当场删掉
 *   刚建好的新条目（该 key 的 client 变成"永远起不来"）。
 *
 * 句柄持有条目引用，两条操作都先在**自己那份**上判定再落到池：
 * 已失效的条目、已归还的句柄一律 no-op，永不碰到同 key 的新一代条目。
 *
 * `release` 与 `invalidate` **不互斥**：文件可能在 `initialize` 还在飞时就关掉
 * （`release` 已排下 idle 销毁），随后失败才到 —— 那时仍必须能吊销条目，
 * 否则死 client 会活到宽限期结束。
 */

export interface IdleRefCountedCacheOptions<T> {
  /** How long to keep an unreferenced entry before destroying it. */
  destroyDelayMs: number;
  /** Called when an idle entry is finally destroyed (also for `invalidate`). */
  onDestroy?: (key: string, value: T) => void;
}

/** `acquire` 的返回值：值 + 两条**绑定身份**的生命周期操作（各自幂等、互斥）。 */
export interface CacheHandle<T> {
  readonly value: T;
  /**
   * 归还本次 acquire（归零后按 `destroyDelayMs` 延迟销毁）。
   * 重复调用、或已 `invalidate` / 条目已被清除时是 no-op。
   */
  release(): void;
  /**
   * 声明本次取到的值已坏（如 `initialize` 失败）：**立即**销毁并摘除条目 ——
   * 宽限期是给「切 tab 再回来」的，不是给死值的。重复调用 / 已 `release` 时是 no-op。
   */
  invalidate(): void;
}

interface Entry<T> {
  value: T;
  refCount: number;
  destroyTimer: ReturnType<typeof setTimeout> | null;
  /** 已被 `invalidate` / `clear` 销毁：任何迟到的句柄操作都必须 no-op。 */
  dead: boolean;
}

export class IdleRefCountedCache<T> {
  private entries = new Map<string, Entry<T>>();
  private readonly destroyDelayMs: number;
  private readonly onDestroy?: (key: string, value: T) => void;

  constructor(options: IdleRefCountedCacheOptions<T>) {
    this.destroyDelayMs = options.destroyDelayMs;
    this.onDestroy = options.onDestroy;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * Get or create a value and increment its refcount.
   * Cancels any pending idle destroy for the key.
   */
  acquire(key: string, create: () => T): CacheHandle<T> {
    let entry = this.entries.get(key);

    if (entry?.destroyTimer) {
      clearTimeout(entry.destroyTimer);
      entry.destroyTimer = null;
    }

    if (!entry) {
      entry = { value: create(), refCount: 0, destroyTimer: null, dead: false };
      this.entries.set(key, entry);
    }

    entry.refCount += 1;

    return this.handleOf(key, entry);
  }

  /** Immediate teardown of all entries (e.g. app shutdown / test reset). */
  clear(): void {
    for (const [key, entry] of this.entries) {
      if (entry.destroyTimer) clearTimeout(entry.destroyTimer);
      entry.dead = true;
      this.onDestroy?.(key, entry.value);
    }
    this.entries.clear();
  }

  /**
   * 铸造一条句柄。两个幂等位各管一件事：
   * - `released`（每次 acquire 独立）：重复归还不重复减计数；
   * - `entry.dead`（条目级）：失效/清除之后，任何迟到的归还或再次失效都是 no-op。
   */
  private handleOf(key: string, entry: Entry<T>): CacheHandle<T> {
    let released = false;

    return {
      value: entry.value,
      release: () => {
        if (released) return;
        released = true;
        this.releaseEntry(key, entry);
      },
      invalidate: () => {
        this.invalidateEntry(key, entry);
      },
    };
  }

  /** 只释放 `entry` 那一份；条目已失效 / 已被替换时直接返回。 */
  private releaseEntry(key: string, entry: Entry<T>): void {
    if (entry.dead) return;

    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount > 0) return;

    if (entry.destroyTimer) clearTimeout(entry.destroyTimer);
    entry.destroyTimer = setTimeout(() => {
      // 计时器期间可能被 invalidate / clear（`dead`）或被同 key 的新条目替换。
      if (entry.dead) return;
      if (this.entries.get(key) !== entry) return;
      if (entry.refCount > 0) return;

      this.entries.delete(key);
      entry.destroyTimer = null;
      entry.dead = true;
      this.onDestroy?.(key, entry.value);
    }, this.destroyDelayMs);
  }

  /**
   * 立即销毁 `entry` 并摘除条目。
   *
   * **身份闸**（`this.entries.get(key) !== entry`）：条目已被清除 / 替换时只置 `dead`，
   * 不做第二次 `onDestroy`、也不删别人的条目。
   */
  private invalidateEntry(key: string, entry: Entry<T>): void {
    if (entry.dead) return;
    entry.dead = true;

    if (entry.destroyTimer) {
      clearTimeout(entry.destroyTimer);
      entry.destroyTimer = null;
    }
    // 只有「自己仍是该 key 当前条目」时才摘除 —— 否则删的是新一代条目。
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    this.onDestroy?.(key, entry.value);
  }
}
