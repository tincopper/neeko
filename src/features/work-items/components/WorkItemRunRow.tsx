import { ArrowUpRight, RefreshCw, Users } from 'lucide-react';
import React from 'react';

import { cn } from '@/lib/utils';
import { Button } from '@/ui/Button';

import type { RunMode, TeamRunTarget, WorkItemRun } from '../types';
import { formatCapturedAt, isStale } from '../utils/runFreshness';
import type { RunDisplayState } from '../utils/runStatus';

/**
 * 一条执行记录（design §4.6 的一行：mode 徽标 · 状态 · 时间 · 摘要 · 跳转）。
 *
 * # 一行就是一行（2026-11-27 重排）
 *
 * 旧版是两行块（元信息一行、摘要 + 大按钮一行）+ `gap-1` 的行距：一条 90px 左右，四条就占满
 * 小半个面板，而右侧那颗 `size="sm"` 的 Open 按钮比摘要还显眼。现在收紧成**单行**：
 *
 * ```text
 * [single] Running 11/27 12:03  Pi                      [↻] [↗]
 * ```
 *
 * 元信息（档位 / 状态 / 时间 / 陈旧）一律 `shrink-0`，只有摘要吃剩余宽度并 `truncate` ——
 * 窄面板里先压摘要，不让「这是什么状态」被裁掉。
 *
 * # 动作区统一贴右，且全部是图标（2026-11-28）
 *
 * 旧版把两颗按钮拆在两端：陈旧的 ↻ 跟在「· Stale」后面、混在元信息中间，Open 单独贴在行尾。
 * 结果是同一行的动作被切成两处，用户扫行时得先找到「哪里能点」，而两处还各自用不同的形态
 * （一个图标 + 一个文字按钮）。现在合成一个**贴右的动作区**，一律图标：
 *
 * | 位置 | 是什么 | 为什么在那里 |
 * | --- | --- | --- |
 * | 元信息（档位 / 状态 / 时间 / · Stale） | 事实 | 左对齐、等宽、`shrink-0` |
 * | 摘要 | 内容 | 唯一吃剩余宽度并 `truncate` 的一格 |
 * | 动作区（↻ / ↗） | 可点的东西 | 贴右、图标、等高，与文字混排会让按钮比摘要还重 |
 *
 * 文字按钮在这么窄的一格里会把自己变成视觉重心（「Open」比旁边 10px 的摘要显眼得多），
 * 而图标天然等高、可对齐；完整句子留给 `title`，可访问名留给 `aria-label`。
 * 两档的可点目标不同（`↗` = 跳转、`↗` + 团队图标 = 开团队面板），所以图标不共用。
 *
 * # 为什么它是纯呈现
 *
 * 三张语义表（状态色 / 状态文案 / mode 文案）在这里，因为这里是**唯一**读它们的地方。
 * 本组件不取数、不发 IPC、不读 store：`tabOpen` / `teamTarget` / `state` / `now` 都由宿主算好
 * 传下来（宿主已经订阅了 tab 空间与团队快照，每行各查一遍就是 N 份订阅与 N 份判据）。
 *
 * `state` 是**已判定**的值（`utils/runStatus.ts::runDisplayState` 仲裁）：本组件不认识
 * live-sessions 的实体，也不决定「哪个域说了算」—— 那是个领域决策，不属于一行展示。
 *
 * # 载荷只有摘要（红线 4）
 *
 * 一行一条，只显示 `snapshot.label`（≤ 120 字符，后端截断）。团队任务 / 成员明细不在这里渲染 ——
 * 那是执行域的视图，hub 只存指针。`unknown` 是合法状态：域侧已不存在时不得画成 `failed`。
 */

/** 执行状态的语义色。`unknown` 是合法值：执行域里已经查不到了，不能画成 `failed`。 */
const RUN_STATE_CLASS: Record<RunDisplayState, string> = {
  queued: 'text-text-muted',
  running: 'text-status-running',
  awaiting: 'text-accent-yellow',
  done: 'text-accent-green',
  failed: 'text-status-failed',
  // 域侧已不存在（团队被删 / 会话没了）：中性色 + 「已不可查」，不伪装成失败。
  unknown: 'text-text-muted',
  ready: 'text-text-muted',
  stopped: 'text-text-muted',
  awaitingApproval: 'text-accent-yellow',
};

const RUN_STATE_LABEL: Record<RunDisplayState, string> = {
  queued: 'Queued',
  running: 'Running',
  awaiting: 'Awaiting',
  done: 'Completed',
  failed: 'Failed',
  unknown: 'No longer available',
  ready: 'Ready',
  awaitingApproval: 'Awaiting approval',
  stopped: 'Stopped',
};

const RUN_MODE_LABEL: Record<RunMode, string> = {
  single: 'single',
  team: 'team',
  flow: 'flow',
};

