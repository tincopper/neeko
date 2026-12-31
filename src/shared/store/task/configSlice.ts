/* eslint-disable import/no-restricted-paths -- taskStore depends on task/lsp feature APIs (inherent dependency) */
import {
  getTaskConfigs,
  saveTaskConfig as saveTaskConfigApi,
  deleteTaskConfig as deleteTaskConfigApi,
  discoverTaskConfigs,
  importDiscoveredTask as importDiscoveredTaskApi,
} from '@/features/task/api/taskApi';
/* eslint-enable import/no-restricted-paths */
import type { DiscoveredTask, TaskConfig } from '@/shared/types/task';

import type { TaskSliceCreator, TaskStoreSet, TaskStoreState } from './types';

function filterDiscovered(discovered: DiscoveredTask[], configs: TaskConfig[]): DiscoveredTask[] {
  const saved = new Set(configs.map((c) => c.id));
  return discovered.filter((d) => !saved.has(d.id));
}

function firstAvailableConfigId(state: TaskStoreState): string | null {
  return state.configs[0]?.id ?? state.discovered[0]?.id ?? null;
}

function selectConfigIfNone(set: TaskStoreSet, get: () => TaskStoreState): void {
  const state = get();
  if (state.selectedConfigId) return;
  const id = firstAvailableConfigId(state);
  if (id) set({ selectedConfigId: id });
}

export const createConfigSlice: TaskSliceCreator<
  Pick<
    TaskStoreState,
    | 'loadConfigs'
    | 'loadDiscovered'
    | 'importDiscovered'
    | 'importAllDiscovered'
    | 'addConfig'
    | 'updateConfig'
    | 'deleteConfig'
  >
> = (set, get) => ({
  loadConfigs: async (projectPath?: string) => {
    try {
      const configs = await getTaskConfigs(projectPath);
      set((state) => ({
        configs,
        discovered: filterDiscovered(state.discovered, configs),
      }));
      selectConfigIfNone(set, get);
    } catch (e) {
      console.error('Failed to load task configs:', e);
    }
  },

  loadDiscovered: async (projectPath?: string | null) => {
    if (!projectPath) {
      set({ discovered: [], discovering: false });
      return;
    }
    set({ discovering: true });
    try {
      const raw = await discoverTaskConfigs(projectPath);
      set({
        discovered: filterDiscovered(raw, get().configs),
        discovering: false,
      });
      selectConfigIfNone(set, get);
    } catch (e) {
      console.error('Failed to discover tasks:', e);
      set({ discovered: [], discovering: false });
    }
  },

  importDiscovered: async (task, projectPath, projectId, discoveryRoot) => {
    try {
      await importDiscoveredTaskApi(task, projectPath, projectId);
      await get().loadConfigs(projectPath);
      await get().loadDiscovered(discoveryRoot ?? projectPath);
      set({ selectedConfigId: task.id });
    } catch (e) {
      console.error('Failed to import discovered task:', e);
    }
  },

  importAllDiscovered: async (projectPath, projectId, discoveryRoot) => {
    const list = [...get().discovered];
    for (const task of list) {
      try {
        await importDiscoveredTaskApi(task, projectPath, projectId);
      } catch (e) {
        console.error('Failed to import', task.id, e);
      }
    }
    await get().loadConfigs(projectPath);
    await get().loadDiscovered(discoveryRoot ?? projectPath);
    if (list[0]) set({ selectedConfigId: list[0].id });
  },

  addConfig: async (config: TaskConfig, projectPath?: string) => {
    try {
      await saveTaskConfigApi(config, projectPath ?? null);
      await get().loadConfigs(projectPath);
      set({ selectedConfigId: config.id });
    } catch (e) {
      console.error('Failed to save task config:', e);
    }
  },

  updateConfig: async (config: TaskConfig, projectPath?: string) => {
    try {
      await saveTaskConfigApi(config, projectPath ?? null);
      await get().loadConfigs(projectPath);
    } catch (e) {
      console.error('Failed to update task config:', e);
    }
  },

  deleteConfig: async (
    id: string,
    scope: string,
    projectPath?: string,
    discoveryRoot?: string | null,
  ) => {
    try {
      await deleteTaskConfigApi(id, scope, projectPath ?? null);
      await get().loadConfigs(projectPath);
      await get().loadDiscovered((discoveryRoot ?? projectPath) || null);
      const state = get();
      if (state.selectedConfigId === id) {
        set({ selectedConfigId: firstAvailableConfigId(state) });
      }
    } catch (e) {
      console.error('Failed to delete task config:', e);
    }
  },
});
