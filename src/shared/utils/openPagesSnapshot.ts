/**
 * 应用重启恢复（open pages）的**快照契约**：DTO、序列化 / 反序列化、localStorage 读写。
 *
 * # 快照只描述「上次 UI 想显示什么」
 *
 * 它**不**复制任何运行期事实：文件内容 / 脏标记、聊天消息、终端输出、浏览器历史栈、
 * composer 草稿、队列 prompt、回调函数一律不落盘。终端与 Agent Chat 只保存**会话引用**
 * （`sessionId`），恢复时由 live session 域按自己的事实重新决定怎么建 tab。
 *
 * 因此本模块是纯函数 + 一个 storage 边界，不含任何恢复编排（那在
 * `src/app/hooks/useOpenPagesRestore.ts`）。
 *
 * # 身份
 *
 * 空间地址存 `{ projectId, worktreePath }` **分量**，恢复时经 `WorkspaceSession.of` 重建 ——
 * 不从 `WorkspaceKey` 字符串拆装（红线 12：key 的 mint / codec 只有 workspaceRef 一处）。
 */

// 实现按职责拆在 `./open-pages-snapshot/`（types / serialize / parse / storage），
// 此文件只保留公开面 re-export，消费者继续经 `@/shared/utils/openPagesSnapshot` 导入。
export {
  OPEN_PAGES_MAX_BYTES,
  OPEN_PAGES_MAX_TABS,
  OPEN_PAGES_SNAPSHOT_VERSION,
  OPEN_PAGES_STORAGE_KEY,
} from './open-pages-snapshot/constants';
export { parseOpenPagesSnapshot } from './open-pages-snapshot/parse';
export {
  serializeLayout,
  serializeOpenPagesSnapshot,
  serializePageTab,
} from './open-pages-snapshot/serialize';
export {
  clearOpenPagesSnapshot,
  readOpenPagesSnapshot,
  writeOpenPagesSnapshot,
} from './open-pages-snapshot/storage';
export type {
  OpenPagesSnapshotSource,
  PersistedAgentChatTab,
  PersistedBrowserTab,
  PersistedConversationTab,
  PersistedDiffTab,
  PersistedEditorGroup,
  PersistedEditorSplitLayout,
  PersistedFileTab,
  PersistedHtmlPreviewTab,
  PersistedOpenPagesSnapshot,
  PersistedPageSpace,
  PersistedPageTab,
  PersistedPrDetailTab,
  PersistedTeamBoardTab,
  PersistedTeamTaskTab,
  PersistedTerminalTab,
  PersistedWorkspaceRef,
} from './open-pages-snapshot/types';
