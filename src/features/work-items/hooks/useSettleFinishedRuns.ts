import { useEffect, useRef } from 'react';

import type { SessionView } from '@/shared/types/liveSessions';
import { reportFrontendError } from '@/shared/utils/errorReporting';

import { refreshWorkItemRun } from '../api/workItemsApi';
import type { RunState, WorkItemRun } from '../types';

/**
 * 把「single Run 的 agent 会话已经结束」这一个事实回报给后端状态机。
 *
 * # 为什么由前端回报
 *
 * `WorkItemRun.ref.id` 是终端 **tab id**，而 tab → PTY session 的对应关系只存在于编辑器
 * tab 的 `data.ptySessionId` 里。后端没有这份映射；把它搬过去等于让后端再养一份会与会话
 * 注册表独立漂移的镜像（design §3.4 的单向依赖 + 红线「不建第二份真相」）。
 *
 * 所以这里**只报事实**：这条 run 的执行会话到了执行域的终态。该不该推进 stage、推到哪、
 * 闸门允许不允许 —— 全部由后端 `refresh_run_at` 里的状态机决定，前端不复制那套判据。
 *
 * # 什么算「结束」
 *
 * | live-session 状态 | 含义 | 处理 |
 * | --- | --- | --- |
 * | `ready` | 空闲，等下一次输入 | 不报（agent 还活着） |
 * | `running` / `awaitingApproval` | 还在跑 / 等审批 | 不报 |
 * | `failed` | 执行域报错 | 报 `failed` |
 * | `stopped` | 会话终止（进程退出或用户关掉 tab） | **不报** |
 *
 * `stopped` 不报是刻意的：它只说「这个进程不在了」，**不是**「活干完了」。会话正常退出、
 * 用户关掉 tab、进程被回收全都落这一档 —— 把它当成完成，会让「关个终端」变成
 * 「任务进验收队列」（2026-11-30 修正：上一版就是这么写的）。
 *
 * 于是这里只剩一件事：执行域**显式报错**时把失败记上（好让人看到它挂了）。成功永远不由
 * 会话状态推导 —— 它要么是执行域的显式声明（team 的板子），要么是人说的。
 */
/** 快照已是终态 = 已经报过（或团队刷新写过），不需要再问执行域。 */
function isTerminalSnapshot(state: RunState): boolean {
  return state === 'done' || state === 'failed' || state === 'unknown';
}

/**
 * 会话状态 → 要回报的 run 状态（**唯一**映射点，`null` = 不回报）。
 *
 * 目前只有 `failed` 一种：成功不由会话状态推导（见文件头）。将来若执行域真的能声明成功
 * （例如 CLI 输出可验证的完成信号），新档加在这里 —— 不要在调用点另写一份判据。
 */
function settledRunState(session: SessionView): RunState | null {
  return session.state === 'failed' ? 'failed' : null;
}

export function useSettleFinishedRuns(
  runs: readonly WorkItemRun[],
  agentSessionByRunId: Map<string, SessionView | null>,
  onSettled: () => void,
): void {
  const reported = useRef(new Set<string>());

  useEffect(() => {
    for (const run of runs) {
      if (run.mode !== 'single' || isTerminalSnapshot(run.snapshot.state)) continue;
      if (reported.current.has(run.id)) continue;

      const session = agentSessionByRunId.get(run.id);
      // `null` = 执行域里查不到这条会话（已关闭 / 重启过）：没有可报的事实，不猜。
      if (!session) continue;
      const settled = settledRunState(session);
      if (settled === null) continue;

      reported.current.add(run.id);
      void refreshWorkItemRun(run.id, settled, run.snapshot.label)
        .then(() => onSettled())
        .catch((err: unknown) => reportFrontendError('work-items.settleRun', err));
    }
    // `onSettled` 是宿主的 `handleReload`（`useCallback` 稳定）；进依赖而不是塞 ref，
    // 因为「在渲染期写 ref」正是 React Compiler 明确禁止的模式。
  }, [agentSessionByRunId, onSettled, runs]);
}
