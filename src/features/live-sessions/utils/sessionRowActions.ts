import { useCloseConfirmStore } from '@/features/editor/store/closeConfirmStore';
import { closeAllEditorTabs, closeEditorTab, moveWorkspaceTabs } from '@/features/terminal';
import { sessionTab } from '@/shared/selectors/liveSessionSelectors';
import { useEditorStore } from '@/shared/store/editorStore';
import type { SessionView } from '@/shared/types/liveSessions';
import { reportFrontendError } from '@/shared/utils/errorReporting';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import {
  deleteLiveSession,
  deleteUnitLiveSessions,
  moveUnit as moveUnitCommand,
  renameLiveSessionTitle,
} from '../api/liveSessionsApi';

/**
 * 侧栏会话行的两项**动作**（改名 / 删除）—— 无 React，可直测。
 *
 * 与 `hooks/useSessionRowActions` 分家：那边只做 React 绑定（`useCallback` 包一层），
 * 判据与顺序都在这里。于是「删除一条会话」只有**一处**实现 —— 未来的批量删除、
 * 命令面板、右键菜单都从这里调，不会各自再写一遍顺序。
 *
 * ## 改名为什么是 `user` 来源
 *
 * `TitleSource` 的质量序是 `Placeholder < Prompt < Native < User` —— 手改名落最高级，
 * 于是**任何自动来源都不再覆盖它**（`should_upgrade` 已保证）。来源由后端在
 * `rename_live_session` 里固定：IPC 不再接受前端声明 `source`（前端可控的来源曾让任意
 * 终端字节流伪装成 `Native` 覆盖用户改名）。
 *
 * 改名**不**置位 `has_user_input`：给一条还没被用过的会话改名，不该让它凭空出现在侧栏
 * （可见性判据只有「已经在用」，改的只是名字）。
 *
 * ## 删除的两条不变量
 *
 * 1. **先问**。删除不可撤销（活着的话进程会结束、行会消失），确认宿主与「关 tab」
 *    共用一套（`closeConfirmStore`）—— 再开一套就要把 `hostMounted` 那条「无宿主时
 *    立即 cancel，否则调用方永久挂起」的守卫再写一遍，漏写的那份表现为操作静默失效。
 * 2. **先关 tab，再删条目**。tab 是「这条会话的视图」：会话没了还留一个死终端面板
 *    只是噪声；反过来（先删条目）会让 tab 的关闭路径再去关一个已不存在的进程，
 *    后端只能记一条「unknown session」告警。顺序是这里唯一能避免它的地方，
 *    后端 `delete_live_session` 的文档也把这条前置条件写明了。
 */

/** 改名：落 `user` 来源（失败上报到统一错误面，不静默）。 */
export function renameSession(session: SessionView, title: string): void {
  // 失败不静默：这条通道漏了会表现为「改了名又变回去」，用户会以为是自动标题的锅。
  void renameLiveSessionTitle(session.sessionId, title).catch((err) =>
    reportFrontendError('live-sessions.rename', err),
  );
}

/**
 * 删除：确认 → 关掉承载它的 tab → 后端结束进程并摘掉条目。
 *
 * @returns 是否真的发起了删除（`false` = 用户取消）。
 */
export async function deleteSession(session: SessionView): Promise<boolean> {
  // 标题由后端保证非空（无真标题时是身份标签），不在这里再编一道兜底。
  if ((await useCloseConfirmStore.getState().requestSessionDelete(session.title)) !== 'delete') {
    return false;
  }

  const tabs = useEditorStore.getState().tabs[session.workspaceKey]?.tabs ?? [];
  const tab = sessionTab(session, tabs);
  if (tab) closeEditorTab(session.workspaceKey, tab.id);

  await deleteLiveSession(session.sessionId).catch((err) =>
    reportFrontendError('live-sessions.delete', err),
  );
  return true;
}

/**
 * 拆除一个单元的**全部**会话（删除 worktree / 回收无人单元时用）。
 *
 * 顺序固定，**与 [`deleteSession`] 同一口径**：
 *
 * 1. `closeAllEditorTabs(workspace.key)` —— 关掉该 tab 空间的每个 tab，销毁它们的 PTY
 *    缓存，并清掉 `editorStore.tabs[key]`（这一步同时**替掉**了只做一半的
 *    `cleanupTerminalsForTabKey`：会话删掉后那一排 tab 只是死面板）；
 * 2. `deleteUnitLiveSessions(workspace)` —— 后端按归属门逐条结束进程 + 摘条目 + 删持久化行。
 *
 * 反过来（先删条目）会让 tab 的关闭路径再去关一批已不存在的进程。错误**不吞**：调用方
 * （删 worktree 的两条路径）必须能在成员会话拒绝时中止后续动作。
 *
 * 跨 feature 的调用方只经 `features/live-sessions` 门面导入本函数。
 *
 * @returns 后端真正删掉的条数（前端不重算）。
 */
export async function deleteUnitSessions(workspace: WorkspaceSession): Promise<number> {
  closeAllEditorTabs(workspace.key);
  return deleteUnitLiveSessions(workspace);
}

/**
 * 单元改名：**会话跟着搬**（不是拆掉）—— 后端把条目改指新地址，前端把 tab 空间与终端
 * 缓存换到新 key。返回**后端铸造**的新地址（后续用它当激活态 / 新 tab 空间键）。
 *
 * 为什么必须一次调用而不是「先删后建」：改名后 agent 还在跑，拆掉就是用户丢一轮工作。
 *
 * 那一次 IPC（`moveUnit`）在组合根里是**两半**：会话条目搬迁 + 团队的注册地址
 * （`workspace_worktree`）改指新路径。前端不需要知道第二半的存在，也没有第二半的补偿动作。
 *
 * 失败时的回落是**拆除**而不是什么都不做：归一 / 搬家失败意味着旧 key 下的条目再也挂不上
 * 任何行（同删除制造的那种孤儿），所以按删除口径收尾（best-effort，不掩盖原始错误）
 * 再把错误上抛。注意调用时机：本函数在 `git worktree move` **成功之后**才被调用 ——
 * 失败时树已经改名完成，所以调用方的收尾（槽位作废 / 激活态 / 列表刷新）不得因此跳过。
 *
 * `moveWorkspaceTabs` 必须在 IPC **成功之后**才执行：失败分支已经把会话与 tab 一起拆掉了。
 *
 * 跨 feature 的调用方只经 `features/live-sessions` 门面导入本函数。
 */
export async function moveUnit(
  workspace: WorkspaceSession,
  newPath: string,
): Promise<WorkspaceSession> {
  let next: WorkspaceSession;
  try {
    const canonical = await moveUnitCommand(workspace, newPath);
    next = WorkspaceSession.of(workspace.projectId, canonical);
  } catch (err) {
    await deleteUnitSessions(workspace).catch(() => undefined);
    throw err;
  }
  moveWorkspaceTabs(workspace.key, next.key);
  return next;
}
