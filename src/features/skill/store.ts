import { create } from 'zustand';

import { initialSkillState } from './store/initialState';
import { createInstallSlice } from './store/installSlice';
import { createProjectSlice } from './store/projectSlice';
import { createSkillSlice } from './store/skillSlice';
import { createTagGroupSlice } from './store/tagGroupSlice';
import type { SkillStore } from './store/types';
import { createUiSlice } from './store/uiSlice';

export { initialSkillState };

export const useSkillStore = create<SkillStore>()((...a) => ({
  ...initialSkillState,
  ...createSkillSlice(...a),
  ...createTagGroupSlice(...a),
  ...createProjectSlice(...a),
  ...createInstallSlice(...a),
  ...createUiSlice(...a),
}));
