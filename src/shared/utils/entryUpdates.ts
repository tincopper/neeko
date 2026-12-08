import type { SetStateAction } from 'react';

/**
 * 把 React 的 `SetStateAction<T>` 应用到当前值（`setState` 的函数式语义）。
 *
 * 剩下的唯二消费者是 `useLocalProjects` 的 projects / activeProject setter ——
 * 连接域的条目镜像（`upsertEntryById` / `updateProjectInEntries` /
 * `buildRefreshGitHandler`）已随 `connectionStore` 一并删除：它们服务的对象
 * 不再存在，留着就是「可被误用的第二条写路径」。
 */
export function applyStateAction<T>(prev: T, action: SetStateAction<T>): T {
  if (typeof action === 'function') {
    return (action as (current: T) => T)(prev);
  }
  return action;
}
