import type { SkillView } from '@/shared/types';

import type { SkillSliceCreator, SkillStore, SkillSourceFilter } from './types';

export const createUiSlice: SkillSliceCreator<
  Pick<
    SkillStore,
    | 'setActiveSkillView'
    | 'setSearchQuery'
    | 'setSelectedSkillId'
    | 'setActiveTagGroupIds'
    | 'setActiveAgentId'
    | 'setSourceFilter'
    | 'setTagFilter'
    | 'toggleTagFilter'
    | 'setMarketplaceTotalItems'
    | 'patchSkillDescription'
  >
> = (set) => ({
  setActiveSkillView: (view: SkillView) => set({ activeSkillView: view }),
  setSearchQuery: (q: string) => set({ searchQuery: q }),
  setSelectedSkillId: (id: string | null) => set({ selectedSkillId: id }),
  setActiveTagGroupIds: (ids: string[]) => set({ activeTagGroupIds: ids }),
  setActiveAgentId: (id: string | null) => set({ activeAgentId: id }),
  setSourceFilter: (source: SkillSourceFilter) => set({ sourceFilter: source }),
  setTagFilter: (tags: string[]) => set({ tagFilter: tags }),
  setMarketplaceTotalItems: (count) => set({ marketplaceTotalItems: count }),
  toggleTagFilter: (tag: string) => {
    set((state) => {
      const active = state.tagFilter.includes(tag);
      return {
        tagFilter: active ? state.tagFilter.filter((t) => t !== tag) : [...state.tagFilter, tag],
      };
    });
  },

  patchSkillDescription: (skillId, description) => {
    const desc = description.trim();
    if (!desc) return;
    set((state) => ({
      skills: state.skills.map((s) =>
        s.id === skillId && !s.description?.trim() ? { ...s, description: desc } : s,
      ),
    }));
  },
});
