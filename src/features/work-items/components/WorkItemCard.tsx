import React, { useCallback, useMemo } from 'react';

import { cn } from '@/lib/utils';
import { ContextMenu, ContextMenuTrigger } from '@/ui/ContextMenu';

import type { StagePlan } from '../types';
import { cardTimeOf } from '../utils/relativeTime';
import { stageNodes } from '../utils/stageRail';
import type { TaskItem } from '../viewModel';

import StageMoveMenu from './StageMoveMenu';
import TaskSourceBadge from './TaskSourceBadge';
import { LabelChips, PriorityDot } from './WorkItemChips';

/**
 * 看板列里的一张卡片（右键菜单见 [`StageMoveMenu`](./StageMoveMenu.tsx)，design §11.5 方式三）。
 *
 * # 卡片刻意不显示 stage
 *
 * 卡片所在的列**就是**它的 stage（列头已写明）。在卡片上再贴一枚 stage chip，等于同一事实
 * 有两个表示点，而它们会漂移 —— 乐观流转的那一帧里，列已经换了、卡片上的 chip 还在旧值。
 * 列表行没有列，所以由 [`ListView`](./ListView.tsx) 自己补 stage chip。
 *
 * # 优先级在卡片上是**色点**，不是文字 chip（2026-11-22 C 方案）
 *
 * 色点（[`PriorityDot`](./WorkItemChips.tsx)）是卡片的扫读锚点：余光扫出「哪张卡最急」。
 * 文字 chip 退场（同一次定案里卡片也去掉了描边语言），完整文字信息留给详情层。
 *
 * # 首行只留「色点 + 标题」（2026-11-27 信息密度裁决）
 *
 * 上一版把色点、来源徽标、标题、时间全挤在首行：窄列（168px 下限）下来源吃掉 ~46px、
 * 时间吃掉 ~50px，标题只剩 ~60px —— 两行 clamp 里每行只放得下四个汉字，长标题必然被
 * 截成「fix(ui): 项目…」。那不是信息多，是**信息优先级错配**：把低价值信息放在最稀缺的
 * 位置，让高价值信息（标题）承受挤压。
 *
 * 所以首行的宽度全归标题，`line-clamp` 从 2 行放到 3 行（首行腾出宽度后单行容量约翻倍，
 * 三行上限仍保证卡片高度有界）。来源与时间下沉到元数据行：
 *
 * | 信息 | 位置 | 为什么 |
 * | --- | --- | --- |
 * | 优先级 | 首行左端（色点） | 余光扫读锚点，占 6px |
 * | 标题 | 首行主体 | 卡片的主信息，独占剩余宽度 |
 * | 来源 | 元数据行首 | 看板里常整列同源，扫读价值低；但在混排列里仍需可辨 |
 * | 时间 | 元数据行末 | 「多久没动过」是复核信息，不是选择依据 |
 * | 标签 / 负责人 | 元数据行 | 用户自己写的检索锚点 |
 *
 * # 「当前打开」的锚点态（2026-11-22）
 *
 * 点开详情岛后，`selected` 卡片带 **accent 内环**（`ring-1 ring-inset`）。换底不行：
 * hover 换底是瞬态、打开态是常驻，常驻状态不能建立在瞬态通道上 —— 所以两者互斥
 * （选中卡片不再吃 `hover:bg-bg-hover`）。`aria-current="true"` 把这个状态交给读屏 ——
 * 按钮的动作是「打开」，不是「按下/弹起」，所以不用 `aria-pressed`（那会把读屏读成
 * 「toggle button」并与 aria-label 的 Open 语义打架）。
 *
 * # 只有本地工作项有右键 [Move to]
 *
 * 流转写的是**本地库**的 stage；GitHub PR 的状态在 GitHub 上，这一版只读（design §8.2），
 * 对 PR 右键弹一个「没有可流转的阶段」的菜单是在承诺一个不存在的操作。所以 PR 卡片根本不接
 * 菜单 —— 右键不接管，浏览器/系统的默认菜单照旧（那才是它该有的行为）。
 *
 * # 右键的「可去哪些 stage」复用 `stageNodes`，不另写判据
 *
 * 菜单里出现的目标必须与阶段轨**同一条规则**（相邻才可流转，且 transitions 由后端下发）。
 * 所以这里调的是 `utils/stageRail.ts` 的 `stageNodes`，只取 `reachable` —— 若菜单自己比较
 * 「阶段序里隔几个」，就会出现「菜单里能点、后端拒绝」的第二个口径。
 *
 * # 没有入场动画、没有自动滚动
 *
 * 删除是「延迟提交 + 撤销窗口」：5 秒后提交失败时那一行会**自己回到列表**
 * （见 `store/workItemsStore.ts` 的 `commitDelete`）。若卡片带入场动画或列表自动滚到
 * 「新建的那张」，这一行回魂时会被当成新建项高亮/滚动 —— 事实是「它一直没删掉」。
 * 唯一的例外在宿主侧：**本面板发起的 create** 会把新卡片滚进视野（design §11.7），
 * 那条路径由 `TasksPanel` 的 `revealId` 显式驱动，与本组件无关。
 */
/**
 * 卡片正文的**可读宽度上限**（≈44 字符）。
 *
 * 看板列现在可伸展：宽窗口下 3 列会各占 400px+，而卡片标题 `flex-1` 会把一行拉到列宽
 * —— 一行 60+ 字的标题既难扫也退化成「一条长条」。`ch` 单位跟字号走（`text-meta`），
 * 所以窄列（168px ≈ 24ch）根本不会触发它；它只在宽列上生效。
 */
