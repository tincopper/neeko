/**
 * 单个 PR 的详情（`view_pr` + 变更统计 + 提交清单）—— **只在真的要用它的字段时才拉**。
 *
 * # 为什么列表页不许拉它
 *
 * `list_prs` 返回的 `PRListItem` 已经够画卡片；`viewPr` / `listPrFiles` / `listPrCommits`
 * 每调一次都是独立的 `gh` / `glab` 进程，N 条 PR 就是 3N 次外部调用（在 50 条上限下是
 * 面板冻结）。所以详情才拉，且只拉**一条**。
 *
 * # 三条 IPC 并行，失败各自降级
 *
 * `viewPr` 是**必需**的（`url` / `body` 只有它有），它失败 ⇒ 整个详情失败。
 * `listPrFiles` / `listPrCommits` 是**上下文**：拿不到就少一段，不该把已经拿到的正文
 * 一起判死。所以它们各自 `catch(() => [])` —— 与 `usePRResource` 同一取舍（那边也这么写），
 * 差别是这里不做跨 PR 缓存：详情是挂载期状态，换一条就作废。
 *
 * # 为什么不用 `usePRResource`
 *
 * 那个 hook 在**模块级 `Map` 里按 `projectId:prNumber` 缓存**，且额外拉 `listPrComments`。
 * 两个理由不适用：缓存跨挂载存活会把「刷新」变成空操作（用户点了刷新却看到旧数据），
 * 而 comments 在只读窄栏里没有消费者（见 `features/git/index.ts` 的导出说明）。
 */

import { useCallback, useEffect, useState } from 'react';

import { listPrCommits, listPrFiles, viewPr } from '@/features/git/api/gitApi';
import { useActiveWorkspaceSession } from '@/shared/store/workspaceStore';
import type { PRCommit, PRFileChange, PRInfo } from '@/shared/types/git';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/** 一次**落地**的读取结果，带 `prNumber` 守卫：换了一条 PR 就不能拿旧结果充数。 */
interface PrDetailFetch {
  prNumber: number;
  info: PRInfo | null;
  files: PRFileChange[];
  commits: PRCommit[];
  error: string | null;
}

export interface UsePrDetailResult {
  /** `null` = 还没拿到 / 拿不到（原因见 `error`）。 */
  info: PRInfo | null;
  /** 变更文件（拿不到时为空数组 —— 统计条据此自己隐藏）。 */
  files: PRFileChange[];
  /** 提交清单（拿不到时为空数组）。 */
  commits: PRCommit[];
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/** 空数组的**稳定**引用：降级时每次 render 返回同一个数组，下游 `memo` 才有意义。 */
const NO_FILES: PRFileChange[] = [];
const NO_COMMITS: PRCommit[] = [];

export function usePrDetail(projectId: string | null, prNumber: number | null): UsePrDetailResult {
  // `as ProjectId` 是收回品牌（同 `WorkItemRunsSection`）：面板边界把品牌放宽成了 string。
  const session = useActiveWorkspaceSession(projectId as ProjectId | null);
  const [fetched, setFetched] = useState<PrDetailFetch | null>(null);
  /** 手动刷新：自增即重跑 effect（共用同一条拉取路径，不另写一份）。 */
  const [token, setToken] = useState(0);

  useEffect(() => {
    if (prNumber === null || session === null) return;
    let cancelled = false;

    // 三条并行：`viewPr` 失败即整体失败，另两条各自降级为空。
    void Promise.all([
      viewPr(session, prNumber),
      listPrFiles(session, prNumber).catch((): PRFileChange[] => NO_FILES),
      listPrCommits(session, prNumber).catch((): PRCommit[] => NO_COMMITS),
    ]).then(
      ([info, files, commits]) => {
        if (cancelled) return;
        setFetched({ prNumber, info, files, commits, error: null });
      },
      (err: unknown) => {
        if (cancelled) return;
        setFetched({
          prNumber,
          info: null,
          files: NO_FILES,
          commits: NO_COMMITS,
          error: invokeErrorMessage(err, 'Failed to load PR details'),
        });
      },
    );

    return () => {
      cancelled = true;
    };
  }, [prNumber, session, token]);

  const reload = useCallback(() => setToken((current) => current + 1), []);

  // 「加载中」是派生的：还没有属于这一条的结果就是加载中（不在 effect 里同步置位）。
  const mine =
    prNumber !== null && fetched !== null && fetched.prNumber === prNumber ? fetched : null;
  const loading = prNumber !== null && session !== null && mine === null;

  return {
    info: mine?.info ?? null,
    files: mine?.files ?? NO_FILES,
    commits: mine?.commits ?? NO_COMMITS,
    loading,
    error: mine?.error ?? null,
    reload,
  };
}
