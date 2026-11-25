import { create } from 'zustand';

import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 底部固定面板槽位：Console（task-console）/ Debug / Problems。
 *
 * 与 `app/panels/registry.ts` 的 `fixedPanelRegistry[].id` 同一值域 —— 注册表项 id 的类型
 * 就是这个联合，新增固定面板必须同时出现在两处（tsc 判）。
 */
export type BottomPanelId = 'task-console' | 'debug' | 'problems';

interface BottomPanelStoreState {
  /**
   * `projectId` → 当前占用底部槽的面板。**缺省 = 全部收起**（不写 `null` 条目）。
   *
   * 单值映射就是互斥的全部实现：「两个底部面板同时可见」在这个表示下不可表达，
   * 不需要「打开 A 时顺手关 B」的补偿调用。同理，键是项目身份 ⇒ 切项目只是换键读取，
   * 上一个项目的占用不会被继承。
   */
  ownerByProject: Record<string, BottomPanelId>;
  /**
   * 确保态：把该项目的槽位交给 `id`（幂等；其它面板自动让位）。
   *
   * 命令式流程（跑任务 / Debug 启动 / DAP 输出 / `View Problem`）一律用它 —— 重复触发是 no-op。
   */
  openPanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /**
   * 只在**当前占用者就是 `id`** 时清空；关别的面板是 no-op。
   *
   * `id` 守卫不可省：否则「先开 A 再关 B」会误清 A（补偿式互斥的经典翻车）。
   */
  closePanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /** 翻转态：仅绑定用户显式动作（状态栏 item / 面板关闭按钮）。 */
  togglePanel: (projectId: ProjectId, id: BottomPanelId) => void;
}

/**
 * 底部固定面板的**唯一**可见性表示（跨 task / runner / lsp / status-bar 四域）。
 *
 * 刻意不 import `projectStore`：它不知道「当前项目」，只接受 `projectId`。
 * 「当前项目」的解析留在消费侧（PanelHost / 状态栏 item 已订阅 `activeProjectId`），
 * 于是本 store 是纯 Map —— 单测无需 mock 项目层。
 */
export const useBottomPanelStore = create<BottomPanelStoreState>((set, get) => ({
  ownerByProject: {},

  openPanel: (projectId, id) =>
    set((state) =>
      state.ownerByProject[projectId] === id
        ? state
        : { ownerByProject: { ...state.ownerByProject, [projectId]: id } },
    ),

  closePanel: (projectId, id) =>
    set((state) => {
      if (state.ownerByProject[projectId] !== id) return state;
      const rest = { ...state.ownerByProject };
      delete rest[projectId];
      return { ownerByProject: rest };
    }),

  togglePanel: (projectId, id) => {
    if (get().ownerByProject[projectId] === id) get().closePanel(projectId, id);
    else get().openPanel(projectId, id);
  },
}));

/** 当前项目占用的底部面板（无项目 = `null`）。渲染闸门与状态栏高亮共用此读口。 */
export function selectBottomPanelOwner(
  state: Pick<BottomPanelStoreState, 'ownerByProject'>,
  projectId: ProjectId | null,
): BottomPanelId | null {
  return projectId ? (state.ownerByProject[projectId] ?? null) : null;
}
