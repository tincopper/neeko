// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useSymbolNavStore } from '../symbolNavStore';

const h = vi.hoisted(() => ({
  workspaceSymbols: vi.fn(),
  lspRequest: vi.fn(),
  openProjectFile: vi.fn(),
  openExternalReadOnlyFile: vi.fn(),
}));

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspRequest: h.lspRequest,
  lspWorkspaceSymbols: h.workspaceSymbols,
}));

vi.mock('@/features/quick-open', () => ({
  fuzzyFilter: (all: unknown[]) => all,
  openProjectFile: h.openProjectFile,
  openExternalReadOnlyFile: h.openExternalReadOnlyFile,
}));

vi.mock('@/features/lsp/api/definitionTarget', () => ({
  loadDefinitionTargetContent: vi.fn(),
  showNavigationFailure: vi.fn(),
}));

vi.mock('@/features/lsp/store/externalRootsStore', () => ({
  useExternalRootsStore: {
    getState: () => ({ ensure: vi.fn(async () => null), unavailableHint: vi.fn(() => null) }),
  },
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: {
    getState: () => ({ projects: [{ id: 'proj-1', path: '/repo' }] }),
  },
}));

const PROJECT_ID = 'proj-1' as ProjectId;

function symbol(name: string, uri: string, line = 0, containerName?: string) {
  return {
    name,
    kind: 5,
    ...(containerName ? { containerName } : {}),
    uri,
    range: { start: { line, character: 2 }, end: { line, character: 6 } },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function open(navigate?: (location: unknown) => void) {
  useSymbolNavStore.getState().openWorkspaceSymbols({
    projectId: PROJECT_ID,
    projectPath: '/repo',
    languageId: 'java',
    navigate: navigate as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useSymbolNavStore.getState().close();
});

describe('symbolNavStore — workspaceSymbols', () => {
  it('打开即进入模式，空 query 不发请求', () => {
    open();

    const s = useSymbolNavStore.getState();
    expect(s.mode).toBe('workspaceSymbols');
    expect(s.title).toBe('Go to Symbol');
    expect(s.query).toBe('');
    expect(s.truncated).toBe(false);
    expect(h.workspaceSymbols).not.toHaveBeenCalled();
  });

  it('输入停顿后按 trim 后的 query 请求（去抖）', async () => {
    vi.useFakeTimers();
    try {
      open();
      h.workspaceSymbols.mockResolvedValue({
        symbols: [symbol('String', 'file:///repo/String.java', 3, 'java.lang')],
        truncated: false,
      });

      useSymbolNavStore.getState().setQuery('  Str  ');
      expect(h.workspaceSymbols).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(250);

      expect(h.workspaceSymbols).toHaveBeenCalledWith('/repo', 'java', 'Str');
      const item = useSymbolNavStore.getState().items[0];
      expect(item).toMatchObject({
        label: 'String',
        line: 4,
        column: 2,
        description: 'Class in java.lang · /repo/String.java',
      });
      expect(item.location).toEqual({
        uri: 'file:///repo/String.java',
        range: { start: { line: 3, character: 2 }, end: { line: 3, character: 6 } },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('清空 query 取消在途请求，迟到结果被丢弃', async () => {
    vi.useFakeTimers();
    try {
      open();
      const pending = deferred<unknown>();
      h.workspaceSymbols.mockImplementationOnce(() => pending.promise);

      useSymbolNavStore.getState().setQuery('a');
      await vi.advanceTimersByTimeAsync(250);
      expect(h.workspaceSymbols).toHaveBeenCalledTimes(1);

      useSymbolNavStore.getState().setQuery('   ');
      expect(useSymbolNavStore.getState().loading).toBe(false);

      pending.resolve({ symbols: [symbol('A', 'file:///repo/A.java')], truncated: false });
      await vi.advanceTimersByTimeAsync(0);

      expect(useSymbolNavStore.getState().items).toEqual([]);
      expect(useSymbolNavStore.getState().loading).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('迟到响应不覆盖更新的 query', async () => {
    vi.useFakeTimers();
    try {
      open();
      const first = deferred<unknown>();
      const second = deferred<unknown>();
      h.workspaceSymbols
        .mockImplementationOnce(() => first.promise)
        .mockImplementationOnce(() => second.promise);

      useSymbolNavStore.getState().setQuery('a');
      await vi.advanceTimersByTimeAsync(250);

      useSymbolNavStore.getState().setQuery('ab');
      await vi.advanceTimersByTimeAsync(250);

      second.resolve({
        symbols: [symbol('Ab', 'file:///repo/Ab.java')],
        truncated: false,
      });
      await vi.advanceTimersByTimeAsync(0);

      first.resolve({
        symbols: [symbol('A', 'file:///repo/A.java')],
        truncated: false,
      });
      await vi.advanceTimersByTimeAsync(0);

      const labels = useSymbolNavStore.getState().items.map((i) => i.label);
      expect(labels).toEqual(['Ab']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('truncated 透传到 store（提示收窄 query）', async () => {
    vi.useFakeTimers();
    try {
      open();
      h.workspaceSymbols.mockResolvedValue({ symbols: [], truncated: true });

      useSymbolNavStore.getState().setQuery('x');
      await vi.advanceTimersByTimeAsync(250);

      expect(useSymbolNavStore.getState().truncated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('确认结果走注入的导航端口（项目内也不退回 openProjectFile）', async () => {
    vi.useFakeTimers();
    try {
      const navigate = vi.fn();
      open(navigate);
      h.workspaceSymbols.mockResolvedValue({
        symbols: [symbol('String', 'file:///repo/String.java', 3)],
        truncated: false,
      });

      useSymbolNavStore.getState().setQuery('String');
      await vi.advanceTimersByTimeAsync(250);
      await useSymbolNavStore.getState().confirm();

      expect(navigate).toHaveBeenCalledWith({
        uri: 'file:///repo/String.java',
        range: { start: { line: 3, character: 2 }, end: { line: 3, character: 6 } },
      });
      expect(h.openProjectFile).not.toHaveBeenCalled();
      expect(h.openExternalReadOnlyFile).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('切换到其他模式后，在途 workspace-symbol 响应被丢弃', async () => {
    vi.useFakeTimers();
    try {
      open();
      const pending = deferred<unknown>();
      h.workspaceSymbols.mockImplementationOnce(() => pending.promise);
      h.lspRequest.mockResolvedValue([]);

      useSymbolNavStore.getState().setQuery('a');
      await vi.advanceTimersByTimeAsync(250);

      useSymbolNavStore.getState().openFindUsages({ projectId: PROJECT_ID, locations: [] });

      pending.resolve({ symbols: [symbol('A', 'file:///repo/A.java')], truncated: false });
      await vi.advanceTimersByTimeAsync(0);

      expect(useSymbolNavStore.getState().mode).toBe('findUsages');
      expect(useSymbolNavStore.getState().items).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
