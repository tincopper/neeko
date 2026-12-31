import type { FileTreeGitStatus } from '@/shared/types';

import type { BadgeLetter, DominantStatus } from './types';

/**
 * 状态 → 展示词表的单一事实源（badge 字母 / 文字色 / 圆点色 / 徽标 chip）。
 *
 * 颜色惯例（需求演进记录）：对齐 JetBrains 官方文件状态色 —— added=绿、
 * modified/renamed=蓝、untracked(Unversioned)=砖红、deleted=橙、conflict=亮红、ignored=灰。
 *
 * 所有颜色类一律走 `--git-status-*` 专用令牌（不借用 UI 的 `--accent-*`）：
 * git 状态色与主题主色是两套语义，混用会导致「改状态色 = 改全主题」。
 * 映射见 `src/styles/themes/*.css` 的 `--git-status-*` 段（兜底在 `styles/base/variables.css`）。
 * 文件树名字色 / dot / diff 徽标 chip / commit log 图标 均从本表派生，
 * 禁止任何消费方私持 `text-accent-*` 或徽标对照表。
 */
export const STATUS_PRESENTATION: Record<
  DominantStatus,
  { badge: BadgeLetter; textClass: string; dotClass: string; chipClass: string }
> = {
  conflict: {
    badge: '!',
    textClass: 'text-git-status-conflict',
    dotClass: 'bg-git-status-conflict',
    chipClass: 'text-git-status-conflict bg-git-status-conflict/15',
  },
  deleted: {
    badge: 'D',
    textClass: 'text-git-status-deleted',
    dotClass: 'bg-git-status-deleted',
    chipClass: 'text-git-status-deleted bg-git-status-deleted/15',
  },
  modified: {
    badge: 'M',
    textClass: 'text-git-status-modified',
    dotClass: 'bg-git-status-modified',
    chipClass: 'text-git-status-modified bg-git-status-modified/15',
  },
  renamed: {
    badge: 'R',
    textClass: 'text-git-status-modified',
    dotClass: 'bg-git-status-modified',
    chipClass: 'text-git-status-modified bg-git-status-modified/15',
  },
  untracked: {
    badge: 'U',
    textClass: 'text-git-status-untracked',
    dotClass: 'bg-git-status-untracked',
    chipClass: 'text-git-status-untracked bg-git-status-untracked/15',
  },
  added: {
    badge: 'A',
    textClass: 'text-git-status-added',
    dotClass: 'bg-git-status-added',
    chipClass: 'text-git-status-added bg-git-status-added/15',
  },
};

/** 变更字母 → 主导状态（从展示表派生，避免字母与状态出现两份对照）。 */
const LETTER_TO_STATUS = new Map<string, DominantStatus>();
for (const status of Object.keys(STATUS_PRESENTATION) as DominantStatus[]) {
  LETTER_TO_STATUS.set(STATUS_PRESENTATION[status].badge, status);
}

/**
 * 变更字母（M/A/D/R/U/!）→ 名字色 class。commit log 图标等字母形态消费方
 * 统一经此回落；未知字母回落到 modified（与既有 diff 徽标默认一致），返回值永不为空。
 */
export function statusLetterToTextClass(letter: string): string {
  return STATUS_PRESENTATION[LETTER_TO_STATUS.get(letter) ?? 'modified'].textClass;
}

/** 变更字母 → 徽标 chip 类（text + 半透明底色）；未知字母回落 modified。 */
export function statusLetterToChipClass(letter: string): string {
  return STATUS_PRESENTATION[LETTER_TO_STATUS.get(letter) ?? 'modified'].chipClass;
}

/**
 * 高亮行（选中/激活）统一的文件名色。单一来源：派生函数与本常量共用，
 * 不允许消费方各自写 `text-text-primary` 字面量后慢慢漂移。
 *
 * ## 为什么放在这里（而不是 `ui/`）
 *
 * 它属于本模块的**优先级链**（`highlighted > status > ignored > 默认`），
 * 离开链就没有意义。目前也无第二个非 git 列表需用它 —— 为单个消费方建
 * 抽象层违反 YAGNI。
 *
 * **迁移判据**：出现第二个非 git 列表要表达“高亮行文字色”时，把它（连同这条链的
 * 高亮规则）搬到 `src/ui/` 或 `rowPresentation` 类模块 —— 那时它才是通用约定，
 * 也不应该让非 git 调用方反向依赖 git 装饰模块。
 */
export const HIGHLIGHTED_NAME_CLASS = 'text-text-primary';

/**
 * 单一状态 → 行尾徽标（badge 字母 + chip 类）；无状态返回 null。
 *
 * 文件树（FileTreeRow）只有节点上的 `git_status`（无 summary），不能走
 * `summaryToBadge`；两者共用本函数，避免各持一份字母/色板对照表。
 */
export function statusToBadgePresentation(
  status: FileTreeGitStatus | null | undefined,
): { badge: BadgeLetter; chip: string } | null {
  if (!status) return null;
  const p = STATUS_PRESENTATION[status];
  return { badge: p.badge, chip: p.chipClass };
}

/**
 * 文件树叶子级名字色（呈现派生）。优先级链单处收敛（词表封闭约定不变）：
 * `highlighted(text-primary) > conflict > deleted > modified > renamed > untracked >
 * added > ignored(dimmed) > 默认`
 *
 * ## 为什么高亮行不保留状态色/强调色（2026-10-28 修正）
 *
 * 名字色画在 `--bg-selected` 上，而那是**不透明的浅一档表面**：
 * 中等亮度的彩色文字一选中就被吃掉一截（实测 light added 2.26、claude deleted 2.45、
 * one-dark-pro untracked 2.05 —— 都低于 WCAG 1.4.11 的 3.0）。
 *
 * 曾经这里返回 `text-accent`，而 `text-accent` 是 shadcn 的** accent 底色 token**
 * （`--accent = rgba(var(--accent-blue-rgb), 0.12)`），于是选中行的文件名被画成
 * 12% 透明的字 —— 对比度 1.10~1.21，等于水印。
 *
 * 所以高亮行统一回中性前景色（对比度 3.47~11.24），状态交给行尾徽标。
 * 回归由两条断言锁住：`gitFileDecoration.test.ts`「高亮行颜色与状态无关」+
 * `themeTokens.test.ts`「text-primary vs bg-selected ≥ 3.0」。
 * `text-accent` 已被 `check_ui_style_tokens` 禁止当文字色使用。
 */
export function statusToNameColorClass(
  status: FileTreeGitStatus | null | undefined,
  ignored: boolean,
  highlighted: boolean,
): string {
  if (highlighted) return HIGHLIGHTED_NAME_CLASS;
  if (status) return STATUS_PRESENTATION[status].textClass;
  if (ignored) return 'text-text-muted';
  return 'text-text-primary';
}
