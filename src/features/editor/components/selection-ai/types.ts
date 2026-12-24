/**
 * 选区 AI 浮层的类型契约（UI 层单一出口）。
 *
 * 类型实体定义在 `../../selection-ai/dispatchSelectionAi`（与派发实现同处，避免同形接口漂移）；
 * 本模块只做再导出，让浮层三件套（胶囊 / 面板 / 容器）统一从这里取类型 —— 此前
 * `SelectionAiTrigger` 要从 `SelectionAiPanel` 导入类型，改一处类型会牵连无关组件。
 */
export type {
  DispatchSelectionAiResult as SelectionAiResult,
  SelectionAiQuickAction,
} from '../../selection-ai/dispatchSelectionAi';
