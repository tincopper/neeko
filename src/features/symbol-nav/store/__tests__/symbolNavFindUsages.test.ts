// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspLocation } from '@/features/lsp/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useSymbolNavStore } from '../symbolNavStore';

const h = vi.hoisted(() => ({
  openProjectFile: vi.fn(),
  openExternalReadOnlyFile: vi.fn(),
  loadDefinitionTargetContent: vi.fn(),
  showNavigationFailure: vi.fn(),
  ensure: vi.fn(async () => null),
  classify: vi.fn((): { kind: string; label: string; rootPath: string } | null => null),
  unavailableHint: vi.fn((): string | null => null),
}));

vi.mock('@/features/quick-open', () => ({
  fuzzyFilter: (all: unknown[]) => all,
  openProjectFile: h.openProjectFile,
  openExternalReadOnlyFile: h.openExternalReadOnlyFile,
}));

vi.mock('@/features/lsp/api/definitionTarget', () => ({
  loadDefinitionTargetContent: h.loadDefinitionTargetContent,
  showNavigationFailure: h.showNavigationFailure,
}));

vi.mock('@/features/lsp/store/externalRootsStore', () => ({
  useExternalRootsStore: { getState: () => h },
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: {
    getState: () => ({ projects: [{ id: 'proj-1', path: '/repo' }] }),
  },
}));

const PROJECT_ID = 'proj-1' as ProjectId;

function loc(uri: string, line = 4, character = 2): LspLocation {
  return { uri, range: { start: { line, character }, end: { line, character: 4 } } };
}

describe('symbolNavStore — findUsages 外部目标', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.classify.mockReturnValue(null);
    h.unavailableHint.mockReturnValue(null);
    useSymbolNavStore.getState().close();
  });

  it('项目内引用仍走 openProjectFile（既有行为不变）', async () => {
    useSymbolNavStore.getState().openFindUsages({
      projectId: PROJECT_ID,
      languageId: 'go',
      locations: [loc('file:///repo/main.go', 4, 2)],
    });

    await useSymbolNavStore.getState().confirm();

    expect(h.openProjectFile).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      filePath: '/repo/main.go',
      line: 5,
      column: 2,
    });
    expect(h.openExternalReadOnlyFile).not.toHaveBeenCalled();
  });

  it('项目外引用优先走注入的导航端口（editor 域统一只读打开 + origin）', async () => {
    const navigate = vi.fn(async () => {});
    const external = loc('file:///usr/local/go/src/fmt/print.go', 10, 3);
    useSymbolNavStore.getState().openFindUsages({
      projectId: PROJECT_ID,
      languageId: 'go',
      locations: [external],
      navigate,
    });

    await useSymbolNavStore.getState().confirm();

    expect(navigate).toHaveBeenCalledWith(external);
    expect(h.openProjectFile).not.toHaveBeenCalled();
    expect(h.loadDefinitionTargetContent).not.toHaveBeenCalled();
  });

  it('无导航端口时外部引用走 loadDefinitionTargetContent + openExternalReadOnlyFile（带 origin）', async () => {
    const external = loc('file:///usr/local/go/src/fmt/print.go', 10, 3);
    h.loadDefinitionTargetContent.mockResolvedValueOnce({
      kind: 'external-readonly',
      content: {
        path: '/usr/local/go/src/fmt/print.go',
        content: 'package fmt\n',
        size: 12,
        is_binary: false,
      },
    });
    h.classify.mockReturnValue({
      kind: 'sdkStdlib',
      label: 'GOROOT',
      rootPath: '/usr/local/go/src',
    });
    useSymbolNavStore.getState().openFindUsages({
      projectId: PROJECT_ID,
      languageId: 'go',
      locations: [external],
    });

    await useSymbolNavStore.getState().confirm();

    expect(h.loadDefinitionTargetContent).toHaveBeenCalledWith(
      PROJECT_ID,
      '/repo',
      'go',
      'file:///usr/local/go/src/fmt/print.go',
    );
    expect(h.openExternalReadOnlyFile).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      filePath: '/usr/local/go/src/fmt/print.go',
      line: 11,
      column: 3,
      origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
    });
    expect(h.openProjectFile).not.toHaveBeenCalled();
  });

  it('外部引用不可用时通知带同语言不可用根 hint（如缺 rust-src）', async () => {
    const external = loc('file:///rust/library/std/src/lib.rs', 1, 0);
    h.loadDefinitionTargetContent.mockResolvedValueOnce({
      kind: 'unavailable',
      reason: 'read-failed',
    });
    h.unavailableHint.mockReturnValue('rustup component add rust-src');
    useSymbolNavStore.getState().openFindUsages({
      projectId: PROJECT_ID,
      languageId: 'rust',
      locations: [external],
    });

    await useSymbolNavStore.getState().confirm();

    expect(h.ensure).toHaveBeenCalledWith('/repo', 'rust');
    expect(h.showNavigationFailure).toHaveBeenCalledWith(
      'read-failed',
      'rustup component add rust-src',
    );
    expect(h.openExternalReadOnlyFile).not.toHaveBeenCalled();
    expect(h.openProjectFile).not.toHaveBeenCalled();
  });

  it('jdt:// 引用展示为 jdt 展示路径并携带原始 location', () => {
    const uri = 'jdt://contents/java.base/java.lang/System.class?=p1/=src/Main.java';
    useSymbolNavStore.getState().openFindUsages({
      projectId: PROJECT_ID,
      languageId: 'java',
      locations: [loc(uri, 0, 0)],
    });

    const item = useSymbolNavStore.getState().items[0];
    expect(item?.filePath).toBe('jdt:/java.base/java/lang/System.java');
    expect(item?.location?.uri).toBe(uri);
  });
});
