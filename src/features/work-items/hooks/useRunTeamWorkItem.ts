/**
 * 「Dispatch to team」的动作面：把一个 Local 工作项派给**新团队**。
 *
 * # 一条命令，五步服务端做完
 *
 * 校验工作项归属 → 建队 → 起队长 → 把工作项指令交给队长 → 记一条 `mode = team` 的执行
 * 记录。拆成五条 IPC 会把「团队已经起来了」与「hub 还不知道」之间的窗口变成一个前端状态机，
 * 而它必然漏掉某条失败路径（团队起来了、记录没写上，用户就再也看不到那个队）。
 *
 * # 队长候选的唯一来源是后端
 *
 * `team_launchable_agents(role=lead)` 是准入表（技能面 × MCP 注入档 × 凭证路）的投影，与
 * `start_team` 的拒绝**同一份**纯函数。前端自己筛一遍（`enabled && command !== ''`）就是
 * 第二套判据：后端判据一变，这里还在按老规则放行，用户点到的必然是失败。
 *
 * # 与 `run-single` 共用同一段意图文本
 *
 * `initialPrompt` 就是 [`renderWorkItemInstruction`](../utils/workItemInstruction.ts) 的输出。
 * 两档必须交出去**同一段描述**：在工作项之外另写一份提示词，会让同一个工作项派给 agent 与
 * 派给团队时拿到的需求不一样，而两个界面都看不出差别。
 *
 * # 部分成功不能说成成功，也不能说成失败
 *
 * 后端可能同时返回 `teamId` 与 `warning`（团队在跑、上下文没投进去 / 记录没写上）。那时
 * **两样都要呈现**：只报成功会让用户以为活已经派出去了；只报失败会让用户以为团队没起来，
 * 于是永远不去那个真正存在的团队面板。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { fetchLaunchableAgents } from '@/features/agent-team/api/teamApi';
import { useProjectStore } from '@/shared/store/projectStore';
import {
  selectActiveCheckoutPath,
  useActiveWorkspaceRoot,
  useWorkspaceStore,
} from '@/shared/store/workspaceStore';
import type { LaunchableAgent } from '@/shared/types/team';
import { invokeErrorMessage } from '@/shared/utils/invokeError';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { dispatchWorkItemToTeam } from '../api/workItemsApi';
import type { WorkItem, WorkItemTeamDispatchResult } from '../types';
import { renderWorkItemInstruction } from '../utils/workItemInstruction';

import type { ShowToast } from './useRunSingleWorkItem';

/** 可当队长的 agent id（`refusal === null` 才算能起，与后端同一个判据）。 */
export function startableLeadIds(rows: LaunchableAgent[] | null): string[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => row.refusal === null).map((row) => row.agentId);
}

/**
 * 缺省队长：项目 `selected_agents[0]`（若它可启动），否则第一个可启动的。
 *
 * 与 `run-single` 的 `defaultAgentIdForProject` 同一取舍：按**面板绑定的项目**查，而不是
 * 当前激活项目 —— 切项目那一帧两者会分叉。不可启动的缺省值要**收敛掉**：显示一个灰的
 * 「默认」选项等于让用户按下一个必然被拒的按钮。
 */
export function defaultTeamLeadId(
  projectId: string | null,
  startableIds: readonly string[],
): string | null {
  if (projectId !== null) {
    const state = useProjectStore.getState();
    const project = state.projects.find((row) => row.id === projectId);
    const preferred = project?.selected_agents?.[0];
    if (preferred !== undefined && startableIds.includes(preferred)) return preferred;
  }
  return startableIds[0] ?? null;
}

export interface UseRunTeamWorkItemResult {
  /**
   * 把工作项派给一个新团队。
   *
   * @returns 后端结果（可能带 `warning` —— 部分成功）；`null` = **什么都没发生**
   * （没有项目 / 没有工作区根 / 队长不可启动 / 连点被拦 / 后端整体拒绝）。
   */
  dispatch: (item: WorkItem, agentId: string) => Promise<WorkItemTeamDispatchResult | null>;
  /** 有一次分发在飞（用来禁用按钮防连点）。 */
  dispatching: boolean;
  /** 可当队长的 agent id（后端准入表的投影）。 */
  startableIds: string[];
  /** 缺省队长（见 [`defaultTeamLeadId`]）；`null` = 一个都起不来。 */
  defaultLeadId: string | null;
  /** 候选清单还没拿到。 */
  leadsLoading: boolean;
  /** 候选清单不可用的原因（原样来自后端）。 */
  leadsError: string | null;
}

