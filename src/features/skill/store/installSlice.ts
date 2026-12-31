import { open } from '@tauri-apps/plugin-dialog';

import type { DiscoveredSkillDto, ManagedSkillDto } from '@/shared/types';

import {
  checkSkillUpdate as checkSkillUpdateApi,
  createSkill as createSkillApi,
  getSkillsForTagGroup as getSkillsForTagGroupApi,
  importDiscoveredSkill as importDiscoveredSkillApi,
  installLocalSkill as installLocalSkillApi,
  saveSkillDocument as saveSkillDocumentApi,
  scanLocalSkills as scanLocalSkillsApi,
  setManagedSkillEnabled as setManagedSkillEnabledApi,
  updateSkill as updateSkillApi,
} from '../api/skillApi';

import { catchAndLog, runBackground } from './helpers';
import type { SkillSliceCreator, SkillStore } from './types';

export const createInstallSlice: SkillSliceCreator<
  Pick<
    SkillStore,
    | 'installLocal'
    | 'scanSkills'
    | 'createSkill'
    | 'importDiscoveredSkill'
    | 'checkSkillUpdate'
    | 'updateSkillFromSource'
    | 'setSkillEnabled'
    | 'updateSkillDocument'
    | 'fetchSkillsForTagGroup'
  >
> = (set, get) => ({
  installLocal: async () => {
    // Skill packages are directories (SKILL.md + assets). Backend also accepts .md / zip.
    const selected = await open({
      directory: true,
      multiple: false,
      title: 'Select skill directory',
    });
    if (!selected) return;
    await installLocalSkillApi(selected as string);
    await get().refreshSkills();
    // Library badge uses skills.length; tags/agents unchanged but keep rail consistent.
    runBackground(get().refreshRailCounts(), 'refreshRailCounts after installLocal');
  },

  scanSkills: async (): Promise<DiscoveredSkillDto[]> => {
    return await scanLocalSkillsApi();
  },

  createSkill: async (name: string, content: string) => {
    await createSkillApi(name, content);
    await get().refreshSkills();
  },

  importDiscoveredSkill: async (discoveredPath: string, name?: string) => {
    await importDiscoveredSkillApi(discoveredPath, name);
    await get().refreshSkills();
    runBackground(get().refreshRailCounts(), 'refreshRailCounts after importDiscoveredSkill');
  },

  checkSkillUpdate: async (skillId: string) => {
    const result = await checkSkillUpdateApi(skillId);
    set((state) => ({
      skills: state.skills.map((s) =>
        s.id === skillId ? { ...s, update_status: result.status } : s,
      ),
    }));
    return result;
  },

  updateSkillFromSource: async (skillId: string) => {
    const updated = await updateSkillApi(skillId);
    set((state) => ({
      skills: state.skills.map((s) => (s.id === skillId ? { ...s, ...updated } : s)),
    }));
  },

  setSkillEnabled: async (skillId: string, enabled: boolean) => {
    const updated = await setManagedSkillEnabledApi(skillId, enabled);
    set((state) => ({
      skills: state.skills.map((s) => (s.id === skillId ? { ...s, ...updated } : s)),
    }));
    // Tag-group skill_count only includes enabled skills — refresh badges.
    await catchAndLog(get().refreshTagGroups(), 'refreshTagGroups after setSkillEnabled');
  },

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  updateSkillDocument: async (skillId: string, _name: string, content: string) => {
    const skill = get().skills.find((s) => s.id === skillId);
    if (!skill) {
      throw new Error(`Skill not found: ${skillId}`);
    }
    await saveSkillDocumentApi(skillId, content);
    await get().refreshSkills();
  },

  fetchSkillsForTagGroup: async (tagGroupId: string): Promise<ManagedSkillDto[]> => {
    return await getSkillsForTagGroupApi(tagGroupId);
  },
});