/** 状态色之外，`unknown` 还要一句完整的话在 `title` 里（`Gone` 太短）。 */
const RUN_STATE_TITLE: Partial<Record<RunDisplayState, string>> = {
  unknown: 'No longer available (the team or session is gone)',
};

/**
 * 状态徽标。`state === null` ⇒ 权威源还没就绪（live-sessions 未 hydrate）。
 *
 * 此时**整块不渲染**而不是画成 `unknown`：`unknown` 的意思是「查过了，执行域里没有这条」，
 * 与「还没查到」是两件事，混用等于在启动窗口里对所有 single 记录报一个假事实。
 */
const RunStateBadge: React.FC<{ state: RunDisplayState | null }> = ({ state }) =>
  state === null ? null : (
    <span
      className={cn('shrink-0 text-micro font-semibold', RUN_STATE_CLASS[state])}
      title={RUN_STATE_TITLE[state]}
    >
      {RUN_STATE_LABEL[state]}
    </span>
  );
RunStateBadge.displayName = 'RunStateBadge';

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
  /**
   * 这行该显示的状态（已由宿主仲裁）；`null` = 权威源尚未就绪，不宣称任何状态。
   *
   * 见 `utils/runStatus.ts::runDisplayState` —— single 走执行域、team/flow 走快照。
   */
  state: RunDisplayState | null;
  /** 陈旧度的「现在」：由宿主在挂载与手动刷新两个瞬间读一次（design §4.6 不轮询）。 */
  now: number;
  /** 刷新这条记录的快照（宿主按一次详情刷新处理，避免行组件各自发 IPC）。 */
  onRefresh: () => void;
  /** 点 [↗]：宿主负责 `activateTab`（tabKey 的铸造点不在本组件）。 */
  onOpen: (tabId: string) => void;
  /**
   * 点 [↗]（团队图标）：宿主负责切项目/工作树并打开团队面板。
   *
   * `undefined` = 未注入（测试 / 独立渲染）：按钮置灰并说明，不隐藏。
   */
  onOpenTeam?: (target: TeamRunTarget) => void;
}

const WorkItemRunRow: React.FC<WorkItemRunRowProps> = React.memo(
  ({ run, tabOpen, teamTarget, state, now, onRefresh, onOpen, onOpenTeam }) => {
    const { capturedAt, label } = run.snapshot;
    const stale = isStale(capturedAt, now);
    const timeTitle = new Date(capturedAt).toISOString();

    /*
      两档各有一个**真的**目标：`session` 指向终端 tab、`team` 指向团队面板。
      `flow` 没有引擎也没有视图，所以它不给按钮（放一个就是假按钮）。
      已关闭的 tab / 已删除的团队同理：留着按钮但置灰 + 一句 title，比「点了没反应」诚实。

      形态一律是 `size-6` 图标按钮：文字按钮在这张列表里比摘要还重，而图标能与 ↻ 等高对齐。
    */
    const action =
      run.ref.kind === 'session' ? (
        <Button
          variant="ghost"
          size="xs"
          className="size-6 shrink-0 px-1"
          disabled={!tabOpen}
          aria-label="Open"
          title={tabOpen ? 'Switch to that terminal' : 'That session is closed'}
          onClick={() => onOpen(run.ref.id)}
        >
          <ArrowUpRight aria-hidden="true" className="size-3" />
        </Button>
      ) : run.ref.kind === 'team' ? (
        <Button
          variant="ghost"
          size="xs"
          className="size-6 shrink-0 px-1"
          disabled={teamTarget === null || onOpenTeam === undefined}
          aria-label="Open team"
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
          <Users aria-hidden="true" className="size-3" />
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
        <RunStateBadge state={state} />
        <span className="shrink-0 text-micro tabular-nums text-text-muted" title={timeTitle}>
          {formatCapturedAt(capturedAt)}
        </span>
        {/* 陈旧标记：只说明「这枚快照可能旧了」，不参与任何完成判定（design §4.6）。 */}
        {stale ? (
          <span data-stale="true" className="shrink-0 text-micro text-accent-yellow" title="Stale">
            · Stale
          </span>
        ) : null}
        {/* 摘要吃剩余宽度：窄面板里先压它，不让状态/时间被裁掉。 */}
        <span className="min-w-0 flex-1 truncate text-micro text-text-secondary" title={label}>
          {label}
        </span>
        {/*
          动作区：**一个**贴右的图标组，不把可点的东西拆到行的两端。
          刷新只对陈旧快照有意义，所以它出现在这里但不总在。
        */}
        <span data-testid="run-actions" className="flex shrink-0 items-center gap-0.5">
          {stale ? (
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
          ) : null}
          {action}
        </span>
      </li>
    );
  },
);
WorkItemRunRow.displayName = 'WorkItemRunRow';

export default WorkItemRunRow;
