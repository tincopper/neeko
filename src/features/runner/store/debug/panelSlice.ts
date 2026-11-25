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

  openPanel: (projectId, tab) => {
    if (tab) set({ panelTab: tab });
    useBottomPanelStore.getState().openPanel(projectId, 'debug');
  },

  closePanel: (projectId) => {
    useBottomPanelStore.getState().closePanel(projectId, 'debug');
  },

  togglePanel: (projectId) => {
    useBottomPanelStore.getState().togglePanel(projectId, 'debug');
  },
});
