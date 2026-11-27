import { RefreshCw } from 'lucide-react';
import React from 'react';

import { cn } from '@/lib/utils';
import { Button } from '@/ui/Button';

import type { RunMode, RunState, TeamRunTarget, WorkItemRun } from '../types';
import { formatCapturedAt, isStale } from '../utils/runFreshness';

/**
 * 一条执行记录（design §4.6 的一行：mode 徽标 · 状态 · 时间 · 摘要 · 跳转）。
 *
 * # 一行就是一行（2026-11-27 重排）
 *
 * 旧版是两行块（元信息一行、摘要 + 大按钮一行）+ `gap-1` 的行距：一条 90px 左右，四条就占满
 * 小半个面板，而右侧那颗 `size="sm"` 的 Open 按钮比摘要还显眼。现在收紧成**单行**：
 *
 * ```text
 * [single] Running 11/27 12:03  Pi                          [Open]
 * ```
 *
 * 元信息（档位 / 状态 / 时间 / 陈旧）一律 `shrink-0`，只有摘要吃剩余宽度并 `truncate` ——
 * 窄面板里先压摘要，不让「这是什么状态」被裁掉。
 *
 * # 为什么它是纯呈现
 *
 * 三张语义表（状态色 / 状态文案 / mode 文案）在这里，因为这里是**唯一**读它们的地方。
 * 本组件不取数、不发 IPC、不读 store：`tabOpen` / `teamTarget` / `now` 都由宿主算好传下来
 * （宿主已经订阅了 tab 空间与团队快照，每行各查一遍就是 N 份订阅与 N 份判据）。
 *
 * # 载荷只有摘要（红线 4）
 *
 * 一行一条，只显示 `snapshot.label`（≤ 120 字符，后端截断）。团队任务 / 成员明细不在这里渲染 ——
 * 那是执行域的视图，hub 只存指针。`unknown` 是合法状态：域侧已不存在时不得画成 `failed`。
 */

/** 执行状态的语义色。`unknown` 是合法值：执行域里已经查不到了，不能画成 `failed`。 */
const RUN_STATE_CLASS: Record<RunState, string> = {
  queued: 'text-text-muted',
  running: 'text-status-running',
  awaiting: 'text-accent-yellow',
  done: 'text-accent-green',
  failed: 'text-status-failed',
  // 域侧已不存在（团队被删 / 会话没了）：中性色 + 「已不可查」，不伪装成失败。
  unknown: 'text-text-muted',
};

const RUN_STATE_LABEL: Record<RunState, string> = {
  queued: 'Queued',
  running: 'Running',
  awaiting: 'Awaiting',
  done: 'Completed',
  failed: 'Failed',
  unknown: 'No longer available',
};

const RUN_MODE_LABEL: Record<RunMode, string> = {
  single: 'single',
  team: 'team',
  flow: 'flow',
};

/** 状态色之外，`unknown` 还要一句完整的话在 `title` 里（`Gone` 太短）。 */
const RUN_STATE_TITLE: Partial<Record<RunState, string>> = {
  unknown: 'No longer available (the team or session is gone)',
};

interface WorkItemRunRowProps {
  run: WorkItemRun;
  /**
   * 这行指向的终端 tab 还在吗。
   *
   * 只有 `ref.kind === 'session'` 时才被读。**不在**这里自己查 store：宿主已经订阅了 tab 空间，
   * 每行各查一遍就是 N 份订阅与 N 份「tab 还在不在」的判据。
   */
  tabOpen: boolean;
  /**
   * team 记录的可寻址身份（`null` = 还没刷到 / 团队已被删除）。
   *
   * 只有 `ref.kind === 'team'` 时才被读。**不在**这里自己去查团队清单：那会让每行各发一次
   * IPC，而「团队落在哪个项目/工作树」是团队域的事实，应当由一次刷新带回来。
   */
  teamTarget: TeamRunTarget | null;
  /** 陈旧度的「现在」：由宿主在挂载与手动刷新两个瞬间读一次（design §4.6 不轮询）。 */
  now: number;
  /** 刷新这条记录的快照（宿主按一次详情刷新处理，避免行组件各自发 IPC）。 */
  onRefresh: () => void;
  /** 点 [Open]：宿主负责 `activateTab`（tabKey 的铸造点不在本组件）。 */
  onOpen: (tabId: string) => void;
  /**
   * 点 [Open team]：宿主负责切项目/工作树并打开团队面板。
   *
   * `undefined` = 未注入（测试 / 独立渲染）：按钮置灰并说明，不隐藏。
   */
  onOpenTeam?: (target: TeamRunTarget) => void;
}