export function useRunTeamWorkItem(
  projectId: string | null,
  showToast: ShowToast,
): UseRunTeamWorkItemResult {
  const [dispatching, setDispatching] = useState(false);
  /** 同步闩：`setDispatching(true)` 是异步的，同一 tick 的两次点击都会读到 `false`。 */
  const inFlight = useRef(false);

  const [leads, setLeads] = useState<LaunchableAgent[] | null>(null);
  const [leadsLoading, setLeadsLoading] = useState(true);
  const [leadsError, setLeadsError] = useState<string | null>(null);

  // 候选清单是**准入表**的投影（机器级事实，不随工作项变化）⇒ 挂载后拉一次即可。
  // 代际守卫 + 卸载闩：详情岛会随选中项反复挂载/卸载，而 `invoke` 是一次往返 ——
  // 落到已卸载组件上的 setState 会让 React 警告，且下一次挂载可能拿到上一代的陈旧清单。
  useEffect(() => {
    let cancelled = false;
    // `Promise.resolve` 只是让「命令没注册」这类同步失败也落进同一个 catch 分支
    // （未被注册的命令在某些桩实现里返回 `undefined` 而不是 rejected promise）。
    Promise.resolve(fetchLaunchableAgents('lead')).then(
      (rows) => {
        if (cancelled) return;
        // 线上形状由后端给（`team_launchable_agents`）。非数组只可能来自「命令没注册」
        // 这类配置错误 —— 当成空清单处理，而不是让 `.filter` 在渲染期炸掉整个面板。
        setLeads(Array.isArray(rows) ? rows : []);
        setLeadsLoading(false);
      },
      (err: unknown) => {
        if (cancelled) return;
        // 失败**不清空**、也不禁用按钮：不知道还有谁 ≠ 功能不可用（缺省队长仍可以试一次）。
        setLeadsError(invokeErrorMessage(err, 'Could not read the launchable lead CLIs'));
        setLeadsLoading(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // `leads` 换一次才重算：`startableIds` 进 `dispatch` 的依赖，每次渲染新建一个数组会让
  // 那个回调（以及吃它的按钮 memo）每帧失效。
  const startableIds = useMemo(() => startableLeadIds(leads), [leads]);
  const defaultLeadId = defaultTeamLeadId(projectId, startableIds);

  const projectPath = useProjectStore(
    (s) => s.projects.find((row) => row.id === projectId)?.path ?? null,
  );
  // 团队根的**执行落点**与身份分量都来自同一个激活单元（唯一派生点，禁止手拼）。
  const root = useActiveWorkspaceRoot(projectId as ProjectId | null, projectPath);
  const worktreePath = useWorkspaceStore((s) =>
    selectActiveCheckoutPath(s, projectId as ProjectId | null),
  );

  const dispatch = useCallback(
    async (item: WorkItem, agentId: string): Promise<WorkItemTeamDispatchResult | null> => {
      if (projectId === null) {
        showToast('No active project; cannot dispatch to a team', 'error');
        return null;
      }
      if (root === null) {
        // 团队根的来源是「当前单元的工作区根」。缺它的症状是后端在写库之前拒绝，
        // 那句话对用户没有行动力 —— 这里先说清该切到哪里。
        showToast(
          'This project has no usable workspace root (switch to a loaded workspace); a team cannot start',
          'error',
        );
        return null;
      }
      if (!startableIds.includes(agentId)) {
        showToast('That CLI cannot lead a team right now', 'error');
        return null;
      }
      if (inFlight.current) return null;

      inFlight.current = true;
      setDispatching(true);
      try {
        const result = await dispatchWorkItemToTeam({
          workItemId: item.id,
          projectId,
          agentId,
          projectPath: root,
          workspaceWorktree: worktreePath,
          // 团队名交给后端派生（工作区目录名）：用户名预算是 64 字符且**拒绝**超长，
          // 把工作项标题直接塞进去会让长标题的派活在建队前失败。
          teamName: null,
          initialPrompt: renderWorkItemInstruction(item),
        });

        if (result.warning === null) {
          showToast(`Team "${result.teamName}" started`, 'info');
        } else {
          // 部分成功：团队在跑，只是某一步没成。原样呈现后端那句（它点名了团队 id 与原因）。
          showToast(result.warning, 'error');
        }
        return result;
      } catch (err: unknown) {
        showToast(invokeErrorMessage(err, 'Could not dispatch the work item to a team'), 'error');
        return null;
      } finally {
        inFlight.current = false;
        setDispatching(false);
      }
    },
    [projectId, root, worktreePath, startableIds, showToast],
  );

  return {
    dispatch,
    dispatching,
    startableIds,
    defaultLeadId,
    leadsLoading,
    leadsError,
  };
}
