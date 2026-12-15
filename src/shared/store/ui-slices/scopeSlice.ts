import type { StateCreator } from 'zustand';

import type { ScopeSlice, UiStateStore } from './types';

/**
 * 项目现场的**生命周期** slice —— 只负责「某项目的现场不再存在」。
 *
 * 为什么单独一格而不是塞进 `zoneSlice` / `bottomSlice`：那两格是「项目现场里某个字段的
 * 写入口」，它们的每个 action 都以「该项目还活着」为前提。删除整行是**另一个改变理由**
 * （项目列表变了，不是用户摆了摆面板），混进去会让「槽位语义」与「项目生命周期」互相牵连。
 *
 * 也刻意**不放进两个 facade 的收窄类型**（`DockSlice` / `BottomPanelSlice`）：面板消费者
 * 永远不该 prune。它的唯一装配点是组合根的 `projectUiScopePrune`（集合差判据在那里），
 * 因为删除项目有多条路径（后端 `remove_project`、前端投影同步、将来的批量清理），
 * 挂在某一条路径上必然漏。
 */
export const createScopeSlice: StateCreator<UiStateStore, [], [], ScopeSlice> = (set) => ({
  dropProjects: (projectIds) =>
    set((state) => {
      const doomed = projectIds.filter((id) => id in state.byProject);
      // 无命中时返回原引用：prune 在每次 `projects` 变化后都会跑，不该无谓刷新订阅者。
      if (doomed.length === 0) return state;
      const byProject = { ...state.byProject };
      for (const id of doomed) delete byProject[id];
      return { byProject };
    }),
});
