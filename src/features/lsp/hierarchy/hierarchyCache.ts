/**
 * 层级查询的结果缓存（同位置连按两次不重复打服务器）。
 *
 * 形态与 `hooks/lspCache.ts`（definition）一致：短 TTL + in-flight 去重 + 有界条目。
 * 与它的**唯一区别**：空结果也缓存。`implementation` / 反向 `definition` 的「无目标」
 * 是稳定事实（该位置没有实现 / 没有 trait），而连按两次键位是最常见的用户行为 ——
 * 不缓存空结果就等于每次按键都打一轮服务器。
 */
import type { HierarchyDirection, HierarchyResult } from '../types';

const CACHE_TTL_MS = 3000;
const MAX_CACHE_ENTRIES = 200;
const MAX_PENDING_ENTRIES = 50;
/** pending 上限条目数内允许的存活检查（防陈旧 pending 永久占位）。 */
const PENDING_STALE_MS = 30_000;

type CacheEntry = { data: HierarchyResult; ts: number };
type PendingEntry = { promise: Promise<HierarchyResult>; ts: number };

const resultCache = new Map<string, CacheEntry>();
const pendingCache = new Map<string, PendingEntry>();

export function hierarchyCacheKey(
  projectPath: string,
  direction: HierarchyDirection,
  uri: string,
  line: number,
  character: number,
): string {
  return `${projectPath}||${direction}||${uri}||${line}||${character}`;
}

/**
 * 取缓存或发起查询（同 key 的并发请求共享同一个 promise）。
 *
 * 失败**不缓存**：网络 / 会话错误可能瞬时，下一次按键应当重试；而「成功但没有目标」
 * 是事实，必须缓存。
 */
export function getOrFetchHierarchy(
  key: string,
  fetchFn: () => Promise<HierarchyResult>,
): Promise<HierarchyResult> {
  const cached = resultCache.get(key);
  if (cached) {
    if (Date.now() - cached.ts <= CACHE_TTL_MS) return Promise.resolve(cached.data);
    resultCache.delete(key);
  }

  const pending = pendingCache.get(key);
  if (pending && Date.now() - pending.ts <= PENDING_STALE_MS) return pending.promise;

  const promise = fetchFn()
    .then((result) => {
      pendingCache.delete(key);
      resultCache.set(key, { data: result, ts: Date.now() });
      while (resultCache.size > MAX_CACHE_ENTRIES) {
        const oldest = resultCache.keys().next().value;
        if (oldest === undefined) break;
        resultCache.delete(oldest);
      }
      return result;
    })
    .catch((err) => {
      pendingCache.delete(key);
      throw err;
    });

  for (const [k, entry] of pendingCache) {
    if (Date.now() - entry.ts > PENDING_STALE_MS) pendingCache.delete(k);
  }
  while (pendingCache.size >= MAX_PENDING_ENTRIES) {
    const oldest = pendingCache.keys().next().value;
    if (oldest === undefined) break;
    pendingCache.delete(oldest);
  }
  pendingCache.set(key, { promise, ts: Date.now() });
  return promise;
}

/** @internal test helper — clears module-level caches between tests. */
export function __resetHierarchyCachesForTests(): void {
  resultCache.clear();
  pendingCache.clear();
}
