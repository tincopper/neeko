import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  applyProjectSkills as applyProjectSkillsApi,
  getAllProjectSkillCounts as getAllProjectSkillCountsApi,
  getAllProjectTagGroupCounts as getAllProjectTagGroupCountsApi,
  getProjectTagGroups as getProjectTagGroupsApi,
  setProjectTagGroups as setProjectTagGroupsApi,
} from '../api/skillApi';

import { runBackground } from './helpers';
import type { SkillSliceCreator, SkillStore } from './types';

export const createProjectSlice: SkillSliceCreator<
  Pick<
    SkillStore,
    | 'loadProjectTagGroups'
    | 'setProjectTagGroups'
    | 'applyProjectSkills'
    | 'applyProjectSkillsOnSelect'
    | 'refreshProjectSkillCounts'
    | 'refreshProjectTagGroupCounts'
  >
> = (set, get) => ({
  loadProjectTagGroups: async (projectId: ProjectId) => {
    set({ projectBindingsLoading: true });
    try {
      const projectTagGroups = await getProjectTagGroupsApi(projectId);
      set({ projectTagGroups, projectBindingsLoading: false });
    } catch (e) {
      console.error('[skillStore] loadProjectTagGroups failed:', e);
      set({ projectTagGroups: [], projectBindingsLoading: false });
      throw e;
    }
  },

  setProjectTagGroups: async (
    projectId: ProjectId,
    tagGroupIds: string[],
    projectPath?: string,
  ) => {
    await setProjectTagGroupsApi(projectId, tagGroupIds, projectPath);
    await get().loadProjectTagGroups(projectId);
    set((state) => {
      const next = new Map(state.projectTagGroupCounts);
      next.set(projectId, tagGroupIds.length);
      return { projectTagGroupCounts: next };
    });
    runBackground(
      get().refreshProjectSkillCounts(),
      'refreshProjectSkillCounts after setProjectTagGroups',
    );
  },

  applyProjectSkills: async (projectId: ProjectId) => {
    set({ applyingProjectId: projectId });
    try {
      await applyProjectSkillsApi(projectId);
      set({ lastAppliedProjectId: projectId, applyingProjectId: null });
    } catch (e) {
      set({ applyingProjectId: null });
      throw e;
    }
  },

  applyProjectSkillsOnSelect: async (projectId: ProjectId | null) => {
    if (!projectId) return;
    const { lastAppliedProjectId, applyingProjectId } = get();
    if (applyingProjectId === projectId || lastAppliedProjectId === projectId) {
      return;
    }
    try {
      await get().applyProjectSkills(projectId);
    } catch (e) {
      // Non-blocking for project switch — log only; UI can toast if needed
      console.error('[skillStore] applyProjectSkillsOnSelect failed:', e);
    }
  },

  refreshProjectSkillCounts: async () => {
    set({ projectSkillCountsLoading: true, projectSkillCountsError: null });
    try {
      const counts = await getAllProjectSkillCountsApi();
      const map = new Map<string, number>();
      for (const c of counts) {
        map.set(c.project_id, c.total_count);
      }
      set({
        projectSkillCounts: map,
        projectSkillCountsLoading: false,
        projectSkillCountsError: null,
      });
    } catch (e) {
      const message = String(e);
      console.error('[skillStore] refreshProjectSkillCounts failed:', e);
      set({ projectSkillCountsLoading: false, projectSkillCountsError: message });
      throw e;
    }
  },

  refreshProjectTagGroupCounts: async () => {
    set({ projectTagGroupCountsLoading: true, projectTagGroupCountsError: null });
    try {
      const counts = await getAllProjectTagGroupCountsApi();
      const map = new Map<string, number>();
      for (const c of counts) {
        map.set(c.project_id, c.group_count);
      }
      set({
        projectTagGroupCounts: map,
        projectTagGroupCountsLoading: false,
        projectTagGroupCountsError: null,
      });
    } catch (e) {
      const message = String(e);
      console.error('[skillStore] refreshProjectTagGroupCounts failed:', e);
      set({
        projectTagGroupCountsLoading: false,
        projectTagGroupCountsError: message,
      });
      throw e;
    }
  },
});
