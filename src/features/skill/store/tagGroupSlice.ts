import {
  addSkillToTagGroup as addSkillToTagGroupApi,
  createTagGroup as createTagGroupApi,
  deleteTagGroup as deleteTagGroupApi,
  getTagGroups as getTagGroupsApi,
  removeSkillFromTagGroup as removeSkillFromTagGroupApi,
  syncTagGroup as syncTagGroupApi,
  updateTagGroup as updateTagGroupApi,
} from '../api/skillApi';

import { runBackground } from './helpers';
import type { SkillSliceCreator, SkillStore } from './types';

export const createTagGroupSlice: SkillSliceCreator<
  Pick<
    SkillStore,
    | 'refreshTagGroups'
    | 'createTagGroup'
    | 'deleteTagGroup'
    | 'updateTagGroup'
    | 'addSkillToTagGroup'
    | 'removeSkillFromTagGroup'
    | 'syncTagGroup'
  >
> = (set, get) => ({
  refreshTagGroups: async () => {
    try {
      const tagGroups = await getTagGroupsApi();
      set({ tagGroups });
    } catch (e) {
      console.error('[skillStore] refreshTagGroups failed:', e);
      throw e;
    }
  },

  createTagGroup: async (name: string, description?: string, icon?: string) => {
    const group = await createTagGroupApi(name, description, icon);
    set((state) => ({ tagGroups: [...state.tagGroups, group] }));
  },

  deleteTagGroup: async (id: string) => {
    await deleteTagGroupApi(id);
    // Cascade delete on DB also drops project_tag_groups rows.
    set((state) => ({
      tagGroups: state.tagGroups.filter((g) => g.id !== id),
      activeTagGroupIds: state.activeTagGroupIds.filter((g) => g !== id),
      projectTagGroups: state.projectTagGroups.filter((g) => g.id !== id),
    }));
    runBackground(get().refreshProjectTagGroupCounts(), 'refresh counts after deleteTagGroup');
  },

  updateTagGroup: async (id: string, name: string) => {
    await updateTagGroupApi(id, name);
    set((state) => ({
      tagGroups: state.tagGroups.map((g) => (g.id === id ? { ...g, name } : g)),
      projectTagGroups: state.projectTagGroups.map((g) => (g.id === id ? { ...g, name } : g)),
    }));
  },

  addSkillToTagGroup: async (tagGroupIds: string | string[], skillId: string) => {
    const ids = Array.isArray(tagGroupIds) ? tagGroupIds : [tagGroupIds];
    for (const id of ids) {
      await addSkillToTagGroupApi(id, skillId);
    }
    await get().refreshTagGroups();
    set((state) => ({ tagGroupSkillsVersion: state.tagGroupSkillsVersion + 1 }));
  },

  removeSkillFromTagGroup: async (tagGroupId: string, skillId: string) => {
    await removeSkillFromTagGroupApi(tagGroupId, skillId);
    await get().refreshTagGroups();
    set((state) => ({ tagGroupSkillsVersion: state.tagGroupSkillsVersion + 1 }));
  },

  syncTagGroup: async (tagGroupId: string) => {
    await syncTagGroupApi(tagGroupId);
    // Global agent dirs may change — refresh left-rail agent counts.
    runBackground(get().refreshAgentSkills(), 'refreshAgentSkills after syncTagGroup');
  },
});
