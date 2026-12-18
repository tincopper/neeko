import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  loadProjectFileIndex: vi.fn(),
  loadExternalFileIndex: vi.fn(),
  openProjectFile: vi.fn(),
  openExternalReadOnlyFile: vi.fn(),
  setOverlayOpen: vi.fn(),
  activeProjectId: 'proj-1' as string | null,
  projects: [{ id: 'proj-1', path: '/repo' }],
}));

vi.mock('../../fileIndexLoader', () => ({
  loadProjectFileIndex: h.loadProjectFileIndex,
  loadExternalFileIndex: h.loadExternalFileIndex,
}));

vi.mock('../../openFile', () => ({
  openProjectFile: h.openProjectFile,
  openExternalReadOnlyFile: h.openExternalReadOnlyFile,
}));

vi.mock('@/shared/store/overlayStore', () => ({
  useOverlayStore: { getState: () => ({ setOverlayOpen: h.setOverlayOpen }) },
}));

vi.mock('@/shared/store/projectStore', () => ({
  useProjectStore: {
    getState: () => ({ activeProjectId: h.activeProjectId, projects: h.projects }),
  },
}));

vi.mock('../recentFilesStore', () => ({
  useRecentFilesStore: { getState: () => ({ list: () => [] }) },
}));

import { useQuickOpenStore } from '../quickOpenStore';

const EXTERNAL_ENTRY = {
  path: '/usr/local/go/src/fmt/print.go',
  label: 'GOROOT',
  rootPath: '/usr/local/go/src',
  kind: 'sdkStdlib' as const,
};

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('quickOpenStore — 外部根文件（子任务 3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.activeProjectId = 'proj-1';
    h.loadProjectFileIndex.mockResolvedValue(['main.go', 'internal/handler.go']);
    h.loadExternalFileIndex.mockResolvedValue([EXTERNAL_ENTRY]);
    useQuickOpenStore.setState({
      open: false,
      mode: 'gotoFile',
      query: '',
      selectedIndex: 0,
      fileIndex: [],
      externalFiles: [],
      externalFilesProjectId: null,
      loading: false,
      items: [],
    });
  });

  it('项目文件恒排在外部文件之前，外部条目携带根 label 与 origin', async () => {
    useQuickOpenStore.getState().openPalette('gotoFile');
    await flush();
    await flush();

    const items = useQuickOpenStore.getState().items;
    const kinds = items.map((i) => i.kind);
    expect(kinds.slice(0, 2)).toEqual(['project', 'project']);
    const external = items.find((i) => i.kind === 'external');
    expect(external).toBeDefined();
    expect(external?.label).toBe('print.go');
    expect(external?.description).toContain('GOROOT');
    expect(external?.origin).toEqual({
      kind: 'sdkStdlib',
      label: 'GOROOT',
      rootPath: '/usr/local/go/src',
    });
    expect(h.loadExternalFileIndex).toHaveBeenCalledWith('proj-1', '/repo', [
      'main.go',
      'internal/handler.go',
    ]);
  });

  it('筛选查询同时作用于两组，项目文件仍在前', async () => {
    useQuickOpenStore.getState().openPalette('gotoFile');
    await flush();
    await flush();

    useQuickOpenStore.getState().setQuery('print');
    const items = useQuickOpenStore.getState().items;
    expect(items.every((i) => i.kind === 'external')).toBe(true);
    expect(items[0]?.label).toBe('print.go');

    useQuickOpenStore.getState().setQuery('main');
    expect(useQuickOpenStore.getState().items[0]?.kind).toBe('project');
  });

  it('确认外部条目走 openExternalReadOnlyFile 并携带 origin', async () => {
    useQuickOpenStore.getState().openPalette('gotoFile');
    await flush();
    await flush();

    const items = useQuickOpenStore.getState().items;
    const idx = items.findIndex((i) => i.kind === 'external');
    useQuickOpenStore.setState({ selectedIndex: idx });

    await useQuickOpenStore.getState().confirm();

    expect(h.openExternalReadOnlyFile).toHaveBeenCalledWith({
      projectId: 'proj-1',
      filePath: '/usr/local/go/src/fmt/print.go',
      origin: { kind: 'sdkStdlib', label: 'GOROOT', rootPath: '/usr/local/go/src' },
    });
    expect(h.openProjectFile).not.toHaveBeenCalled();
  });

  it('确认项目条目仍走 openProjectFile（既有行为不变）', async () => {
    useQuickOpenStore.getState().openPalette('gotoFile');
    await flush();
    await flush();

    useQuickOpenStore.setState({ selectedIndex: 0 });
    await useQuickOpenStore.getState().confirm();

    expect(h.openProjectFile).toHaveBeenCalledWith({ projectId: 'proj-1', filePath: 'main.go' });
    expect(h.openExternalReadOnlyFile).not.toHaveBeenCalled();
  });

  it('外部索引加载失败（空列表）时项目文件仍可搜索与打开', async () => {
    h.loadExternalFileIndex.mockResolvedValueOnce([]);
    useQuickOpenStore.getState().openPalette('gotoFile');
    await flush();
    await flush();

    const items = useQuickOpenStore.getState().items;
    expect(items.length).toBe(2);
    expect(items.every((i) => i.kind === 'project')).toBe(true);

    useQuickOpenStore.setState({ selectedIndex: 0 });
    await useQuickOpenStore.getState().confirm();
    expect(h.openProjectFile).toHaveBeenCalled();
  });
});
