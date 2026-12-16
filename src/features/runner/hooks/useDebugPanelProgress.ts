import { useMemo } from 'react';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useDebugStore } from '../store/debugStore';

export interface DebugPanelProgress {
  label: string;
  startedAt?: number;
}

/**
 * 项目级启动进度投影：无头构建优先（带 startedAt），否则 DAP 启动中占位。
 *
 * 由面板与工具栏共用的「是否在启动链中」判定；与 `isProjectLaunchBusy` 同源语义
 * （前者用于渲染，后者用于 store 动作门控），避免两处各判一套。
 */
export function useDebugPanelProgress(projectId: ProjectId | null) {
  const isLaunching = useDebugStore((s) => (projectId ? !!s.launchingProjects[projectId] : false));
  const buildProgress = useDebugStore((s) =>
    projectId ? (s.buildProgressByProject[projectId] ?? null) : null,
  );
  const progress = useMemo<DebugPanelProgress | null>(
    () =>
      buildProgress ??
      (isLaunching ? { label: 'Starting debug session…', startedAt: undefined } : null),
    [buildProgress, isLaunching],
  );
  return { isLaunching: isLaunching || !!buildProgress, progress };
}
