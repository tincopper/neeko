import { Play, Users } from 'lucide-react';
import React from 'react';

import { Button } from '@/ui/Button';

/**
 * 执行区的**动作行**（三档入口 + 两个 CLI 选择器 + 各自那一行原因）。
 *
 * # 为什么从 `WorkItemRunsSection` 抽出来
 *
 * 抽出的判据不是行数，而是**变化理由不同**：动作行是「哪些档可用、为什么不可用、点了交给谁」
 * 的**纯呈现**，区块本体是「取数 + 记录 + 刷新」的编排。所以本文件没有状态、没有 IPC、
 * 不读 store：所有值由宿主给，所有动作经回调上抛。
 *
 * # 2026-11-27 重排：**一组 = 一个动作 + 它的选择器**
 *
 * 旧版把五个控件平铺进一个 `flex-wrap`：两个按钮和两个下拉同色同高、彼此没有归属，
 * 换行后「Dispatch to team」和「Claude Code」被拆到两行，读起来像五个并列开关；每档的
 * `title` 理由又各占一整行正文，把列表挤到屏幕外。
 *
 * 现在的形状（每组共用一个边框，视觉上是一个控件）：
 *
 * ```text
 * [▶ Run     ][ OpenCode ▾ ]    [⇥ Dispatch ][ Claude Code ▾ ]    [ Flow ]
 *  No CLI can lead a team right now · Flow: the fixed-flow engine is not implemented
 * ```
 *
 * 三条约束不变（design §4.6）：
 *
 * | 约束 | 落点 |
 * | --- | --- |
 * | 三档入口**始终可见** | `flow` 恒置灰但仍在行内，不隐藏 |
 * | 不可用时给出**可见理由** | 一行 `text-micro` 的事实集合（各自独立成句，不合并） |
 * | 不做假按钮 | `disabled` + `title`（悬停补齐完整理由），不隐藏 |
 *
 * # 可见文案短、可访问名完整
 *
 * 按钮上写 `Run` / `Dispatch`（窄面板里省一半宽度），可访问名分别是 `Run with agent` /
 * `Dispatch to team` —— 可见文字是名字的**前缀**，不违反「label in name」。
 */
export interface WorkItemRunsActionsProps {
  /** 当前选中的 agent（缺省来自项目 `selected_agents[0]`）。 */
  agentId: string;
  /** agent 下拉的选项（已保证当前值在其中）。 */
  agentOptions: readonly { id: string; label: string }[];
  /** 当前选中的队长 CLI；`null` = 一个可启动的都没有。 */
  leadId: string | null;
  /** 队长候选（只含后端准入表里 `refusal === null` 的 CLI）。 */
  leadOptions: readonly { id: string; label: string }[];
  /** `team` 入口不可用的可见理由（`null` = 可点）。 */
  teamBlockedReason: string | null;
  /** 候选清单是否还在读取。 */
  leadLoading?: boolean;
  /** 候选清单不可用的原因（原样来自后端）。 */
  leadsError: string | null;
  /** 有一次 `single` 执行在起。 */
  launching: boolean;
  /** 有一次 `team` 分发在飞。 */
  dispatching: boolean;
  /** 面板没有绑定项目（没有 tab 空间可落）。 */
  noProject: boolean;
  onRun: () => void;
  onSelectAgent: (agentId: string) => void;
  onDispatch: () => void;
  onSelectLead: (agentId: string) => void;
}

/** `flow` 的恒定理由（引擎不存在，与本任务范围无关）。 */
const FLOW_DISABLED_REASON = 'Flow: the fixed-flow engine is not implemented';

/**
 * 选择器的尺寸：`h-7` + `text-micro`，与岛内其余工具栏控件同档。
 *
 * 与左侧按钮共用一条边框：`border-l-0` + `rounded-l-none`（两个控件在视觉上是一个输入组，
 * 但语义上仍是两个可聚焦元素 —— 合并成一个 popover 是另一件事，不值得为它引入菜单）。
 */
const SELECT_CLASS =
  'h-7 max-w-[9rem] min-w-0 rounded-r-md rounded-l-none border border-l-0 border-border bg-bg-primary px-1.5 text-micro text-text-primary focus:border-accent-blue focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none disabled:opacity-50';

