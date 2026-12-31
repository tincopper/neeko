import { lspWorkspaceSymbols } from '@/features/lsp/api/lspApi';

import { itemsPageState, workspaceSymbolItems } from './items';
import type { SymbolNavGet, SymbolNavSet } from './types';

/** workspace-symbol 查询去抖窗口（输入停顿后发起；空 query 不发请求）。 */
const WORKSPACE_SYMBOL_DEBOUNCE_MS = 200;

let workspaceSymbolTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceSymbolSeq = 0;

/** 取消在途查询并开启新一代查询（清定时器 + 递增代次）；返回新代次。 */
export function nextWorkspaceSearchSeq(): number {
  if (workspaceSymbolTimer !== null) {
    clearTimeout(workspaceSymbolTimer);
    workspaceSymbolTimer = null;
  }
  workspaceSymbolSeq += 1;
  return workspaceSymbolSeq;
}

/** 响应是否仍属于当前模式与 query（代次 + 当前 query 双重货币性）。 */
function isCurrentWorkspaceSearch(get: SymbolNavGet, seq: number, query?: string): boolean {
  if (seq !== workspaceSymbolSeq) return false;
  const state = get();
  if (!state.open || state.mode !== 'workspaceSymbols') return false;
  return query === undefined || state.query.trim() === query;
}

async function runWorkspaceSymbolSearch(
  get: SymbolNavGet,
  set: SymbolNavSet,
  seq: number,
  query: string,
): Promise<void> {
  if (!isCurrentWorkspaceSearch(get, seq, query)) return;
  const { projectId, projectPath, languageId } = get();
  if (!projectId || !projectPath || !languageId) {
    // 缺查询上下文（理论上不可达）：必须收掉 loading，不能留下永久 spinner。
    set({ loading: false });
    return;
  }
  try {
    const result = await lspWorkspaceSymbols(projectPath, languageId, query);
    if (!isCurrentWorkspaceSearch(get, seq)) return;
    const allItems = workspaceSymbolItems(result.symbols);
    set({ loading: false, ...itemsPageState(allItems), truncated: result.truncated });
  } catch (e) {
    console.error('[LSP] workspace/symbol failed:', e);
    if (!isCurrentWorkspaceSearch(get, seq)) return;
    set({ loading: false, items: [], allItems: [] });
  }
}

export function scheduleWorkspaceSymbolSearch(
  get: SymbolNavGet,
  set: SymbolNavSet,
  query: string,
): void {
  const seq = nextWorkspaceSearchSeq();
  workspaceSymbolTimer = setTimeout(() => {
    workspaceSymbolTimer = null;
    void runWorkspaceSymbolSearch(get, set, seq, query);
  }, WORKSPACE_SYMBOL_DEBOUNCE_MS);
}
