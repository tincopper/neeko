import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';

import type { DebugPanelSlice, DebugSliceCreator } from './types';

/**
 * 面板页签 + 底部槽位动作。
 *
 * 可见性不在这里存：它是 `bottomPanelStore` 的项目级槽位（`'debug'`），Debug store 只做
 * 「把槽位交给我」的转发。这样 console / debug / problems 的互斥只有一处表示，
 * 也不存在「两个面板同时可见」的可表达状态。
 */
export const createPanelSlice: DebugSliceCreator<DebugPanelSlice> = (set) => ({
  panelTab: 'console',

  setPanelTab: (tab) => set({ panelTab: tab }),

  // 两个入口都转发到 `bottomPanelStore`，差别只在**语义**：`openPanel` 尊重否决位
  // （回放既有数据），`beginFlow` 解除否决位（用户刚发起的事必须看得见）。
  // 分类判据与完整调用点清单见 `.trellis/tasks/12-14-project-ui-scope/research/repro-symptom2.md`。
  openPanel: (projectId, tab) => {
    if (tab) set({ panelTab: tab });
    useBottomPanelStore.getState().openPanel(projectId, 'debug');
  },

  beginFlow: (projectId, tab) => {
    if (tab) set({ panelTab: tab });
    useBottomPanelStore.getState().beginFlow(projectId, 'debug');
  },

  closePanel: (projectId) => {
    useBottomPanelStore.getState().closePanel(projectId, 'debug');
  },

  togglePanel: (projectId) => {
    useBottomPanelStore.getState().togglePanel(projectId, 'debug');
  },
});
