/**
 * live-sessions 域的公开面（跨 feature 只允许经本文件导入）。
 *
 * 该域负责：把后端注册表快照接到前端（`useLiveSessionsBridge`），并装配侧栏会话子列表
 * （`UnitSessionList`）。状态 / 标题的**事实**在后端，本域不做任何推断。
 */

export { default as UnitSessionList } from './components/UnitSessionList';
/**
 * 项目层的团队容器（装配件）。
 *
 * 宿主（本地项目卡 / WSL·SSH 连接卡）只挂它，不直接认识团队域：能力（接管 PTY / 切面板）
 * 在本域与终端域之间绑定好再注入 —— 团队域组件保持对终端域一无所知。
 */
export { default as ProjectTeamEntries } from './components/ProjectTeamEntries';
export { useActivateSession } from './hooks/useActivateSession';
/**
 * 「切项目 + 切单元」的唯一序列（`activateUnit` 的 React 绑定）。
 *
 * 导出的理由与 `useActivateSession` 同：跨域动作（打开团队面板 / 接管会话）必须先让那个
 * 单元成为当前态，而「怎么切」只有这一处实现。
 */
export { useActivateUnit } from './hooks/useActivateUnit';
export { useLiveSessionsBridge } from './hooks/useLiveSessionsBridge';
/**
 * 拆除一个单元的全部会话（关 tab 空间 → 后端结束进程并摘条目）。
 *
 * 跨 feature 的唯一入口（删 worktree 的两条路径都调它）：完成顺序与 `deleteSession`
 * 同一口径，调用方**只能**在 `remove_worktree` **之前** await 它（失败即中止删树）。
 */
export { deleteUnitSessions } from './utils/sessionRowActions';
/**
 * 单元改名：会话跟着搬（后端改指新地址 + 团队注册地址一并改指）+ tab 空间与终端缓存换到新 key。
 *
 * 调用方只能在 `rename_worktree` **之后** await 它（树先到位才能真正归一），并用返回的
 * canonical 地址更新激活态；失败分支已按删除口径收口并上抛，调用方不得再动树。
 */
export { moveUnit } from './utils/sessionRowActions';
/**
 * 「按会话重建一条 tab」的执行侧（无 React）。
 *
 * 侧栏点击与**重启恢复**共用同一条实现：恢复器拿到 live session 后不自己拼 tab，
 * 只说「这条会话请建回来」，配额 / id / 恢复载荷全部由本函数与它调用的域端口决定。
 */
export { recreateSessionTab } from './utils/sessionTabFactory';
