import { NotificationButton } from '@/features/notification';

import { BranchItem } from './items/BranchItem';
import { ConflictsItem } from './items/ConflictsItem';
import { ConsoleItem } from './items/ConsoleItem';
import { CursorItem } from './items/CursorItem';
import { DebugItem } from './items/DebugItem';
import { GitLogItem } from './items/GitLogItem';
import { HierarchyCursorItem } from './items/HierarchyCursorItem';
import { LspSlotItem } from './items/LspSlotItem';
import { ProblemsItem } from './items/ProblemsItem';
import { ProjectSwitcherItem } from './items/ProjectSwitcherItem';
import { PromptsStatusSection } from './PromptsStatusSection';
import type { StatusBarItemDef, StatusBarSide } from './types';

/**
 * 静态 status-bar registry：左簇（project 切换器、branch、lsp 槽位、conflicts）+ 右簇 5 项。
 * lsp 槽位内部优先级互斥（install > sessions > profile），单组件直写——
 * 仅此一组互斥，不设通用认领机制。新增功能只需加 entry（无需改 StatusBar）。
 */
export const STATUS_BAR_ITEMS: StatusBarItemDef[] = [
  { id: 'project', side: 'left', order: 5, component: ProjectSwitcherItem },
  { id: 'branch', side: 'left', order: 10, component: BranchItem },
  { id: 'lsp', side: 'left', order: 20, component: LspSlotItem },
  { id: 'conflicts', side: 'left', order: 50, component: ConflictsItem },
  { id: 'prompts', side: 'right', order: 10, component: PromptsStatusSection },
  { id: 'console', side: 'right', order: 20, component: ConsoleItem },
  { id: 'gitLog', side: 'right', order: 25, component: GitLogItem },
  { id: 'debug', side: 'right', order: 30, component: DebugItem },
  { id: 'problems', side: 'right', order: 35, component: ProblemsItem },
  // 光标行的层级关系（1.4）：紧挨光标位置（order 38 < 40），两者同一行语义相邻。
  { id: 'hierarchy', side: 'right', order: 38, component: HierarchyCursorItem },
  { id: 'cursor', side: 'right', order: 40, component: CursorItem },
  { id: 'notifications', side: 'right', order: 50, component: NotificationButton },
];

/** 取某簇 items：按 order 排序，order 冲突时按 id 兜底，保证确定性。 */
export function itemsForSide(side: StatusBarSide): StatusBarItemDef[] {
  return STATUS_BAR_ITEMS.filter((d) => d.side === side).sort(
    (a, b) => a.order - b.order || (a.id < b.id ? -1 : 1),
  );
}
