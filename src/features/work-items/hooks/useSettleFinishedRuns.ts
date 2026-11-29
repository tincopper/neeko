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
 * | `stopped` | 会话终止（正常退出或用户关掉） | 报 `done` |
 *
 * `stopped` 映射成 `done`（而不是 `failed`）是刻意的：标签是「执行结束」，不是「执行失败」。
 * 用户关掉终端也会走到这里，阶段会落到 Review 闸门 —— 那正是「看一眼再决定」的位置，
 * 而**不是**替用户宣布完成（Done 只能人工过）。
 *
 * # 为什么只报一次
 *
 * `reported` 记已报过的 run id。后端那边也有幂等（只有快照首次进终态才驱动机器），
 * 两层各自成立：这里防止同一秒内重复 IPC，后端防止重复报告把阶段推两步。
 */
const SETTLED_SESSION_STATES = new Set<SessionView['state']>(['failed', 'stopped']);

/** 快照已是终态 = 已经报过（或团队刷新写过），不需要再问执行域。 */
function isTerminalSnapshot(state: RunState): boolean {
  return state === 'done' || state === 'failed' || state === 'unknown';
}

function settledRunState(session: SessionView): RunState {
  return session.state === 'failed' ? 'failed' : 'done';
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
      if (!session || !SETTLED_SESSION_STATES.has(session.state)) continue;

      reported.current.add(run.id);
      void refreshWorkItemRun(run.id, settledRunState(session), run.snapshot.label)
        .then(() => onSettled())
        .catch((err: unknown) => reportFrontendError('work-items.settleRun', err));
    }
    // `onSettled` 是宿主的 `handleReload`（`useCallback` 稳定）；进依赖而不是塞 ref，
    // 因为「在渲染期写 ref」正是 React Compiler 明确禁止的模式。
  }, [agentSessionByRunId, onSettled, runs]);
}
