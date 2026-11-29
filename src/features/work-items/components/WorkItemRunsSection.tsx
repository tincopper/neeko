import { RefreshCw } from 'lucide-react';
import React, { useCallback, useMemo, useState } from 'react';

import { useEditorStore } from '@/shared/store/editorStore';
import { useActiveWorkspaceSession } from '@/shared/store/workspaceStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { usePromptCapableAgents } from '../hooks/usePromptCapableAgents';
import { useRunRowProjections } from '../hooks/useRunRowProjections';
import {
  defaultAgentIdForProject,
  useRunSingleWorkItem,
  type ShowToast,
} from '../hooks/useRunSingleWorkItem';
import { useRunTeamWorkItem } from '../hooks/useRunTeamWorkItem';
import { useSettleFinishedRuns } from '../hooks/useSettleFinishedRuns';
import { useTeamRunSnapshots } from '../hooks/useTeamRunSnapshots';
import { useWorkItemRuns } from '../hooks/useWorkItemRuns';
import { useWorkItemsStore } from '../store/workItemsStore';
import type { RunMode, TeamRunTarget, WorkItem } from '../types';
import { runDisplayState } from '../utils/runStatus';

import WorkItemRunRow from './WorkItemRunRow';
import WorkItemRunsActions from './WorkItemRunsActions';

/**
 * 详情底部的「执行」区（design §4.6）：两档动作入口 + agent 选择 + 执行记录。
 *
 * # 三档的现状与「为什么有一档还是灰的」
 *
 * | 档 | 状态 | 落点 |
 * | --- | --- | --- |
 * | `single` | ✅ 可点 | `useRunSingleWorkItem`：开一条当前 Workspace 的任务终端 |
 * | `team` | ✅ 可点（队长可启动时） | `useRunTeamWorkItem`：建新团队 + 把同一段上下文交给队长 |
 * | `flow` | ❌ 置灰 | 固定流程引擎未实现（不是本任务范围） |
 *
 * 不可用的入口**不隐藏**（隐藏会让用户以为能力不存在，于是去翻菜单）、**不做假按钮**。原因
 * 各占一行：`flow` 缺引擎、`team` 缺的是「没有能当队长的 CLI / 没有工作区根」这类**此刻**
 * 的前提 —— 两种不可用不是同一件事，共用一句话必定有一句是假的。
 *
 * # 三块职责各有归属，不揉在本组件里
 *
 * | 关注点 | 住在哪里 | 为什么 |
 * | --- | --- | --- |
 * | 拉执行记录 | `hooks/useWorkItemRuns.ts` | 生命周期跟「这次打开的详情」绑死；**不进 store** |
 * | 记录指向的 tab / live-session | `hooks/useRunRowProjections.ts` | 跨空间筛 tab + 状态权威投影；组件只接线 |
 * | 刷新 team 快照 | `hooks/useTeamRunSnapshots.ts` | 只有一个时刻会读（打开详情 / 手动 ↻），且要代际守卫 |
 * | 发起一次 `single` | `hooks/useRunSingleWorkItem.ts` | 选 agent / 拼指令 / 开终端 / 写记录 |
 * | 发起一次 `team` | `hooks/useRunTeamWorkItem.ts` | 选队长 / 当前 Workspace / 建队 + 记记录 |
 * | 一行记录长什么样 | `WorkItemRunRow.tsx` | 纯呈现 + 三张语义表；不取数、不读 store |
 *
 * # 写入成功后必须重读一次（失败也要）
 *
 * 记录是**跨端的另一份事实**（`work_item_run_list`）：本地凭据没有任何乐观插入，不重读就不会
 * 出现在列表里。记录失败时更需要读 —— 用户刚被告知「账没记上」，他需要看到库里到底有没有。
 * 反过来，终端都没起来（缺命令 / 配额满）则不重读：什么都没发生，刷新只会让列表闪一下。
 */
/** 只有 team 记录可以向团队域刷新（`single` 的指针是终端 tab，后端会拒绝）。 */
function isTeamRun(run: { mode: RunMode }): boolean {
  return run.mode === 'team';
}

interface WorkItemRunsSectionProps {
  /** 详情打开的那条工作项（`run` 需要它的字段来拼指令）。 */
  item: WorkItem;
  /** 宿主注入的激活项目：终端落在它的 tab 空间里（`null` = 没绑定，不能发起执行）。 */
  projectId: string | null;
  /**
   * toast 由**面板**持有并渲染（`shared/hooks/useToast` 的 `showToast`）。
   *
   * 不在本组件里 `useToast()`：那会把消息写进一个只有自己知道、永远没人渲染的 state，
   * 于是失败静默（`ShowToast` 的签名就是那个 hook 的回调类型）。
   */
  showToast: ShowToast;
  /**
   * 打开一条 team 记录指向的团队面板（跨域动作，由 app 层 wrapper 注入）。
   *
   * `undefined` = 未注入（测试 / 独立渲染）：那时 [Open team] 置灰并说明原因，不隐藏 ——
   * 一条「看得见但不可点」的按钮比一个消失的按钮更容易解释。
   */
  onOpenTeam?: (target: TeamRunTarget) => void;
}

