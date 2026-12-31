import {
  clearAllManagedSkills as clearAllManagedSkillsApi,
  deleteManagedSkill,
  getAgentSkills as getAgentSkillsApi,
  getManagedSkills,
  getSkillDocument as getSkillDocumentApi,
  refreshSkillMetadata as refreshSkillMetadataApi,
} from '../api/skillApi';

import { catchAndLog, runBackground } from './helpers';
import type { SkillSliceCreator, SkillStore } from './types';

export const createSkillSlice: SkillSliceCreator<
  Pick<
    SkillStore,
    | 'refreshSkills'
    | 'refreshMetadata'
    | 'clearAllSkills'
    | 'deleteSkill'
    | 'getSkillDocument'
    | 'refreshAgentSkills'
    | 'refreshRailCounts'
  >
> = (set, get) => ({
  refreshSkills: async () => {
    try {
      const skills = await getManagedSkills();
      set({ skills, loading: false });
    } catch (e) {
      console.error('[skillStore] refreshSkills failed:', e);
      set({ loading: false });
      throw e;
    }
  },

  refreshMetadata: async () => {
    const n = await refreshSkillMetadataApi();
    await get().refreshSkills();
    return n;
  },

  clearAllSkills: async () => {
    const n = await clearAllManagedSkillsApi();
    set({ skills: [], loading: false });
    return n;
  },

  deleteSkill: async (id: string) => {
    await deleteManagedSkill(id);
    set((state) => ({ skills: state.skills.filter((s) => s.id !== id) }));
    // Tag membership + agent/project disk counts may change when a library skill is removed.
    runBackground(get().refreshRailCounts(), 'refreshRailCounts after deleteSkill');
  },

  getSkillDocument: async (skillId: string): Promise<string> => {
    const result = await getSkillDocumentApi(skillId);
    return result.content;
  },

  refreshAgentSkills: async () => {
    set({ agentSkillGroupsLoading: true });
    try {
      const agentSkillGroups = await getAgentSkillsApi();
      set({ agentSkillGroups, agentSkillGroupsLoading: false });
    } catch (e) {
      console.error('[skillStore] refreshAgentSkills failed:', e);
      set({ agentSkillGroupsLoading: false });
      throw e;
    }
  },

  refreshRailCounts: async () => {
    const state = get();
    await Promise.all([
      catchAndLog(state.refreshTagGroups(), 'refreshTagGroups in refreshRailCounts'),
      catchAndLog(state.refreshAgentSkills(), 'refreshAgentSkills in refreshRailCounts'),
      catchAndLog(
        state.refreshProjectSkillCounts(),
        'refreshProjectSkillCounts in refreshRailCounts',
      ),
      catchAndLog(
        state.refreshProjectTagGroupCounts(),
        'refreshProjectTagGroupCounts in refreshRailCounts',
      ),
    ]);
  },
});
