import React from 'react';

import { cn } from '@/lib/utils';

import type { WorkItemPriority } from '../types';

/**
 * 工作项的三种小标签（stage / 优先级 / 标签）：卡片、列表行、详情共用**同一份**实现。
 *
 * # 为什么不各自内联
 *
 * 同样的 `text-text-muted` 写在三处，漂移是静默的：卡片上 P0 是红的、
 * 列表行上还是灰的，没有任何测试会失败。语义色的 `Record` 也只能有一份 —— 新增优先级档位时
 * 缺一格要编译失败（`Record<WorkItemPriority, …>` 保证），三元链则会悄悄落到「默认灰」。
 *
 * 视觉层只走 token 类名：`text-accent-*` / `bg-bg-*` / `text-text-*`。硬编码色值
 * 在亮色与 Claude 主题下不跟随切换，护栏 `check_ui_style_tokens` 会拦。
 *
 * # 线条语言（2026-11-22 C 方案）
 *
 * 三种 chip **全部去描边**，与侧栏 11-21「砍掉所有线条」的定案对齐 —— 一张卡片上
 * 标题 + 2~4 枚 chip 全是描边框，一屏 20+ 条线。替代语汇：
 *
 * | chip | 旧（描边） | 新（淡底） |
 * | --- | --- | --- |
 * | 优先级 | 1px 语义色描边 | 语义色 10% 淡底 + 语义色文字 |
 * | 标签 | 1px 弱描边 | `bg-bg-tertiary` 表面底 + muted 文字 |
 * | stage | 本就无描边（表面底） | 不变 |
 *
 * 同族先例：`bg-accent-blue/10` 等透明度写法在 `ShortcutPanel` / `OpenIdeButton` 等处已是既有惯例。
 */

/** 优先级的语义色：P0 最重（红），逐级降低，P3 与元数据同色。 */
const PRIORITY_CLASS: Record<WorkItemPriority, string> = {
  p0: 'bg-accent-red/10 text-accent-red',
  p1: 'bg-accent-orange/10 text-accent-orange',
  p2: 'bg-accent-yellow/10 text-accent-yellow',
  p3: 'bg-bg-tertiary text-text-muted',
};

const PRIORITY_LABEL: Record<WorkItemPriority, string> = {
  p0: 'P0',
  p1: 'P1',
  p2: 'P2',
  p3: 'P3',
};

const CHIP_BASE = 'inline-flex shrink-0 items-center rounded px-1 py-0.5 text-micro';

interface StageChipProps {
  stage: string;
}

/** stage 是数据（后端下发），不是联合类型 —— 这里只渲染，不判断合法性。 */
export const StageChip: React.FC<StageChipProps> = React.memo(({ stage }) => (
  <span data-stage-chip={stage} className={cn(CHIP_BASE, 'bg-bg-tertiary text-text-secondary')}>
    {stage}
  </span>
));
StageChip.displayName = 'StageChip';

interface PriorityChipProps {
  /** `null` = 没设优先级（不是 P3，也不画一个「无」的 chip）。 */
  priority: WorkItemPriority | null;
}

export const PriorityChip: React.FC<PriorityChipProps> = React.memo(({ priority }) => {
  if (priority === null) return null;
  return (
    <span
      data-priority={priority}
      className={cn(CHIP_BASE, 'font-semibold', PRIORITY_CLASS[priority])}
    >
      {PRIORITY_LABEL[priority]}
    </span>
  );
});
PriorityChip.displayName = 'PriorityChip';

/**
 * 优先级色点（2026-11-22 C 方案）：卡片与列表行的**扫读锚点** —— 余光扫出「哪条最急」。
 *
 * # 为什么是色点而不是只靠文字 chip
 *
 * 文字 chip 是详情层的完整信息；列表/看板层要的是**不读字就能定位**。色点只在
 * 「看板卡片 / 列表行」上替代文字 chip（文字 chip 留给详情），两处共用本组件。
 *
 * # 未设优先级 = 空心环
 *
 * 空心（1px muted 描边）与实心档在形状上可分：它表示「这条没有优先级」这个事实，
 * 而不是把「没设」伪装成最弱档 P3 —— 后者会让用户以为有条目被降级了。
 *
 * # 色点必须有**可读名称**（不能 `aria-hidden`）
 *
 * 它替代的正是文字 chip 的信息。若把颜色对读屏隐藏，优先级就从可访问性树里彻底消失 ——
 * 视力用户靠余光拿到的「哪条最急」，读屏用户一点都拿不到（旧 `PriorityChip` 至少读出
 * "P0"）。所以给 `role="img"` + `aria-label`：颜色是**视觉捷径**，名称才是信息本体。
 */
const PRIORITY_DOT_CLASS: Record<WorkItemPriority, string> = {
  p0: 'bg-accent-red',
  p1: 'bg-accent-orange',
  p2: 'bg-accent-yellow',
  p3: 'bg-text-muted',
};

/** 读屏名称：复用文字 chip 的档位标签，两处不会漂移。 */
function priorityAriaLabel(priority: WorkItemPriority | null): string {
  return priority === null ? 'No priority' : `Priority ${PRIORITY_LABEL[priority]}`;
}

export const PriorityDot: React.FC<PriorityChipProps> = React.memo(({ priority }) => (
  <span
    role="img"
    data-testid="work-item-priority-dot"
    data-priority={priority ?? 'none'}
    aria-label={priorityAriaLabel(priority)}
    className={cn(
      'size-1.5 shrink-0 rounded-full',
      priority === null ? 'border border-text-muted' : PRIORITY_DOT_CLASS[priority],
    )}
  />
));
PriorityDot.displayName = 'PriorityDot';

interface LabelChipsProps {
  labels: string[];
}

/** 标签按原样渲染，**不截断**：标签是用户自己写的检索锚点，截断后就不认识了。 */
export const LabelChips: React.FC<LabelChipsProps> = React.memo(({ labels }) => {
  if (labels.length === 0) return null;
  return (
    <>
      {labels.map((label) => (
        <span
          key={label}
          data-label-chip={label}
          className={cn(CHIP_BASE, 'bg-bg-tertiary text-text-muted')}
        >
          {label}
        </span>
      ))}
    </>
  );
});
LabelChips.displayName = 'LabelChips';
