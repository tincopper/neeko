import { lspRequest } from '@/features/lsp/api/lspApi';

import { flattenDocumentSymbols } from '../../documentSymbols';

import {
  CLOSED_PALETTE_STATE,
  filterItems,
  implementationItems,
  itemsPageState,
  implementationsTitle,
  openPaletteState,
  structureItems,
  usagesItems,
} from './items';
import type { SymbolNavSliceCreator, SymbolNavState } from './types';
import { nextWorkspaceSearchSeq, scheduleWorkspaceSymbolSearch } from './workspaceSymbolsSlice';

export const createPaletteSlice: SymbolNavSliceCreator<
  Pick<
    SymbolNavState,
    | 'openWorkspaceSymbols'
    | 'openStructure'
    | 'openFindUsages'
    | 'openImplementations'
    | 'setQuery'
    | 'close'
  >
> = (set, get) => ({
  openWorkspaceSymbols: ({ projectId, projectPath, languageId, navigate }) => {
    nextWorkspaceSearchSeq();
    set(
      openPaletteState({
        mode: 'workspaceSymbols',
        title: 'Go to Symbol',
        projectId,
        allItems: [],
        projectPath,
        languageId,
        navigateLocation: navigate ?? null,
      }),
    );
  },

  openStructure: ({ projectId, projectPath, languageId, uri, filePath }) => {
    nextWorkspaceSearchSeq();
    set(
      openPaletteState({
        mode: 'structure',
        title: 'File Structure',
        projectId,
        allItems: [],
        loading: true,
      }),
    );

    void (async () => {
      try {
        const raw = await lspRequest(projectPath, languageId, 'textDocument/documentSymbol', {
          textDocument: { uri },
        });
        if (!get().open || get().mode !== 'structure') return;
        const allItems = structureItems(flattenDocumentSymbols(raw), filePath);
        set({ loading: false, ...itemsPageState(allItems) });
      } catch (e) {
        console.error('[LSP] documentSymbol failed:', e);
        if (!get().open) return;
        set({ loading: false, allItems: [], items: [] });
      }
    })();
  },

  openFindUsages: ({ projectId, locations, symbolHint, languageId, navigate }) => {
    nextWorkspaceSearchSeq();
    const allItems = usagesItems(locations);
    const title = symbolHint ? `Find Usages: ${symbolHint}` : `Find Usages (${allItems.length})`;
    set(
      openPaletteState({
        mode: 'findUsages',
        title,
        projectId,
        allItems,
        languageId: languageId ?? null,
        navigateLocation: navigate ?? null,
      }),
    );
  },

  openImplementations: ({ projectId, targets, symbolHint, role, navigate }) => {
    nextWorkspaceSearchSeq();
    const allItems = implementationItems(targets);
    set(
      openPaletteState({
        mode: 'implementations',
        title: implementationsTitle(role, symbolHint, allItems.length),
        projectId,
        allItems,
        navigateTarget: navigate,
      }),
    );
  },

  setQuery: (q) => {
    const { allItems, mode } = get();
    if (mode !== 'workspaceSymbols') {
      set({ query: q, items: filterItems(allItems, q), selectedIndex: 0 });
      return;
    }
    // workspaceSymbols：查询由服务器过滤（不搬全量索引），去抖后发起；空 query 不发请求。
    const trimmed = q.trim();
    if (!trimmed) {
      nextWorkspaceSearchSeq();
      set({
        query: q,
        items: [],
        allItems: [],
        selectedIndex: 0,
        loading: false,
        truncated: false,
      });
      return;
    }
    set({ query: q, items: [], selectedIndex: 0, loading: true, truncated: false });
    scheduleWorkspaceSymbolSearch(get, set, trimmed);
  },

  close: () => {
    nextWorkspaceSearchSeq();
    set(CLOSED_PALETTE_STATE);
  },
});
