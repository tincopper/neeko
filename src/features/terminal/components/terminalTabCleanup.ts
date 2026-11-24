import { useEditorStore } from '@/shared/store/editorStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  destroyTerminalsForSession,
  destroyTerminalsForTab,
  rekeyTerminalsForSession,
} from './terminalCache';

/**
 * tab 空间清理 —— 直接按 editor 组键（canonical `WorkspaceKey`，裸 `projectId` 亦按主 checkout 解析）
 * 构造 session，再走 terminal 寻址 API。
 *
 * 新键（`session.key` + SEP + tabId + SEP + paneId）下**不需要**「两个命名空间换算」：
 * session.key 直接是键前缀，`terminalAddressPrefixOfTab` / `terminalAddressPrefix` 已精确覆盖，
 * 旧的 `P:wt:path` 前缀换算与冒号段匹配随之退役。
 */

/** Tear down local / WSL / remote terminal PTY caches for a single editor tab. */
export function cleanupTerminalsForTab(
  tabKey: string,
  tabId: string,
  options: { keepSession?: boolean } = {},
): void {
  destroyTerminalsForTab(WorkspaceSession.fromKeyOrId(tabKey), tabId, options);
}

/**
 * Tear down all terminal caches associated with a tab space (canonical
 * `WorkspaceKey`, or a bare `projectId` = main space), used when clearing every
 * tab in that space.
 */
export function cleanupTerminalsForTabKey(tabKey: string): void {
  destroyTerminalsForSession(WorkspaceSession.fromKeyOrId(tabKey));
}

/** Close one editor tab and recycle any terminal PTY behind it.
 *
 * `keepSession` = 「后台运行」：tab 收起来，进程继续跑（会话列表仍监控它的状态）。
 */
export function closeEditorTab(
  tabKey: string,
  tabId: string,
  options: { keepSession?: boolean } = {},
): void {
  cleanupTerminalsForTab(tabKey, tabId, options);
  useEditorStore.getState().closeTab(tabKey, tabId);
}

/** Close every tab in a tab space and recycle terminal PTYs. */
export function closeAllEditorTabs(tabKey: string): void {
  const existing = useEditorStore.getState().tabs[tabKey];
  if (existing) {
    for (const tab of existing.tabs) {
      cleanupTerminalsForTab(tabKey, tab.id);
    }
  }
  cleanupTerminalsForTabKey(tabKey);
  useEditorStore.getState().clearProjectTabs(tabKey);
}

/**
 * 单元改名：tab 空间 + 终端缓存一起搬到新 key（**进程不结束**，agent 继续跑）。
 *
 * 两半必须一起搬 —— 少搬任何一半都是僵尸形态：
 * - 只搬 tab 空间 ⇒ 终端缓存仍挂旧前缀，视图重建时按新 key 查不到 ⇒ **新建 PTY**
 *   （旧进程变成看不见的泄漏，会话被复制一份）；
 * - 只搬缓存 ⇒ tab 不可达（`tabs[key]` / `editorLayout[key]` 还在旧键上）。
 *
 * 两个键都由 `WorkspaceSession.key` 铸出（地址是身份），本层不做任何字符串拼接。
 */
export function moveWorkspaceTabs(fromKey: string, toKey: string): void {
  rekeyTerminalsForSession(
    WorkspaceSession.fromKeyOrId(fromKey),
    WorkspaceSession.fromKeyOrId(toKey),
  );
  useEditorStore.getState().moveTabSpace(fromKey, toKey);
}
