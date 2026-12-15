// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import { useUiStateStore } from '@/shared/store/uiStateStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { createProject } from '@/testing/factories';
import { seedBottomPanel } from '@/testing/uiState';

import { installProjectUiScopePrune } from '../projectUiScopePrune';

/**
 * prune 的判据是 **`byProject` 键 ∖ `projects[].id` 的集合差**，且必须区分
 * 「项目被删了」与「项目列表还没水合」—— 这两件事在 `projects` 上都表现为
 * 「某键不在列表里」，而后果完全相反（清掉用户现场 vs 什么都不做）。
 *
 * 所以本用例必须有一条 rehydrate 时序的负例：`projects === []` 时一个键都不许删。
 * 撤销那道守卫（改成「不在 projects 里就删」）该用例就会红 —— 这正是「首启清空所有
 * 项目现场」的形态。
 */

const A = 'proj-a' as ProjectId;
const B = 'proj-b' as ProjectId;

function seedScope(ids: readonly ProjectId[]): void {
  for (const id of ids) seedBottomPanel(id, 'debug');
}

function scopeKeys(): string[] {
  return Object.keys(useUiStateStore.getState().byProject).sort();
}

beforeEach(() => {
  useUiStateStore.setState({ byProject: {} });
  useProjectStore.setState({ projects: [createProject({ id: A }), createProject({ id: B })] });
});

describe('installProjectUiScopePrune', () => {
  it('should_drop_scope_of_removed_project_and_keep_live_ones', () => {
    seedScope([A, B]);
    const uninstall = installProjectUiScopePrune();
    expect(scopeKeys()).toEqual([A, B]);

    useProjectStore.setState({ projects: [createProject({ id: A })] });

    expect(scopeKeys()).toEqual([A]);
    uninstall();
  });

  it('should_keep_scope_when_project_list_is_not_hydrated_yet', () => {
    seedScope([A, B]);
    // rehydrate 时序：`projects` 尚未加载（空数组），而 `byProject` 已从持久化恢复
    useProjectStore.setState({ projects: [] });
    const uninstall = installProjectUiScopePrune();

    expect(scopeKeys()).toEqual([A, B]);
    uninstall();
  });

  it('should_stop_pruning_after_uninstall', () => {
    seedScope([A, B]);
    const uninstall = installProjectUiScopePrune();
    uninstall();

    useProjectStore.setState({ projects: [createProject({ id: A })] });

    expect(scopeKeys()).toEqual([A, B]);
  });
});
