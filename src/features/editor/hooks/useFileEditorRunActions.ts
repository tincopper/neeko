import { useRunActions } from '@/features/runner';
import { useRunPreflight } from '@/shared/contexts';
import type { FileTab } from '@/shared/types';

interface Params {
  tab: FileTab;
  projectPath: string | null;
}

/**
 * 文件编辑器的可运行动作（C3 抽取，仅为满足组件体积护栏）：
 * TS 点击直跑 → Task Console；Rust/Go/Java 测试用例与 main 入口 → Run/Debug 下拉菜单。
 * 运行前置保存（`useRunPreflight`）与动作本体一起装配，调用方只消费结果。
 */
export function useFileEditorRunActions({ tab, projectPath }: Params) {
  const saveDirtyFiles = useRunPreflight();
  const actions = useRunActions({
    projectId: tab.workspace.projectId,
    filePath: tab.filePath,
    projectPath,
    workspace: tab.workspace,
    saveDirtyFiles,
  });
  return actions;
}