const CARD_TEXT_MEASURE_CLASS = 'max-w-[44ch]';

/**
 * 卡片的表面与选中语汇（2026-11-22 C 方案）。
 *
 * 底色沿用 2026-11-03 二次裁决的 `bg-bg-secondary`（列 `bg-bg-tertiary` 之上更亮的一层，
 * 五主题实测成立）。这次改掉的是**描边**：`border border-border` 是旧「硬边界」语言 ——
 * 卡片小、shadow 在浅色主题不可靠，当时靠描边兜底。侧栏 11-21「砍掉所有线条」定案后，
 * 全仓线条语言整体退场，卡片层次交给「表面阶梯 + 阴影」两重承担（阴影可靠性判据见
 * `surfaceContrast.test.ts`：相邻表面 ≥1.05 由护栏跨五主题验算，不靠人眼）。
 */
const CARD_BASE_CLASS =
  'w-full rounded-lg bg-bg-secondary p-3 text-left shadow-sm transition-colors focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none';
/** 打开态（常驻）与 hover 换底（瞬态）互斥 —— 见文件头「锚点态」。 */
const CARD_SELECTED_CLASS = 'ring-1 ring-inset ring-accent-blue/60';
const CARD_HOVER_CLASS = 'hover:bg-bg-hover';

interface WorkItemCardProps {
  item: TaskItem;
  /** `null` = 阶段轨还没拿到：右键菜单里没有可去目标（不猜一条假轨道）。 */
  plan: StagePlan | null;
  /** 这张卡片是否正开着详情岛（宿主从 `selectedId` 派生）。 */
  selected?: boolean;
  onOpen: (id: string) => void;
  /** 右键菜单选中一个 stage：宿主负责 `transition` + 失败 toast。 */
  onMove: (id: string, stage: string) => void;
}

const WorkItemCard: React.FC<WorkItemCardProps> = React.memo(
  ({ item, plan, selected = false, onOpen, onMove }) => {
    const handleOpen = useCallback(() => onOpen(item.id), [onOpen, item.id]);

    // 渲染期取一次 `now`：同一帧内所有卡片共用同一个基准，且**不读全局时钟**
    // （`relativeUpdatedAt` 是纯函数，见它的文件头 —— 内部读 `Date.now()` 会让 memo 全灭）。
    const timeLabel = cardTimeOf(item, Date.now());
    const handleMove = useCallback((stage: string) => onMove(item.id, stage), [onMove, item.id]);

    // `plan` 的引用来自 store（稳定），`item.stage` 是字符串 ⇒ 这里不会每次渲染都重建数组，
    // 卡片与菜单的 `memo` 才站得住。
    const moveTargets = useMemo(
      () =>
        plan === null || item.source !== 'local'
          ? []
          : stageNodes(plan, item.stage)
              .filter((node) => node.status === 'reachable')
              .map((node) => node.stage),
      [plan, item.stage, item.source],
    );

    const card = (
      <button
        type="button"
        data-work-item-id={item.id}
        aria-label={`Open work item ${item.title}`}
        aria-current={selected ? 'true' : undefined}
        onClick={handleOpen}
        className={cn(CARD_BASE_CLASS, selected ? CARD_SELECTED_CLASS : CARD_HOVER_CLASS)}
      >
        <span data-testid="work-item-card-title-row" className="flex min-w-0 items-start gap-1.5">
          {/* 优先级色点：卡片的第一扫读锚点。未设优先级 = 空心环（判据见 `PriorityDot`）。 */}
          <PriorityDot priority={item.priority} />
          {/* 标题是卡片的**主信息**，首行剩余宽度全归它（来源与时间已下沉到元数据行）。
              `line-clamp-3` 给三行上限：首行腾出宽度后单行容量约翻倍，三行仍让卡片高度有界
              （列是固定宽度的块，无界标题会把一列撑成瀑布）。 */}
          <span
            className={`min-w-0 flex-1 ${CARD_TEXT_MEASURE_CLASS} text-meta font-semibold break-words text-text-primary line-clamp-3`}
          >
            {item.title}
          </span>
        </span>
        {/* 元数据行：来源 / 标签 / 负责人 / 时间。
            行间 6px（`mt-1.5`）：标题与元数据挤在一起时，卡片读起来像
            「一行文本加了一串标签」，而不是「一张有层次的卡片」。 */}
        <span
          data-testid="work-item-card-meta"
          className="mt-1.5 flex flex-wrap items-center gap-1"
        >
          <TaskSourceBadge source={item.source} />
          <LabelChips labels={item.labels} />
          {item.assignee === null ? null : (
            <span className="text-micro text-text-muted">@{item.assignee}</span>
          )}
          {/* 时间在元数据行**右端**（`ml-auto`）：仍然可见，但不再挤标题。
              判据见 `utils/relativeTime.ts`：取 `updatedAt`（「多久没动过」），空串则不渲染。 */}
          {timeLabel === '' ? null : (
            <span
              data-testid="work-item-card-time"
              className="ml-auto shrink-0 text-micro text-text-muted"
            >
              {timeLabel}
            </span>
          )}
        </span>
      </button>
    );

    return (
      <li>
        {item.source === 'local' ? (
          <ContextMenu>
            <ContextMenuTrigger asChild>{card}</ContextMenuTrigger>
            <StageMoveMenu stages={moveTargets} onMove={handleMove} />
          </ContextMenu>
        ) : (
          card
        )}
      </li>
    );
  },
);
WorkItemCard.displayName = 'WorkItemCard';

export default WorkItemCard;
