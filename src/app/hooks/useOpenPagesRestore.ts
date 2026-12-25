import { useEffect, useRef, useState } from 'react';

import { useProjectStore } from '@/shared/store/projectStore';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import { readOpenPagesSnapshot } from '@/shared/utils/openPagesSnapshot';

import { waitForLiveSessions } from './open-pages/liveSessions';
import { restoreSnapshot } from './open-pages/restoreSnapshot';

/**
 * 重启恢复的**唯一编排点**：读快照 → 逐 tab 重建 → 写回布局 → 恢复中心页。
 *
 * # 为什么不放在 `useSessionBootstrap` 里
 *
 * 那里回答「项目与激活单元从哪来」，这里回答「上次开了哪些页面」。两者的失败策略不同
 * （前者失败仍要退出 splash，后者失败只是少恢复几个 tab），混在一起会让「恢复失败」变成
 * 启动失败。它也**不参与 splash 门控**：`restored` 只用来决定何时开始写快照。
 *
 * # 恢复只执行一次
 *
 * 用 `startedRef` 而不是 effect cleanup 做「只跑一次」：React 18 StrictMode 会
 * mount → cleanup → mount，cleanup 里置取消会让恢复在开发环境永远跑不完。恢复只写 store、
 * 不订阅任何外部资源，因此不需要在卸载时收口。
 *
 * # 快照只提供「意图」，不提供事实
 *
 * - 文件 / HTML 预览：按地址重新读盘，读不到就跳过（内容永远取当前磁盘版本）。
 * - 终端 / Agent Chat：只在 live session 快照里找到**同 kind、同 workspace** 的会话才重建，
 *   并交给 `recreateSessionTab`（与侧栏点击同一条实现）。
 * - 其余（Browser / Diff / 会话正文 / PR / 团队）：只恢复地址，内容由各自组件自己拉。
 *
 * 具体分支见 `./open-pages/restoreTabs.ts`，空间与布局见 `./open-pages/restoreSnapshot.ts`。
 */
export interface UseOpenPagesRestoreOptions {
  /** 启动基础恢复（项目 / worktree / config）已完成。 */
  enabled: boolean;
}

/**
 * 执行一次页面恢复。返回 `true` 表示「恢复流程已结束」（成功、无快照或已降级），
 * 调用方据此开启快照写入。
 */
export function useOpenPagesRestore({ enabled }: UseOpenPagesRestoreOptions): boolean {
  const [restored, setRestored] = useState(false);
  const startedRef = useRef(false);
  const projectsCount = useProjectStore((state) => state.projects.length);

  useEffect(() => {
    if (!enabled || startedRef.current) return;

    const snapshot = readOpenPagesSnapshot();
    // 有空间地址的快照必须等项目列表装载完：bootstrap 的 loadSession 与 loadProjects
    // 是两个并发 IPC，先跑完的那个不代表另一个也已落地。
    if (snapshot && snapshot.spaces.length > 0 && projectsCount === 0) return;

    startedRef.current = true;
    // 即使没有快照也走同一条异步收尾：`restored` 的写入永远发生在微任务里，
    // 而不是 effect 体内的同步 setState（级联渲染）。
    void (async () => {
      try {
        if (snapshot) {
          const sessions = await waitForLiveSessions();
          await restoreSnapshot(snapshot, sessions);
        }
      } catch (error) {
        reportFrontendError('openPages.restore', error);
      } finally {
        setRestored(true);
      }
    })();
  }, [enabled, projectsCount]);

  return restored;
}
