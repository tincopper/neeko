import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockWrite, mockReportError } = vi.hoisted(() => ({
  mockWrite: vi.fn(),
  mockReportError: vi.fn(),
}));

vi.mock('@/shared/utils/errorReporting', () => ({
  reportFrontendError: mockReportError,
}));

// 只替换 storage 边界：序列化仍走生产实现（字段裁剪在 openPagesSnapshot.test.ts 单独钉）。
vi.mock('@/shared/utils/openPagesSnapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/utils/openPagesSnapshot')>();
  return { ...actual, writeOpenPagesSnapshot: mockWrite };
});

import { useAppViewStore } from '@/shared/store/appViewStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { OPEN_PAGES_STORAGE_KEY } from '@/shared/utils/openPagesSnapshot';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { useOpenPagesPersistence } from '../useOpenPagesPersistence';

const SPACE = WorkspaceSession.of('p1', null);

function browserTab(id: string, url: string) {
  return {
    id,
    scope: { kind: 'workspace' as const, session: SPACE },
    title: id,
    data: { kind: 'browser' as const, url },
  };
}

function fileTab(content: string, isDirty: boolean) {
  return {
    id: 'f1',
    scope: { kind: 'workspace' as const, session: SPACE },
    title: 'a.ts',
    data: {
      kind: 'file' as const,
      filePath: 'src/a.ts',
      fileName: 'a.ts',
      content: { path: 'src/a.ts', content, size: content.length, is_binary: false },
      isDirty,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mockWrite.mockReturnValue(true);

  useEditorStore.setState({ tabs: {}, editorLayout: {}, lastTabActivation: null });
  useAppViewStore.setState({ appView: 'normal' });
});

describe('useOpenPagesPersistence', () => {
  it('未启用（恢复未完成）时不写快照', () => {
    renderHook(() => useOpenPagesPersistence({ enabled: false }));

    useEditorStore.setState({
      tabs: { [SPACE.key]: { tabs: [browserTab('b1', 'https://a.example')] } },
    });

    vi.advanceTimersByTime(1_000);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('状态变化按 debounce 写入一次快照', () => {
    renderHook(() => useOpenPagesPersistence({ enabled: true }));

    useEditorStore.setState({
      tabs: { [SPACE.key]: { tabs: [browserTab('b1', 'https://a.example')] } },
    });

    // debounce 窗口内连续变化只应产生一次写入
    useAppViewStore.setState({ appView: 'library' });
    vi.advanceTimersByTime(499);
    expect(mockWrite).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(mockWrite).toHaveBeenCalledTimes(1);
    const json = mockWrite.mock.calls[0][0] as string;
    expect(JSON.parse(json)).toMatchObject({ version: 1, appView: 'library' });
  });

  it('结构未变时不重复写入（文件内容回写会高频触发订阅）', () => {
    renderHook(() => useOpenPagesPersistence({ enabled: true }));

    useEditorStore.setState({ tabs: { [SPACE.key]: { tabs: [fileTab('one', false)] } } });
    vi.advanceTimersByTime(500);
    expect(mockWrite).toHaveBeenCalledTimes(1);

    // 只有内容变（快照结构不变）⇒ 不应再写
    useEditorStore.setState({ tabs: { [SPACE.key]: { tabs: [fileTab('two', true)] } } });
    vi.advanceTimersByTime(500);
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });

  it('写入失败（超限 / 配额）后不记为已写入，下次变化会重试', () => {
    mockWrite.mockReturnValue(false);
    renderHook(() => useOpenPagesPersistence({ enabled: true }));

    useEditorStore.setState({
      tabs: { [SPACE.key]: { tabs: [browserTab('b1', 'https://a.example')] } },
    });
    vi.advanceTimersByTime(500);
    expect(mockWrite).toHaveBeenCalledTimes(1);

    useAppViewStore.setState({ appView: 'tasks' });
    vi.advanceTimersByTime(500);
    expect(mockWrite).toHaveBeenCalledTimes(2);
  });

  it('写入抛错时不冒泡到事件处理器', () => {
    mockWrite.mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    renderHook(() => useOpenPagesPersistence({ enabled: true }));

    useAppViewStore.setState({ appView: 'tasks' });

    expect(() => vi.advanceTimersByTime(500)).not.toThrow();
    expect(mockWrite).toHaveBeenCalledTimes(1);
  });

  it('卸载时清理订阅与定时器', () => {
    const { unmount } = renderHook(() => useOpenPagesPersistence({ enabled: true }));

    useAppViewStore.setState({ appView: 'tasks' });
    unmount();
    vi.advanceTimersByTime(1_000);
    expect(mockWrite).not.toHaveBeenCalled();

    // 卸载后再次变化不应再写入
    useAppViewStore.setState({ appView: 'library' });
    vi.advanceTimersByTime(1_000);
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('快照键名固定（改动等于放弃旧记录）', () => {
    expect(OPEN_PAGES_STORAGE_KEY).toBe('neeko.open-pages.v1');
  });
});
