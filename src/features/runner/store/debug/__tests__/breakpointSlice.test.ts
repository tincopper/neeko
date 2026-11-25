// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useNotificationStore } from '@/shared/store/notificationStore';

import type * as DebugApi from '../../../api/debugApi';
import type { BreakpointSpec } from '../../../types';
import { useDebugStore } from '../../debugStore';

const dapSetBreakpoints = vi.hoisted(() => vi.fn());
const dapGetBreakpoints = vi.hoisted(() => vi.fn());
const dapSetBreakpointsMuted = vi.hoisted(() => vi.fn());
const dapGetBreakpointsMuted = vi.hoisted(() => vi.fn());

vi.mock('../../../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  dapSetBreakpoints,
  dapGetBreakpoints,
  dapSetBreakpointsMuted,
  dapGetBreakpointsMuted,
}));

beforeEach(() => {
  vi.clearAllMocks();
  dapSetBreakpoints.mockResolvedValue([]);
  dapSetBreakpointsMuted.mockResolvedValue(undefined);
  useDebugStore.setState({
    breakpoints: {},
    breakpointsMuted: {},
    session: null,
    error: null,
  });
});

function fileEntries(projectId: string, filePath: string) {
  return useDebugStore.getState().breakpoints[projectId]?.[filePath] ?? [];
}

function echo(...specs: Partial<BreakpointSpec>[]): BreakpointSpec[] {
  return specs.map((s) => ({
    filePath: '/proj/a.go',
    line: 0,
    verified: false,
    enabled: true,
    ...s,
  }));
}

describe('breakpointSlice.toggleBreakpoint', () => {
  it('新断点 entry 默认 enabled', async () => {
    dapSetBreakpoints.mockResolvedValue(echo({ line: 10, verified: true }));
    await useDebugStore.getState().toggleBreakpoint('p1', '/proj/a.go', 10);

    expect(fileEntries('p1', '/proj/a.go')).toEqual([{ line: 10, enabled: true }]);
    // 下发的是全文件 entries（含 enabled），后端按 effective 过滤。
    expect(dapSetBreakpoints).toHaveBeenCalledWith('p1', '/proj/a.go', [
      { line: 10, enabled: true },
    ]);
  });

  it('存在性 toggle：已有行 → 删除', async () => {
    useDebugStore.setState({
      breakpoints: { p1: { '/proj/a.go': [{ line: 10, enabled: true }] } },
    });
    dapSetBreakpoints.mockResolvedValue([]);

    await useDebugStore.getState().toggleBreakpoint('p1', '/proj/a.go', 10);
    expect(useDebugStore.getState().breakpoints.p1?.['/proj/a.go'] ?? []).toEqual([]);
  });
});

describe('breakpointSlice.setBreakpointEnabled', () => {
  it('缺行 no-op：不改状态、不下发', async () => {
    await useDebugStore.getState().setBreakpointEnabled('p1', '/proj/a.go', 99, false);
    expect(dapSetBreakpoints).not.toHaveBeenCalled();
    expect(useDebugStore.getState().breakpoints).toEqual({});
  });

  it('乐观改单个位：项目意图保留全部行（适配器回显不覆盖共享意图）', async () => {
    useDebugStore.setState({
      breakpoints: {
        p1: {
          '/proj/a.go': [
            { line: 10, enabled: true },
            { line: 20, enabled: false },
          ],
        },
      },
    });
    // 适配器回显属 session 应用状态；多 session 下不存在「一个回显代表全项目」的
    // 安全表示，因此项目意图必须原样保留（含 disabled 位）。
    dapSetBreakpoints.mockResolvedValue([
      { filePath: '/proj/a.go', line: 10, verified: true, enabled: true },
      { filePath: '/proj/a.go', line: 21, verified: true, enabled: true },
    ]);

    await useDebugStore.getState().setBreakpointEnabled('p1', '/proj/a.go', 20, true);

    const entries = fileEntries('p1', '/proj/a.go');
    expect(entries).toEqual([
      { line: 10, enabled: true },
      { line: 20, enabled: true },
    ]);
  });

  it('失败回滚 + notify（评审 P7）', async () => {
    useDebugStore.setState({
      breakpoints: { p1: { '/proj/a.go': [{ line: 10, enabled: true }] } },
    });
    const notify = vi.spyOn(useNotificationStore.getState(), 'addNotification');
    dapSetBreakpoints.mockRejectedValue(new Error('backend down'));

    await useDebugStore.getState().setBreakpointEnabled('p1', '/proj/a.go', 10, false);

    // 回滚到启用态
    expect(fileEntries('p1', '/proj/a.go')).toEqual([{ line: 10, enabled: true }]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    notify.mockRestore();
  });
});

describe('breakpointSlice.setBreakpointsMuted', () => {
  it('乐观置位 + 调后端 + entries 不动（叠加态）', async () => {
    useDebugStore.setState({
      breakpoints: { p1: { '/proj/a.go': [{ line: 10, enabled: true }] } },
    });
    await useDebugStore.getState().setBreakpointsMuted('p1', true);

    expect(useDebugStore.getState().breakpointsMuted.p1).toBe(true);
    expect(dapSetBreakpointsMuted).toHaveBeenCalledWith('p1', true);
    // 单个 enabled 位原样保留
    expect(fileEntries('p1', '/proj/a.go')).toEqual([{ line: 10, enabled: true }]);
  });

  it('失败回滚（评审 P7）', async () => {
    const notify = vi.spyOn(useNotificationStore.getState(), 'addNotification');
    dapSetBreakpointsMuted.mockRejectedValueOnce(new Error('backend down'));

    await useDebugStore.getState().setBreakpointsMuted('p1', true);

    expect(useDebugStore.getState().breakpointsMuted.p1 ?? false).toBe(false);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    notify.mockRestore();
  });

  it('同值短路：不重复调用后端', async () => {
    useDebugStore.setState({ breakpointsMuted: { p1: true } });
    await useDebugStore.getState().setBreakpointsMuted('p1', true);
    expect(dapSetBreakpointsMuted).not.toHaveBeenCalled();
  });
});

describe('breakpointSlice.loadBreakpoints', () => {
  it('磁盘为真相：列表 + muted 同取', async () => {
    dapGetBreakpoints.mockResolvedValue([
      { filePath: '/proj/a.go', line: 10, verified: false, enabled: true },
      { filePath: '/proj/a.go', line: 20, verified: true, enabled: false },
    ]);
    dapGetBreakpointsMuted.mockResolvedValue(true);

    await useDebugStore.getState().loadBreakpoints('p1');

    expect(fileEntries('p1', '/proj/a.go')).toEqual([
      { line: 10, enabled: true },
      { line: 20, enabled: false },
    ]);
    expect(useDebugStore.getState().breakpointsMuted.p1).toBe(true);
    expect(dapGetBreakpointsMuted).toHaveBeenCalledWith('p1');
  });
});