const WorkItemRunsSection: React.FC<WorkItemRunsSectionProps> = React.memo(
  ({ item, projectId, showToast, onOpenTeam }) => {
    const { id: workItemId } = item;
    const { runs, loading, error, reload } = useWorkItemRuns(workItemId);
    const agents = usePromptCapableAgents();
    const { run, launching } = useRunSingleWorkItem(projectId, showToast);
    const team = useRunTeamWorkItem(projectId, showToast);

    /** 下拉的当前值：`null` = 用户还没选（用项目缺省）。 */
    const [pickedAgentId, setPickedAgentId] = useState<string | null>(null);
    const defaultAgentId = defaultAgentIdForProject(projectId);
    const agentId = pickedAgentId ?? defaultAgentId;

    const [pickedLeadId, setPickedLeadId] = useState<string | null>(null);
    const leadId = pickedLeadId ?? team.defaultLeadId;

    /**
     * 下拉选项：候选列表 + **保证当前值在其中**。
     *
     * 缺省 agent 可能来自项目配置（`selected_agents[0]`），也可以是一个还没被
     * `listAgents()` 收录的自定义 agent。把它补进选项里，`<select>` 才有一个合法的
     * value —— 否则浏览器会把它渲染成空选项，而用户看到的「选了 A」和实际要跑的 B 不一致。
     */
    const agentOptions = useMemo(() => {
      const known = agents.map((agent) => ({ id: agent.id, label: agent.name || agent.id }));
      return known.some((option) => option.id === agentId)
        ? known
        : [{ id: agentId, label: agentId }, ...known];
    }, [agents, agentId]);

    /**
     * 队长的下拉选项：**只列可启动的**（后端准入表），名字尽量取 agent 快照。
     *
     * 这里不做前端筛选（`refusal === null` 已在 `startableLeadIds` 里做过一次，且它读的是
     * 后端给的那一列）—— 第二次筛（`enabled` / `command`）就是第二套判据。
     */
    const leadOptions = useMemo(() => {
      const nameOf = (id: string) => agents.find((agent) => agent.id === id)?.name ?? id;
      return team.startableIds.map((id) => ({ id, label: nameOf(id) }));
    }, [agents, team.startableIds]);

    /**
     * 陈旧度的「现在」：只在**挂载**与**每次刷新**这两个瞬间读一次。
     *
     * 不起定时器：`isStale` 是渲染提示（design §4.6），而 design 的刷新策略本身就是
     * 「打开详情刷新一次 + 手动刷新」—— 快照只在两个瞬间被看，为一个徽标挂一个常驻心跳不值当。
     */
    const [now, setNow] = useState(() => Date.now());

    /**
     * team 记录的刷新：打开详情即刷一遍（与下面的 `reload` 同一个动作）。
     *
     * 只把 **team** 记录的 id 交出去：`single` 的指针是终端 tab，后端对它的刷新请求会拒绝。
     */
    const teamRunIds = useMemo(
      () => runs.filter((record) => isTeamRun(record)).map((record) => record.id),
      [runs],
    );
    const snapshots = useTeamRunSnapshots(teamRunIds);
    // 取稳定的那个函数本身（整个 `snapshots` 对象每次渲染都是新的，进依赖只会让回调白重建）。
    const refreshTeamSnapshots = snapshots.refresh;

    const handleReload = useCallback(() => {
      setNow(Date.now());
      reload();
      refreshTeamSnapshots();
      // 阶段机住在后端：一次 run 的起 / 止可能已经把工作项推进了一个阶段，列表得跟着重读。
      // 不乐观改本地——阶段属于后端真相，猜一个目标只会多一条回滚分支。
      if (projectId !== null) void useWorkItemsStore.getState().load(projectId);
    }, [projectId, reload, refreshTeamSnapshots]);

    /**
     * 列表里显示的是**刷新后的**快照（`byRunId` 里的那份），没刷到的用库里的那份。
     *
     * 不写回 store / 不重拉列表：刷新只在「看」这一侧生效，库里那份会在下一次 `reload()`
     * 拿到同样的值（后端已经写回去了）。
     */
    const displayRuns = useMemo(
      () => runs.map((record) => snapshots.byRunId[record.id]?.run ?? record),
      [runs, snapshots.byRunId],
    );

    /** 跳转要的 tab 空间键：**唯一铸造点**是 `activeWorkspaceSession(projectId).key`，不自己拼。
     *
     * `as ProjectId` 是收回品牌而不是重新铸造：面板的 `projectId` 是 `useProjectStore.activeProjectId`
     * 放宽成 `string` 之后的副本（见 `TasksPanel` 的 props 注释），品牌在 store 侧已经是真的。
     */
    const session = useActiveWorkspaceSession(projectId as ProjectId | null);
    /**
     * 执行记录指向的 tab / live-session 投影。
     *
     * 取数细节（跨空间筛 tab、`useShallow` 防标题抖动、身份匹配）全在
     * [`useRunRowProjections`](../hooks/useRunRowProjections.ts) —— 本组件的职责是编排动作与列表。
     */
    const projections = useRunRowProjections(runs, session);
    // 执行结束是一条**可回报的事实**；「该不该推进 stage、推到哪」全由后端状态机决定。
    useSettleFinishedRuns(runs, projections.sessions.byRunId, handleReload);
    const handleOpenRun = useCallback(
      (tabId: string) => {
        if (session === null) return;
        // 已被关掉的 tab 会让 activateTab 静默无操作（它找不到目标就返回原状态）——
        // 这条路径在 UI 上已经不可达（按钮 disabled），所以不需要第二道判断。
        useEditorStore.getState().activateTab(session.key, tabId);
      },
      [session],
    );

    const handleRun = useCallback(() => {
      void run(item, pickedAgentId ?? undefined).then((launched) => {
        // 终端起来了就重读一次：**记录成败都要读**（失败时用户更需要看到库里到底有没有）。
        // 失败但没起来（缺命令 / 配额满）不读：什么都没发生，刷新只会让列表闪一下。
        if (launched) handleReload();
      });
    }, [handleReload, item, pickedAgentId, run]);

    const handleDispatchTeam = useCallback(() => {
      if (leadId === null) return;
      void team.dispatch(item, leadId).then((result) => {
        // `null` = 什么都没发生（缺项目 / 缺工作区 / 被拒），那时不重读。
        // 有结果就重读：记录可能写上了，也可能没写（团队仍然起来了）。
        if (result !== null) handleReload();
      });
    }, [handleReload, item, leadId, team]);

    /** team 入口不可用的**可见理由**（`null` = 可点）。 */
    const teamBlockedReason = useMemo(() => {
      // 文案只留**能放进一行**的那部分：完整解释在按钮的 `title` 上（那里不受宽度限制）。
      if (projectId === null) return 'No active project — a team needs one to run in';
      if (team.leadsLoading) return 'Loading team leads…';
      // 读取失败的原文由 actions 行单独呈现，避免和「没有可启动 CLI」重复。
      if (team.leadsError !== null) return null;
      if (team.startableIds.length === 0) return 'No CLI can lead a team right now';
      return null;
    }, [projectId, team.leadsError, team.leadsLoading, team.startableIds.length]);

    return (
      <section aria-label="Runs" className="mt-2">
        <header className="flex items-center justify-between gap-1">
          <h4 className="text-micro font-semibold tracking-wide text-text-secondary">
            Runs
            {displayRuns.length === 0 ? null : (
              <span className="ml-1 font-normal text-text-muted">({displayRuns.length})</span>
            )}
          </h4>
          <button
            type="button"
            onClick={handleReload}
            aria-label="Refresh runs"
            // 图标用 lucide（不是字符 `↻`）：字符图标不跟字号、部分字体下渲染成方块，
            // 且全仓其余刷新按钮都是 `RefreshCw`。尺寸与 `TasksPanelHeader` 同档。
            className="inline-flex size-6 items-center justify-center rounded text-meta text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none"
          >
            <RefreshCw aria-hidden="true" className="size-3" />
          </button>
        </header>

        <WorkItemRunsActions
          agentId={agentId}
          agentOptions={agentOptions}
          leadId={leadId}
          leadOptions={leadOptions}
          teamBlockedReason={teamBlockedReason}
          leadLoading={team.leadsLoading}
          leadsError={team.leadsError}
          launching={launching}
          dispatching={team.dispatching}
          noProject={projectId === null}
          onRun={handleRun}
          onSelectAgent={setPickedAgentId}
          onDispatch={handleDispatchTeam}
          onSelectLead={setPickedLeadId}
        />

        {error === null ? null : (
          <p role="alert" className="mt-1 text-micro break-words text-accent-red">
            {error}
          </p>
        )}

        {loading ? (
          <p role="status" className="mt-1.5 text-micro text-text-muted">
            Loading runs…
          </p>
        ) : displayRuns.length === 0 ? (
          <p className="mt-1.5 text-micro text-text-muted">No runs yet</p>
        ) : (
          <ul aria-label="Runs" className="mt-2 flex flex-col gap-1 rounded-md bg-bg-tertiary p-1">
            {displayRuns.map((record) => (
              <WorkItemRunRow
                key={record.id}
                run={record}
                state={runDisplayState(
                  record,
                  projections.sessions.byRunId.get(record.id) ?? null,
                  projections.sessions.hydrated,
                )}
                tabOpen={record.ref.kind === 'session' && projections.openTabIds.has(record.ref.id)}
                teamTarget={snapshots.byRunId[record.id]?.target ?? null}
                now={now}
                onRefresh={handleReload}
                onOpen={handleOpenRun}
                onOpenTeam={onOpenTeam}
              />
            ))}
          </ul>
        )}
      </section>
    );
  },
);
WorkItemRunsSection.displayName = 'WorkItemRunsSection';

export default WorkItemRunsSection;
