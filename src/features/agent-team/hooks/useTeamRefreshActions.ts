import { useRefreshAction } from '@/shared/hooks/useRefreshAction';

interface UseTeamRefreshActionsOptions {
  /** 清单 owner 的可等待刷新动作。 */
  reloadList: () => Promise<void>;
  /** 快照 owner 的可等待刷新动作。 */
  refreshSnapshot: () => Promise<void>;
}

interface TeamRefreshActions {
  refreshList: () => void;
  refreshSnapshot: () => void;
  manualListRefreshBusy: boolean;
  manualSnapshotRefreshBusy: boolean;
}

/**
 * 团队面板两条读路径的手动反馈组合点。
 *
 * loading 仍由各自的 store owner 提供；这里仅负责手动点击产生的最小可见反馈租约，
 * 避免 TeamPanel 同时持有两份相同的并发闸门与计时逻辑。
 */
export function useTeamRefreshActions({
  reloadList,
  refreshSnapshot,
}: UseTeamRefreshActionsOptions): TeamRefreshActions {
  const listAction = useRefreshAction(reloadList);
  const snapshotAction = useRefreshAction(refreshSnapshot);

  return {
    refreshList: listAction.onRefresh,
    refreshSnapshot: snapshotAction.onRefresh,
    manualListRefreshBusy: listAction.busy,
    manualSnapshotRefreshBusy: snapshotAction.busy,
  };
}
