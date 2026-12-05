/**
 * 「打开实现候选列表」的**唯一**装配点。
 *
 * 为什么抽出来：同一份列表有两个入口 —— 键位（`useLspHierarchyNavigation`）与
 * gutter lens / 状态栏提示（`useHierarchyLens`）。各写一份 `openImplementations({...})`
 * 的后果不是重复几行，而是**两个入口的跳转执行器不同**：某个入口忘了注入
 * `navigate`，列表回车就退回 `openProjectFile` 的读盘路径，项目外只读文件 / `jdt://`
 * 目标直接打不开（而另一个入口正常），排查时极难归因。
 *
 * 只做「绑定 projectId + 注入 navigate」这一件事，不持有任何状态。
 */
import { useCallback } from 'react';

import type { HierarchyRole, HierarchyTarget } from '@/features/lsp';
import { useSymbolNavStore } from '@/features/symbol-nav/store/symbolNavStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/** 单目标的跳转执行器（与 `navigateToLocation` 的调用形态一致）。 */
export type HierarchyTargetNavigator = (
  target: HierarchyTarget,
  preloadedContent?: string | null,
) => void;

export type OpenImplementations = (
  targets: HierarchyTarget[],
  symbolHint: string | undefined,
  role: HierarchyRole,
  navigate: HierarchyTargetNavigator,
) => void;

export function useImplementationsOpener(projectId: ProjectId): OpenImplementations {
  return useCallback(
    (targets, symbolHint, role, navigate) => {
      useSymbolNavStore.getState().openImplementations({
        projectId,
        targets,
        symbolHint,
        role,
        navigate: (target) => navigate(target),
      });
    },
    [projectId],
  );
}
