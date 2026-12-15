import { useProjectStore } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';

/**
 * 项目现场（`byProject`）的 prune —— 项目消失时删掉它的 `zones` / 底部槽占用。
 *
 * ## 为什么在组合根，而不是某个删除动作里
 *
 * 判据是**集合差**（`byProject` 键 ∖ `projects[].id`），不是「某条删除路径做了清理」：
 * 项目消失的路径至少有三条（后端 `remove_project`、`useConnectionProjects` 的前端投影
 * 同步、将来的批量清理），挂在任一单点上必然漏 —— 漏掉的后果是**内存里永远留着孤儿
 * 现场**（不致命但会随会话增长）。
 *
 * ## 为什么必须区分「列表为空」与「项目被删光」
 *
 * `persist` 的 rehydrate 是同步的，而 `projects` 由后端加载（异步）：水合那一刻
 * `projects` 仍是 `[]`，而 `byProject` 已从磁盘恢复。若把「键不在 projects 里」当判据直接
 * 执行，首启就会把用户**所有**项目的视图现场清空 —— 这正是 sanitize 刻意不做 prune 的
 * 理由（见 `shared/store/ui-slices/sanitize.ts` 文件头第 3 条）。
 *
 * 因此：`projects` 为空 = 「还不知道有哪些项目」⇒ no-op。真正的空列表在 UI 上也没有
 * 任何项目现场可看，留着那些行不会误导任何人。
 *
 * @returns 卸载函数（`GLOBAL_OWNERS` 的 cleanup 契约；单测也用它隔离订阅）。
 */
export function installProjectUiScopePrune(): () => void {
  const prune = () => {
    // `Set<string>`（而不是 `Set<ProjectId>`）：`byProject` 是持久化恢复的字符串键表，
    // prune 要比的正是这两张表，而不是重新铸造项目身份。
    const live = new Set<string>(useProjectStore.getState().projects.map((project) => project.id));
    // 未水合：`projects === []` 不等于「所有项目都被删了」（见文件头第 2 条）。
    if (live.size === 0) return;

    const orphans = Object.keys(useUiStateStore.getState().byProject).filter(
      (projectId) => !live.has(projectId),
    );
    if (orphans.length > 0) useUiStateStore.getState().dropProjects(orphans);
  };

  // 装上即对齐一次：持久化恢复的现场可能与当前项目列表已经不一致。
  prune();
  return useProjectStore.subscribe((state, previous) => {
    // `projects` 是新数组才可能增删项目（`statuses` / `git_info` 的更新不动它）。
    if (state.projects !== previous.projects) prune();
  });
}
