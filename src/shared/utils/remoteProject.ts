import type { AuthMethod, Project } from '@/shared/types';

/**
 * 远程项目的纯判据（**无 React、无 store 依赖**）。
 *
 * 为什么住在 `shared/utils` 而不是某个 hook 文件：它们是「项目环境 → 凭据」的纯映射，
 * 被 hook、组件、测试三方消费。挂在 hook 模块上会让不写 React 的消费方（以及只想断言
 * 纯逻辑的测试）把整条 hook 依赖链拉进来 —— 依赖方向应该是 hook → util，不是 hook → hook。
 *
 * **凭据只有一份表示**：`ProjectEnvironment::Remote.auth`。没有 `remoteAuthStore`、
 * 没有 `pendingAuthEntry`、没有 `saved_auth` —— 三者都曾是同一事实的第二份副本，
 * 而副本一旦与 `environment` 的新鲜度不同步，「远程项目需不需要输凭据」就会有两个答案
 * （事故：重启后副本为空 ⇒ 凭据页永不出现 / 永远出现）。
 */

/** 「尚未提供凭据」是环境的合法状态（Rust `AuthMethod::Unset`）。 */
export function isUnsetAuth(auth: AuthMethod | null | undefined): boolean {
  return auth === null || auth === undefined || auth === 'Unset';
}

/**
 * 该项目当前可用的凭据；`null` = 尚未提供。
 *
 * 单一输入 = `activeProject`。判据不读任何 store：凭据的新鲜度就是
 * `projectStore.projects` 的新鲜度（写回唯一路径是 `set_remote_project_auth` 命令）。
 */
export function remoteAuthOf(activeProject: Project | null): AuthMethod | null {
  if (!activeProject) return null;
  const env = activeProject.environment;
  if (env.type !== 'Remote') return null;
  return isUnsetAuth(env.auth) ? null : env.auth;
}

/**
 * 「这个项目是否正等着输凭据」—— 远程项目 ∧ 尚未提供凭据。
 *
 * 单参数：`needsRemoteAuth` 曾经收一个 `remoteAuthStore` 参数，于是「谁是权威」在调用点
 * 各说各话。现在判据只依赖项目本身，调用方无法再传入第二份输入。
 */
export function needsRemoteAuthOf(activeProject: Project | null): boolean {
  if (!activeProject || activeProject.environment.type !== 'Remote') return false;
  return remoteAuthOf(activeProject) === null;
}

/**
 * 远程项目的建连三元组（host / port / username），非远程返回 `null`。
 *
 * 用途：需要「往哪个连接发命令」而不需要凭据的场合（凭据页标题、连接分组键）。
 * 需要凭据的场合用 {@link remoteAuthOf}，两者刻意分开 —— 合并成一个「可空的环境」
 * 会让调用方在「有连接但没凭据」时拿到 `null` 并误判成「没有连接」。
 */
export function remoteTargetOf(
  activeProject: Project | null,
): { host: string; port: number; username: string } | null {
  if (!activeProject) return null;
  const env = activeProject.environment;
  if (env.type !== 'Remote') return null;
  return { host: env.host, port: env.port, username: env.username };
}
