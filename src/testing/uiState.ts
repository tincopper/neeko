import type { DockLayoutState } from '@/shared/dock';
import { useProjectStore } from '@/shared/store/projectStore';
import { createDefaultUiSnapshot, useUiStateStore } from '@/shared/store/uiStateStore';
import type { BottomPanelId } from '@/shared/ui-scope';
import { selectBottomPanelOwner, selectContext, selectDockLayoutState } from '@/shared/ui-scope';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 窗口视图状态容器的测试基线。
 *
 * 容器把「布局偏好」与「按项目的视图现场」收在同一份快照里，于是用例的重置有**两件事**
 * 必须一起做，缺一件就会得到看起来随机的结果：
 *
 * 1. 立一个当前项目 —— zone 类 action 的项目身份在 store 内部解析 `activeProjectId`
 *    （design §5）；没有当前项目时写 zone 是 no-op，断言就成了「什么都没发生」。
 * 2. 把快照重置成「声明表 → 默认布局」（`createDefaultUiSnapshot` 是默认值的唯一来源）。
 *    只重置其中一半会留下上一个用例的项目现场，症状是「单跑绿、整轮红」。
 */

/** 用例里的默认当前项目（需要别的 id 时显式传参）。 */
export const TEST_PROJECT_ID = 'test-project' as ProjectId;

export function resetUiState(projectId: ProjectId | null = TEST_PROJECT_ID): void {
  useProjectStore.setState({ activeProjectId: projectId });
  useUiStateStore.setState({
    ...createDefaultUiSnapshot(),
    leftZoneExpandedBeforeLibrary: null,
  });
}

/**
 * 断言用的**单项目**布局投影（生产读口同一实现，测试不另写判据）。
 *
 * 缺省项目 = 当前 `activeProjectId`（与真实消费侧一致）；需要看别的项目时显式传。
 */
export function uiLayout(
  projectId: ProjectId | null = useProjectStore.getState().activeProjectId,
): DockLayoutState {
  return selectDockLayoutState(useUiStateStore.getState(), projectId);
}

/** 当前项目的各槽运行态（旧 `useDockStore.getState().zones` 的对应读者）。 */
export function uiZones(projectId: ProjectId | null = useProjectStore.getState().activeProjectId) {
  return uiLayout(projectId).zones;
}

/** 该项目当前占用的底部面板（旧 `ownerByProject[id]` 的对应读者）。 */
export function uiBottomPanelOwner(projectId: ProjectId | null): BottomPanelId | null {
  return selectBottomPanelOwner(useUiStateStore.getState(), projectId);
}

/** 清空所有项目的底部槽占用（= 旧 `ownerByProject = {}`），不动布局偏好。 */
export function resetBottomPanels(): void {
  useUiStateStore.setState((state) => ({
    byProject: Object.fromEntries(
      Object.entries(state.byProject).map(([id, context]) => [
        id,
        { ...context, bottomPanel: null, bottomPanelLocked: false },
      ]),
    ),
  }));
}

/**
 * 直接把某项目的底部槽种成给定状态（测试用）。
 *
 * 生产只能经 `openPanel` / `beginFlow` / `togglePanel` 写 —— 需要「打开的面板 + 用户否决位」
 * 这类组合态时用本函数，避免在用例里手抄 `ProjectUiContext` 的形状。
 */
export function seedBottomPanel(
  projectId: ProjectId,
  bottomPanel: BottomPanelId | null,
  locked = false,
): void {
  useUiStateStore.setState((state) => ({
    byProject: {
      ...state.byProject,
      [projectId]: { ...selectContext(state, projectId), bottomPanel, bottomPanelLocked: locked },
    },
  }));
}
