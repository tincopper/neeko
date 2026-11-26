/**
 * Tasks 面板的**动作胶水**：把「用户意图」接到对应的 hook / store 上。
 *
 * # 为什么从 `TasksPanel` 抽出
 *
 * 这些回调没有自己的 UI —— 它们只做三件事：把 id 与选中项对上、调 store、把失败翻成 toast。
 * 留在组件里时，它们占掉了 `TasksPanel` 的一半篇幅（而那个文件已贴着 300 行红线），
 * 且与 JSX 交错，读的人必须来回跳。抽出的判据是「不渲染任何东西，只转发」。
 *
 * # `transition` 的失败必须在这里 catch
 *
 * store 对 `transition` 做乐观更新 + 失败回滚，但它**不写** `errors`（没有调用方可以替它提示），
 * 所以提示落在调用点。不 catch 就是「卡片悄悄弹回原列，一个字都不说」。
 *
 * # 选中项是**派生**的，不是同步出来的
 *
 * 被删的行从列表消失时 `selected` 自然变成 `null`，详情自动关掉 —— 不需要任何「同步
 * selectedId」的代码。反过来，`handleDelete` 会**显式**清槽位：删掉的那条从列表消失后
 * 槽位里还留着旧 id，撤销让它重新出现时详情会意外复活。
 */
import { useCallback, useMemo } from 'react';

import { invokeErrorMessage } from '@/shared/utils/invokeError';

import { useWorkItemsStore } from '../store/workItemsStore';
import type { TaskItem } from '../viewModel';

import type { ShowToast } from './useRunSingleWorkItem';
import { useWorkItemDelete } from './useWorkItemDelete';
import type { WorkItemsActions } from './useWorkItems';

export interface UseTaskPanelActionsParams {
  projectId: string | null;
  /** 已按 store 顺序合并好的条目（本地 + 外部 provider）。 */
  items: TaskItem[];
  actions: WorkItemsActions;
  showToast: ShowToast;
}

export interface TaskPanelActions {
  /** 当前打开详情的条目（由 `selectedId` 派生；被删掉时自然是 `null`）。 */
  selected: TaskItem | null;
  selectedId: string | null;
  open: (id: string) => void;
  closeDetail: () => void;
  /** 移动阶段（失败 toast）。 */
  move: (id: string, to: string) => void;
  /** 详情岛里的阶段轨移动（作用于当前选中项）。 */
  moveSelected: (stage: string) => void;
  /** 删除选中项 + 打开撤销窗口。 */
  removeSelected: () => void;
  /** 撤销窗口的三件套（原样转发，见 `useWorkItemDelete`）。 */
  pendingTitle: string | null;
  undoDelete: () => void;
  dismissUndo: () => void;
}

export function useTaskPanelActions(params: UseTaskPanelActionsParams): TaskPanelActions {
  const { projectId, items, actions, showToast } = params;

  // 选中项归 store（跨重挂存活），本 hook 只读当前项目的槽位。
  const selectedId = useWorkItemsStore((s) =>
    projectId === null ? null : (s.selectedIdByProject[projectId] ?? null),
  );
  const selectItem = useWorkItemsStore((s) => s.selectItem);

  const { pendingTitle, remove, undo, dismiss } = useWorkItemDelete(actions, showToast);

  const selected = useMemo(
    () => (selectedId === null ? null : (items.find((row) => row.id === selectedId) ?? null)),
    [items, selectedId],
  );

  const open = useCallback(
    (id: string) => {
      if (projectId !== null) selectItem(projectId, id);
    },
    [projectId, selectItem],
  );

  const closeDetail = useCallback(() => {
    if (projectId !== null) selectItem(projectId, null);
  }, [projectId, selectItem]);

  const move = useCallback(
    (id: string, to: string) => {
      // store 已做乐观更新与失败回滚，但它**不写** `errors`，所以提示落在这里：
      // 回滚发生了，用户必须知道卡片为什么又跳回原列。
      actions.transition(id, to).catch((err: unknown) => {
        showToast(`Transition failed: ${invokeErrorMessage(err, 'Unknown error')}`, 'error');
      });
    },
    [actions, showToast],
  );

  const moveSelected = useCallback(
    (stage: string) => {
      if (selected === null) return;
      move(selected.id, stage);
    },
    [move, selected],
  );

  const removeSelected = useCallback(() => {
    if (selected === null) return;
    // 先收起详情（写 store 的槽位）：删掉的那条从列表消失时 `selected` 也会派生成 null，
    // 但槽位留着旧 id 会让「撤销后重新出现」意外复活详情 —— 显式清掉更可预测。
    if (projectId !== null) selectItem(projectId, null);
    remove(selected.id, selected.title);
  }, [projectId, remove, selectItem, selected]);

  return useMemo(
    () => ({
      selected,
      selectedId,
      open,
      closeDetail,
      move,
      moveSelected,
      removeSelected,
      pendingTitle,
      undoDelete: undo,
      dismissUndo: dismiss,
    }),
    [
      selected,
      selectedId,
      open,
      closeDetail,
      move,
      moveSelected,
      removeSelected,
      pendingTitle,
      undo,
      dismiss,
    ],
  );
}
