import type { AuthMethod, Project, RemoteEntrySession } from '@/shared/types';

/**
 * 远程项目的两条纯判据（**无 React、无 store 依赖**）。
 *
 * 为什么住在 `shared/utils` 而不是某个 hook 文件：它们是「项目环境 → 连接条目」的
 * 纯映射，被 hook、组件、测试三方消费。挂在 hook 模块上会让不写 React 的消费方
 * （以及只想断言纯逻辑的测试）被迫把整条 hook 依赖链拉进来 —— 依赖方向应该是
 * hook → util，不是 hook → hook。
 *
 * 关联键是 `host`：项目环境里只有 host 能对上一条已保存的连接条目
 * （`RemoteEnv` 不携带 entry id —— 条目是在「添加连接」时生成的，项目只记环境）。
 */

/** 该项目对应的连接条目；非远程项目 / 还没建条目时 `null`。 */
export function remoteEntryOf(
  activeProject: Project | null,
  remoteEntries: readonly RemoteEntrySession[],
): RemoteEntrySession | null {
  if (!activeProject) return null;
  const env = activeProject.environment;
  if (env.type !== 'Remote') return null;
  return remoteEntries.find((entry) => entry.host === env.host) ?? null;
}

/**
 * 「这个项目是否正等着输凭据」—— 远程项目 ∧ 有对应条目 ∧ 该条目还没存过凭据。
 *
 * 输入全部由调用方传入（含 `remoteEntries` 的**新鲜度**）：本函数只做判断，不订阅。
 * 这使它的唯一语义保持可测，也避免「同一判据两个输入端、两种新鲜度」的漂移。
 */
export function needsRemoteAuthOf(
  activeProject: Project | null,
  remoteEntries: readonly RemoteEntrySession[],
  remoteAuthStore: ReadonlyMap<string, AuthMethod>,
): boolean {
  const entry = remoteEntryOf(activeProject, remoteEntries);
  return entry !== null && !remoteAuthStore.has(entry.id);
}