const WorkItemRunRow: React.FC<WorkItemRunRowProps> = React.memo(
  ({ run, tabOpen, teamTarget, now, onRefresh, onOpen, onOpenTeam }) => {
    const { capturedAt, state, label } = run.snapshot;
    const stale = isStale(capturedAt, now);
    const timeTitle = new Date(capturedAt).toISOString();

    /*
      两档各有一个**真的**目标：`session` 指向终端 tab、`team` 指向团队面板。
      `flow` 没有引擎也没有视图，所以它不给按钮（放一个就是假按钮）。
      已关闭的 tab / 已删除的团队同理：留着按钮但置灰 + 一句 title，比「点了没反应」诚实。
    */
    const action =
      run.ref.kind === 'session' ? (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          disabled={!tabOpen}
          title={tabOpen ? 'Switch to that terminal' : 'That session is closed'}
          onClick={() => onOpen(run.ref.id)}
        >
          Open
        </Button>
      ) : run.ref.kind === 'team' ? (
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          disabled={teamTarget === null || onOpenTeam === undefined}
          title={
            onOpenTeam === undefined
              ? 'The team panel is not available here'
              : teamTarget === null
                ? 'That team is no longer available'
                : 'Open the team panel'
          }
          onClick={() => {
            if (teamTarget === null || onOpenTeam === undefined) return;
            onOpenTeam(teamTarget);
          }}
        >
          Open team
        </Button>
      ) : null;

    return (
      <li
        data-run-id={run.id}
        className="flex items-center gap-1.5 rounded-md bg-bg-secondary px-2 py-1 hover:bg-bg-hover"
      >
        <span className="shrink-0 rounded bg-bg-tertiary px-1 text-micro text-text-secondary">
          {RUN_MODE_LABEL[run.mode]}
        </span>
        <span
          className={cn('shrink-0 text-micro font-semibold', RUN_STATE_CLASS[state])}
          title={RUN_STATE_TITLE[state]}
        >
          {RUN_STATE_LABEL[state]}
        </span>
        <span className="shrink-0 text-micro tabular-nums text-text-muted" title={timeTitle}>
          {formatCapturedAt(capturedAt)}
        </span>
        {/* 陈旧标记：只说明「这枚快照可能旧了」，不参与任何完成判定（design §4.6）。 */}
        {stale ? (
          <>
            <span
              data-stale="true"
              className="shrink-0 text-micro text-accent-yellow"
              title="Stale"
            >
              · Stale
            </span>
            <Button
              variant="ghost"
              size="xs"
              className="size-6 shrink-0 px-1"
              aria-label="Refresh run snapshot"
              title="Refresh run snapshot"
              onClick={onRefresh}
            >
              <RefreshCw aria-hidden="true" className="size-3" />
            </Button>
          </>
        ) : null}
        {/* 摘要吃剩余宽度：窄面板里先压它，不让状态/时间被裁掉。 */}
        <span className="min-w-0 flex-1 truncate text-micro text-text-secondary" title={label}>
          {label}
        </span>
        {action}
      </li>
    );
  },
);
WorkItemRunRow.displayName = 'WorkItemRunRow';

export default WorkItemRunRow;
