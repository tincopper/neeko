import { useCallback, useEffect, useRef, useState } from 'react';

import {
  isExternalLocateTarget,
  type ExternalLocateTarget,
  type FileTreeLocateTarget,
} from '../types';

export interface UseFilesPanelLocateParams {
  /** 当前定位目标（null = 无 file tab）。 */
  target: FileTreeLocateTarget;
  /** 工作区目标：复用面板既有 locateFile（选中 + 展开祖先 + 滚动信号）。 */
  locateWorkspace: (path: string) => void | Promise<unknown>;
  /** 外部目标：外部树 locate（逐级展开 + 选中 + 滚动）。 */
  locateExternal: (target: ExternalLocateTarget) => void | Promise<unknown>;
  /** 切换 file tab 时是否自动定位（关闭后仅按钮可手动定位）。 */
  autoLocate: boolean;
  /** 工作区当前选中路径（`state.selectedNode?.path`）。 */
  workspaceSelectedPath: string | null;
  /** 外部树当前选中路径。 */
  externalSelectedPath: string | null;
}

/** 目标值签名：用于自动定位去重（对象身份变化但语义不变时不得重复定位）。 */
function locateTargetKey(target: FileTreeLocateTarget): string | null {
  if (!target) return null;
  switch (target.kind) {
    case 'workspace':
      return `workspace\u0000${target.path}`;
    case 'external-fs':
      return `external-fs\u0000${target.path}`;
    case 'external-archive':
      return `external-archive\u0000${target.archivePath}\u0000${target.entryPath}`;
  }
}

/**
 * FilesPanel 的定位分派：工作区 / 外部树两个寻址域共用同一个按钮与自动定位入口。
 * 选中路径按目标域取，避免两棵树的选中态互相覆盖。
 */
export function useFilesPanelLocate({
  target,
  locateWorkspace,
  locateExternal,
  autoLocate,
  workspaceSelectedPath,
  externalSelectedPath,
}: UseFilesPanelLocateParams): {
  handleLocate: () => void;
  selectedPath: string | null;
  /** 显式定位信号：每次 handleLocate（手动/自动）自增，驱动已选中目标的重复滚动。 */
  locateSignal: number;
} {
  const [locateSignal, setLocateSignal] = useState(0);
  const handleLocate = useCallback(() => {
    if (!target) return;
    setLocateSignal((s) => s + 1);
    if (target.kind === 'workspace') {
      void locateWorkspace(target.path);
      return;
    }
    void locateExternal(target);
  }, [target, locateWorkspace, locateExternal]);

  const targetKey = locateTargetKey(target);
  const prevTargetKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (autoLocate && targetKey !== null && targetKey !== prevTargetKeyRef.current) {
      handleLocate();
    }
    prevTargetKeyRef.current = targetKey;
  }, [autoLocate, targetKey, handleLocate]);

  const selectedPath = isExternalLocateTarget(target)
    ? externalSelectedPath
    : workspaceSelectedPath;

  return { handleLocate, selectedPath, locateSignal };
}
