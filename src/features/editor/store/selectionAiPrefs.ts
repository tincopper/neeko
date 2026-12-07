import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { SelectionAiPref } from '../selection-ai/dispatchTarget';

/**
 * 编辑器选中 AI 的**按项目偏好**（PRD R8）。
 *
 * - `byProject: Record<projectId, SelectionAiPref>` 是唯一持久化字段；
 * - 只用 `partialize` 存它 —— action 与 transient 字段既不进 localStorage，也没有消费者；
 * - 不存候选列表（候选每次从 editor store 读，避免红线 17 影子副本）；失效的 `tabId`
 *   由 `resolveDefaultTarget` 在读取时回落。
 *
 * 写入入口只有一个 `setPref`；读取走 `getPref`（缺省返回一份全新的默认值，
 * 避免调用方共享/改写同一个默认对象）。
 */
export const SELECTION_AI_PREFS_STORAGE_KEY = 'neeko-selection-ai-prefs';

/** 默认偏好：新建 Chat、自动发送开；Agent/模型留空（由 tab 自身落位默认 agent）。 */
export function createDefaultSelectionAiPref(): SelectionAiPref {
  return {
    target: { kind: 'new-chat', agentId: '', modelId: null },
    newChat: { agentId: '', modelId: null },
    autoSend: true,
  };
}

interface SelectionAiPrefsState {
  byProject: Record<string, SelectionAiPref>;
}

interface SelectionAiPrefsActions {
  setPref: (projectId: string, pref: SelectionAiPref) => void;
  /** 读某项目的偏好；未写入过 → 默认值（每次返回新对象）。 */
  getPref: (projectId: string) => SelectionAiPref;
}

export type SelectionAiPrefsStore = SelectionAiPrefsState & SelectionAiPrefsActions;

export const useSelectionAiPrefsStore = create<SelectionAiPrefsStore>()(
  persist(
    (set, get) => ({
      byProject: {},

      setPref: (projectId, pref) =>
        set((state) => ({ byProject: { ...state.byProject, [projectId]: pref } })),

      getPref: (projectId) => get().byProject[projectId] ?? createDefaultSelectionAiPref(),
    }),
    {
      name: SELECTION_AI_PREFS_STORAGE_KEY,
      partialize: (state) => ({ byProject: state.byProject }),
    },
  ),
);

/** 命令式读取（事件处理器 / 命令式分支）：store 快照模式，不订阅整张表。 */
export function selectionAiPrefOf(projectId: string): SelectionAiPref {
  return useSelectionAiPrefsStore.getState().getPref(projectId);
}
