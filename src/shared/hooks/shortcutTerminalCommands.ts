// eslint-disable-next-line import/no-restricted-paths -- 与 useKeyboardShortcuts 同一口径：直导避免 terminal 门面循环
import { refreshTerminalForSession } from '@/features/terminal/components/terminalCache';
// 门面（@/features/terminal）会形成 import/no-cycle：index → SplitLayout → @/shared/hooks。
// eslint-disable-next-line import/no-restricted-paths -- needs the single foreground arbitration
import { foregroundTerminalTab } from '@/features/terminal/components/terminalRouting';
import { useProjectStore } from '@/shared/store/projectStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';

/**
 * 「刷新当前终端」命令（C3 从 `useKeyboardShortcuts` 抽出，满足组件体积 ratchet）。
 *
 * tabId 必须来自前台仲裁，**不能**用 store 顶层 `activeTabId`：那是全仓唯一「跨 tab 空间」
 * 的激活态（跨项目 / 跨单元都会留旧值），配 session 内的 tabs 属于同一 defect 家族
 * （10-12 已判死、design §1.3）。
 *
 * 无激活项目或不在终端视图 → no-op。
 */
export function refreshActiveTerminal(): void {
  const proj = useProjectStore.getState();
  if (!proj.activeProjectId || !proj.isTerminalView) return;
  const session = activeWorkspaceSession(proj.activeProjectId);
  const target = foregroundTerminalTab(session);
  if (target) refreshTerminalForSession(session, target.tab.id);
}
