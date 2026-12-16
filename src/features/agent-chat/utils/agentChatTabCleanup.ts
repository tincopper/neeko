import { deleteLiveSession } from '@/features/live-sessions/api/liveSessionsApi';
import {
  registerTabCleanup,
  useEditorStore,
  type TabCleanupContext,
} from '@/shared/store/editorStore';
import type { Tab } from '@/shared/types/tab';
import { reportFrontendError } from '@/shared/utils/errorReporting';

import { removeCachedMessages } from '../components/messageCache';

/**
 * 这个会话是否还被**别的** tab 承载（同一 `sessionId`，跨全部 tab 空间）。
 *
 * dock 关闭只该结束「没有别处展示」的辅助会话：同一会话若仍有一条中心 tab，
 * 删掉它会把那条中心 tab 一起打死（它的 `sessionId` 立刻失效）。
 */
function hostedByAnotherTab(tabKey: string, tabId: string, sessionId: string): boolean {
  for (const [key, projectTabs] of Object.entries(useEditorStore.getState().tabs)) {
    for (const tab of projectTabs.tabs) {
      if (key === tabKey && tab.id === tabId) continue;
      if (tab.data.kind === 'agent-chat' && tab.data.sessionId === sessionId) return true;
    }
  }
  return false;
}

/**
 * Agent Chat tab 关闭清理（按 surface 分流）。
 *
 * | 关闭的是 | 会话 | 理由 |
 * | --- | --- | --- |
 * | 中心 / pinned tab | **留着** | 关 tab 是收起视图。左侧那一行仍是「点回来」的入口，点击走 live-session 的激活 / 重建链（与 Terminal 的 `Stopped` 行同一条语义） |
 * | dock（左 / 右）tab | **结束** | dock 是主会话的辅助工作面，关面板即结束辅助会话；不结束会留下一条只存在于库里的 `docked_only` 幽灵行（会话已死、却永远不显示） |
 *
 * 视图卸载**不**走这里（`useAgentChat` 明确不 cancel）：只有真正的 tab 关闭才触发
 * 清理。`removeCachedMessages` 对所有 surface 都做（per-tab 内存卫生）。
 */
export function handleAgentChatTabCleanup(
  tabKey: string,
  tab: Tab,
  context: TabCleanupContext,
): void {
  if (tab.data.kind !== 'agent-chat') return;
  removeCachedMessages(tab.id);
  const sessionId = tab.data.sessionId;
  if (!sessionId) return;

  if (context.surface === 'center' || context.surface === 'pinned') return;

  if (hostedByAnotherTab(tabKey, tab.id, sessionId)) return;
  // `delete_live_session` 是「结束进程 + 摘条目 + 删持久化行」的同一个编排：
  // 它保证这条辅助会话不会以恢复行的形式回到左侧列表。
  void deleteLiveSession(sessionId).catch((err) =>
    reportFrontendError('agent-chat.closeDockedSession', err),
  );
}

/**
 * 一次性注册（`GLOBAL_OWNERS` 的 preRender owner 调用）。
 *
 * 这个模块此前**没有任何导入方** ⇒ `registerTabCleanup` 从未执行，关闭 chat tab
 * 实际上不做任何清理。现在由启动清单保证它在任何 tab 创建之前就装好，
 * 于是 dock 关闭语义不依赖某个视图是否已经被懒加载过。
 */
export function registerAgentChatTabCleanup(): void {
  registerTabCleanup('agent-chat', handleAgentChatTabCleanup);
}
