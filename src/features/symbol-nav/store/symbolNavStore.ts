/**
 * Symbol palette store：File Structure / Find Usages / Implementations / Go to Symbol。
 */
import { create } from 'zustand';

import { createNavigationSlice } from './symbol-nav/navigationSlice';
import { createPaletteSlice } from './symbol-nav/paletteSlice';
import type { SymbolNavState } from './symbol-nav/types';

export type { SymbolNavItem, SymbolNavMode, SymbolNavNavigate } from './symbol-nav/types';

export const useSymbolNavStore = create<SymbolNavState>()((...a) => ({
  open: false,
  mode: 'structure',
  title: 'File Structure',
  query: '',
  loading: false,
  allItems: [],
  items: [],
  selectedIndex: 0,
  projectId: null,
  navigateTarget: null,
  navigateLocation: null,
  languageId: null,
  truncated: false,
  projectPath: null,

  ...createPaletteSlice(...a),
  ...createNavigationSlice(...a),
}));
