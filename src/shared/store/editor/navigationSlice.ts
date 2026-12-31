import { nextNavigateGoalSeq } from './navigation';
import type { EditorSliceCreator, EditorStoreState } from './types';

export const createNavigationSlice: EditorSliceCreator<
  Pick<EditorStoreState, 'setCursorPosition' | 'setNavigateGoal' | 'clearNavigateGoal'>
> = (set) => ({
  setCursorPosition: (pos) =>
    set((state) => {
      const prev = state.cursorPosition;
      // 位置未变（滚动 / 同一位置的多余事务）⇒ 不产生新快照、不通知订阅者。
      if (prev === pos) return state;
      if (prev && pos && prev.line === pos.line && prev.col === pos.col) return state;
      return { cursorPosition: pos };
    }),

  setNavigateGoal: (target) => {
    const seq = nextNavigateGoalSeq();
    set(() => ({ navigateGoal: { seq, ...target } }));
    return seq;
  },

  clearNavigateGoal: (seq) =>
    set((state) => {
      const goal = state.navigateGoal;
      if (!goal || goal.seq !== seq) return state;
      return { navigateGoal: null };
    }),
});