/**
 * 一行理由的集合容器：短句之间用 `·` 分隔，整体只占一行（放不下就换行，不撑成段落）。
 *
 * 做成 `ul` 而不是 `<p>`：它是**一组并列的**事实（每档各有各的不可用理由），用列表语义
 * 表达之后，读屏会逐条报出来，而不是把它们读成一整句。
 */
const REASONS_CLASS = 'mt-1 flex flex-wrap items-center gap-x-1.5 text-micro text-text-muted';

const WorkItemRunsActions: React.FC<WorkItemRunsActionsProps> = React.memo(
  ({
    agentId,
    agentOptions,
    leadId,
    leadOptions,
    teamBlockedReason,
    leadLoading = false,
    leadsError,
    launching,
    dispatching,
    noProject,
    onRun,
    onSelectAgent,
    onDispatch,
    onSelectLead,
  }) => {
    const busy = launching || dispatching;
    const teamDisabled =
      busy || teamBlockedReason !== null || leadsError !== null || leadId === null;

    /** 不可用的事实，各自独立成句（合并成一句必然有一句是假的）。 */
    const reasons = [teamBlockedReason, leadsError, FLOW_DISABLED_REASON].filter(
      (reason): reason is string => reason !== null,
    );

    return (
      <>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* ① 单个 agent：`Run` + 它要用的 CLI */}
          <div role="group" aria-label="Run with agent" className="flex min-w-0 items-center">
            <Button
              variant="primary"
              size="xs"
              className="shrink-0 rounded-r-none"
              aria-label="Run with agent"
              aria-busy={launching}
              disabled={busy || noProject}
              title={noProject ? 'No active project' : 'Open the agent CLI with this work item'}
              onClick={onRun}
            >
              <Play aria-hidden="true" className="size-3.5" />
              Run
            </Button>
            <label className="flex min-w-0 items-center">
              <span className="sr-only">Select agent</span>
              <select
                aria-label="Select agent"
                value={agentId}
                disabled={busy}
                onChange={(event) => onSelectAgent(event.target.value)}
                className={SELECT_CLASS}
              >
                {agentOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* ② 派给新团队：`Dispatch` + 队长 CLI */}
          <div role="group" aria-label="Dispatch to team" className="flex min-w-0 items-center">
            <Button
              variant="secondary"
              size="xs"
              className="shrink-0 rounded-r-none"
              aria-label="Dispatch to team"
              aria-busy={dispatching}
              disabled={teamDisabled}
              title={teamBlockedReason ?? leadsError ?? 'Start a new team with this work item'}
              onClick={onDispatch}
            >
              <Users aria-hidden="true" className="size-3.5" />
              Dispatch
            </Button>
            <label className="flex min-w-0 items-center">
              <span className="sr-only">Select lead CLI</span>
              <select
                aria-label="Select lead CLI"
                value={leadId ?? ''}
                disabled={busy || leadOptions.length === 0}
                onChange={(event) => onSelectLead(event.target.value)}
                className={SELECT_CLASS}
              >
                {leadOptions.length === 0 ? (
                  <option value="">
                    {leadLoading
                      ? 'Loading team leads…'
                      : leadsError === null
                        ? 'No launchable lead'
                        : 'Lead list unavailable'}
                  </option>
                ) : (
                  leadOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))
                )}
              </select>
            </label>
          </div>

          {/* ③ 固定流程：引擎未实现 ⇒ 恒置灰，但**仍在行内**（隐藏会让人以为能力不存在） */}
          <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            aria-label="Run flow…"
            disabled
            title={FLOW_DISABLED_REASON}
          >
            Flow
          </Button>
        </div>

        {reasons.length === 0 ? null : (
          <ul aria-label="Unavailable reasons" className={REASONS_CLASS}>
            {reasons.map((reason, index) => (
              <li key={reason} className="flex min-w-0 items-center gap-1.5" title={reason}>
                {index === 0 ? null : (
                  <span aria-hidden="true" className="text-text-muted/60">
                    ·
                  </span>
                )}
                <span className="min-w-0 truncate">{reason}</span>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  },
);
WorkItemRunsActions.displayName = 'WorkItemRunsActions';

export default WorkItemRunsActions;
