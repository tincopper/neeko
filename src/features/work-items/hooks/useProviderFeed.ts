/**
 * 外部 Provider 读路径的**唯一骨架**（可用性探测 + 按槽位分桶的列表 + 刷新代数）。
 *
 * # 为什么要有它
 *
 * Tasks 面板有三个外部 provider（GitHub PR / GitLab MR / Linear issue）。它们共享一条
 * 完全相同的因果链：
 *
 * ```
 * probe(可用性) ──┐
 * enabled(偏好) ──┼─→ 都成立才发请求 ──→ 结果按「槽位」存 ──→ loading/error 全部派生
 * visible(可见) ──┘                       (WorkspaceSession#key / 账户)
 * ```
 *
 * 三个 hook 各写一遍时，漂移是必然的：去重判据（`lastRequest` vs `lastEpoch`）、失败
 * 保留旧列表的条件（同槽保留 / 跨槽清空）、`loading` 的算法（结果序号 vs 空值）三处
 * 每处都能独立写错，而且写错了照样「看起来在工作」。本模块把这条链收成一份，
 * 新增第四个 provider 只加配置、不改骨架（`githubPr.ts` 文件头里记的那笔债）。
 *
 * # 槽位（slot）是**身份**，不是「上一次的值」
 *
 * GitHub / GitLab 的列表属于某个 Workspace 单元，Linear 的属于账户。槽位不匹配 = 这份
 * 结果不属于当前身份，必须当作「还没有结果」：否则切 worktree 会看到上一个单元的 PR。
 * 失败时**同槽**保留旧列表（一次网络抖动不该清空看板），跨槽则必须清空。
 *
 * # 纯派生，不写同步 setState
 *
 * `loading` / `error` / `items` 全部由 `(fetched, epoch, slot)` 算出来，effect 里只写
 * 「落地的那份结果」。这样既不会多一轮渲染，也不会被「effect 里同步 setState 会级联
 * 渲染」的 lint 拦下。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** 一次落地的列表结果。 */
interface FeedState<T> {
  /** 这份结果属于哪个身份（Workspace key / 账户 id）。 */
  slot: string;
  /** 请求序号：比当前 epoch 旧 ⇒ 正在拉新一轮，旧结果不再代表现状。 */
  epoch: number;
  items: T[];
  error: string | null;
}

/** 空列表的**稳定**引用：未启用 / 不可用时每次 render 返回同一个数组，下游 `memo` 才有意义。 */
const NO_ITEMS: readonly never[] = [];

export interface ProviderFeedConfig<T> {
  /**
   * 当前身份槽位；`null` = 还没有身份（无激活项目 / 未连接），此时不发请求。
   *
   * 传字符串而不是对象：它同时是 effect 依赖与结果比对键，两个用途都要求稳定值。
   */
  slot: string | null;
  /** 前置条件是否成立（开关已开 / 探测已 ready / 密钥已配置）。 */
  ready: boolean;
  /** 页面是否可见（`VisibilityScope` 契约：隐藏态不打外部进程）。 */
  visible: boolean;
  /** 拉一次数据。抛错即失败（文案由 `fallbackError` 兜底）。 */
  fetch: () => Promise<T[]>;
  /** 失败且后端什么也没说时的兜底文案。 */
  fallbackError: string;
  /** 错误原文 → 可读句子（统一走 `invokeErrorMessage`，不在每个 hook 里各写一份）。 */
  describeError: (err: unknown, fallback: string) => string;
}

export interface ProviderFeed<T> {
  /** 真正可以混入看板的条目（未就绪 / 属于别的槽位时是空数组）。 */
  items: T[];
  loading: boolean;
  /** 读失败原因（可读句子）；`items` 保留上一次同槽的成功结果。 */
  error: string | null;
  /** 显式重拉：自增代数，绕过去重。 */
  refresh: () => void;
}

/**
 * 驱动一条 provider 读路径。
 *
 * 去重判据是「**上一次已发出**的请求」而不是「上一次落地的结果」：请求在飞时结果还是
 * 旧的，用结果去重会导致重复发请求（开关反复勾选 / 可见性抖动）。
 */
export function useProviderFeed<T>(config: ProviderFeedConfig<T>): ProviderFeed<T> {
  const { slot, ready, visible, fetch, fallbackError, describeError } = config;
  const [fetched, setFetched] = useState<FeedState<T> | null>(null);
  const [epoch, setEpoch] = useState(0);
  /** 上一次**已发出**的请求（去重判据）。 */
  const lastRequest = useRef<{ slot: string; epoch: number } | null>(null);

  useEffect(() => {
    if (!visible || !ready || slot === null) return;
    const last = lastRequest.current;
    if (last !== null && last.slot === slot && last.epoch === epoch) return;
    lastRequest.current = { slot, epoch };

    let cancelled = false;
    fetch().then(
      (items) => {
        if (cancelled) return;
        setFetched({ slot, epoch, items, error: null });
      },
      (err: unknown) => {
        if (cancelled) return;
        setFetched((prev) => ({
          slot,
          epoch,
          // 同槽保留旧列表（失败不清空看板）；跨槽必须清空（旧列表属于别人）。
          items: prev !== null && prev.slot === slot ? prev.items : [],
          error: describeError(err, fallbackError),
        }));
      },
    );

    return () => {
      cancelled = true;
    };
    // `fetch` / `describeError` 的身份由调用方用 `useCallback` 保证稳定（与其它 hook 同纪律）。
  }, [visible, ready, slot, epoch, fetch, fallbackError, describeError]);

  const refresh = useCallback(() => setEpoch((current) => current + 1), []);

  /** 当前槽位已经落地的结果（`null` = 这个槽位还没有结果）。 */
  const current = useMemo<FeedState<T> | null>(() => {
    if (slot === null || fetched === null) return null;
    return fetched.slot === slot ? fetched : null;
  }, [slot, fetched]);

  const items = useMemo<T[]>(() => {
    if (!ready) return NO_ITEMS as unknown as T[];
    return current?.items ?? (NO_ITEMS as unknown as T[]);
  }, [ready, current]);

  return useMemo(
    () => ({
      items,
      // 「加载中」= 这个槽位没有结果，或结果的序号比当前请求旧（显式刷新 / 换槽都会让它变旧）。
      loading: ready && (current === null || current.epoch !== epoch),
      // 新请求在飞时旧错误自动隐去：同时说「失败了」和「正在拉」是自相矛盾的两句话。
      error: ready && current !== null && current.epoch === epoch ? current.error : null,
      refresh,
    }),
    [items, ready, current, epoch, refresh],
  );
}
