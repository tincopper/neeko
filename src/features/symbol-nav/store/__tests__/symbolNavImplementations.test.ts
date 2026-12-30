// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HierarchyTarget } from '@/features/lsp/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { useSymbolNavStore } from '../symbolNavStore';

const openProjectFile = vi.hoisted(() => vi.fn());

vi.mock('@/features/quick-open', () => ({
  fuzzyFilter: (all: unknown[]) => all,
  openProjectFile,
}));

const PROJECT_ID = 'proj-1' as ProjectId;

function target(uri: string, line: number, preview = ''): HierarchyTarget {
  return { uri, line, character: 3, preview };
}

describe('symbolNavStore — implementations 模式', () => {
  beforeEach(() => {
    openProjectFile.mockReset();
    useSymbolNavStore.getState().close();
  });

  it('列表项展示 `文件:行` 与目标行文本，并携带原始语义目标', () => {
    const navigate = vi.fn();
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [target('file:///repo/src/impl.rs', 11, 'fn greet(&self) {}')],
      symbolHint: 'greet',
      role: 'interface',
      navigate,
    });

    const state = useSymbolNavStore.getState();
    expect(state.open).toBe(true);
    expect(state.mode).toBe('implementations');
    expect(state.title).toBe('Implementations of greet');
    expect(state.items).toHaveLength(1);
    expect(state.items[0].label).toBe('impl.rs:12');
    expect(state.items[0].description).toBe('fn greet(&self) {}');
    expect(state.items[0].target).toEqual({
      uri: 'file:///repo/src/impl.rs',
      line: 11,
      character: 3,
      preview: 'fn greet(&self) {}',
    });
  });

  it('无预览时描述回退到完整路径（不为列表读盘）', () => {
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [target('file:///repo/src/impl.rs', 0)],
      role: 'interface',
      navigate: vi.fn(),
    });

    expect(useSymbolNavStore.getState().items[0].description).toBe('/repo/src/impl.rs');
  });

  it('反向结果的标题按关系方向给（Super Method）', () => {
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [target('file:///repo/src/trait.rs', 0)],
      symbolHint: 'greet',
      role: 'implementation',
      navigate: vi.fn(),
    });

    expect(useSymbolNavStore.getState().title).toBe('Super Method of greet');
  });

  it('无符号名时标题带目标数量', () => {
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [target('file:///a.rs', 0), target('file:///b.rs', 1)],
      role: 'interface',
      navigate: vi.fn(),
    });

    expect(useSymbolNavStore.getState().title).toBe('Implementations (2)');
  });

  it('jdt 虚拟 uri 展示为可读路径（不是裸 uri）', () => {
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [
        target(
          'jdt://contents/java.base/java.lang/System.class?=p1/=src/Main.java',
          4,
          'class System',
        ),
      ],
      role: 'interface',
      navigate: vi.fn(),
    });

    expect(useSymbolNavStore.getState().items[0].label).toBe('System.java:5');
  });

  it('confirm 走注入的 navigate（NavigateGoal 通道），不退回读盘式打开', async () => {
    const navigate = vi.fn();
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [target('file:///repo/src/impl.rs', 11, 'fn greet() {}')],
      role: 'interface',
      navigate,
    });

    await useSymbolNavStore.getState().confirm();

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ uri: 'file:///repo/src/impl.rs', line: 11, character: 3 }),
    );
    expect(openProjectFile).not.toHaveBeenCalled();
    expect(useSymbolNavStore.getState().open).toBe(false);
    expect(useSymbolNavStore.getState().navigateTarget).toBeNull();
  });

  it('非 implementations 模式仍走 openProjectFile（既有行为不变）', async () => {
    useSymbolNavStore.getState().openFindUsages({
      projectId: PROJECT_ID,
      locations: [
        {
          uri: 'file:///repo/src/a.ts',
          range: { start: { line: 4, character: 2 }, end: { line: 4, character: 8 } },
        },
      ],
    });

    await useSymbolNavStore.getState().confirm();

    expect(openProjectFile).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      filePath: '/repo/src/a.ts',
      line: 5,
      column: 2,
    });
  });

  it('close 清空注入的 navigate（不把回调留在全局状态里）', () => {
    useSymbolNavStore.getState().openImplementations({
      projectId: PROJECT_ID,
      targets: [target('file:///a.rs', 0)],
      role: 'interface',
      navigate: vi.fn(),
    });

    useSymbolNavStore.getState().close();

    expect(useSymbolNavStore.getState().navigateTarget).toBeNull();
    expect(useSymbolNavStore.getState().items).toEqual([]);
  });
});
