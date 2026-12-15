/**
 * `shared/ui-scope` 的公开面：窗口视图状态的领域层。
 *
 * **依赖方向**：本目录是叶子 —— 不得 import `zustand` / `react` / `shared/store/*`，
 * 只能是 store 依赖它。消费侧（store / 组件 / 纯 reducer）统一从这里导入形状与投影函数。
 */
export { emptyContext } from './context';
export {
  selectBottomPanelLocked,
  selectBottomPanelOwner,
  selectContext,
  selectDockLayoutState,
  selectZoneRuntime,
} from './scope';
export type {
  BottomPanelId,
  LayoutPreferences,
  ProjectUiContext,
  ProjectUiScope,
  UiContextSource,
  UiSnapshot,
  UiViewState,
} from './types';
