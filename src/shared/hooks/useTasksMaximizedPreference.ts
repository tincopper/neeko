import { createBooleanPreferenceHook } from '@/shared/hooks/useBooleanPreference';
import { createBooleanPreference } from '@/shared/utils/booleanPreference';

/**
 * 「Tasks 铺满中心区」偏好的共享订阅。
 *
 * 铺满状态同时被 `AppCenter`（几何）与 `TasksPanelHeader`（交互入口）消费，是这台机器的
 * **UI 偏好**，不是域数据：不进 SQLite、不过 IPC、不同步给别的窗口。
 *
 * # 为什么 key 住在这里而不是单独的 util 文件
 *
 * 本偏好只有 `AppCenter` 一个消费者。为一行常量拆一个文件是纯粹的间接层 ——
 * 对比 `workItemsProviderPreference`：那个必须独立，因为 Settings 与 Tasks 两个域共用。
 */
const TASKS_MAXIMIZED_STORAGE_KEY = 'neeko.work-items.maximized';

const useTasksMaximized = createBooleanPreferenceHook(
  createBooleanPreference(TASKS_MAXIMIZED_STORAGE_KEY),
);

/** `maximized` 快照 + 稳定的 `setMaximized`。 */
export function useTasksMaximizedPreference(): {
  maximized: boolean;
  setMaximized: (maximized: boolean) => void;
} {
  const { value, setValue } = useTasksMaximized();
  return { maximized: value, setMaximized: setValue };
}
