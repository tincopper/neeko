/**
 * `usePrDetail`：详情的 `view_pr` + 变更统计 + 提交清单（**只在真的要用它的字段时才拉**）。
 *
 * 钉住四件事：
 * 1. 没有 PR 号（本地工作项 / 详情没打开）就**不拉** —— 列表页 N 次外部进程是最容易
 *    悄悄发生的一类性能事故；
 * 2. 拿到了就是 `info`（详情要用它的 `url`）；
 * 3. 失败时 `info` 保持 `null`、原因可读 —— 不能把"读失败"当"没有地址"，两者要能分辨；
 * 4. **上下文两条各自降级**：`listPrFiles` / `listPrCommits` 拿不到时退成空数组，
 *    不把已经拿到的正文一起判死（否则一次统计失败会让整块详情变成错误页）。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gitApi = vi.hoisted(() => ({
  viewPr: vi.fn(),
  listPrFiles: vi.fn(),
  listPrCommits: vi.fn(),
}));

vi.mock('../../../git/api/gitApi', () => gitApi);

import type { PRInfo } from '@/shared/types/git';
import { flushMicrotasks } from '@/testing/async';

import { usePrDetail } from '../usePrDetail';

function info(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 128,
    title: '统一任务中心',
    state: 'OPEN',
    body: '正文',
    author: 'tincopper',
    headRefName: 'feat/x',
    baseRefName: 'main',
    url: 'https://github.com/tincopper/neeko/pull/128',
    createdAt: '2026-11-02T10:00:00Z',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    isDraft: false,
    isCrossRepository: false,
    statusCheckRollup: null,
    ...overrides,
  };
}

beforeEach(() => {
  gitApi.viewPr.mockReset();
  gitApi.listPrFiles.mockReset();
  gitApi.listPrCommits.mockReset();
  gitApi.viewPr.mockResolvedValue(info());
  gitApi.listPrFiles.mockResolvedValue([]);
  gitApi.listPrCommits.mockResolvedValue([]);
});

describe('usePrDetail', () => {
  it('没有 PR 号就不拉（本地工作项 / 详情没打开）', () => {
    const { result } = renderHook(() => usePrDetail('p1', null));

    expect(gitApi.viewPr).not.toHaveBeenCalled();
    expect(result.current.info).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('拿到详情：url 与正文就位，loading 归零', async () => {
    const { result } = renderHook(() => usePrDetail('p1', 128));

    expect(result.current.loading).toBe(true);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.info).not.toBeNull();
    expect(result.current.info?.url).toBe('https://github.com/tincopper/neeko/pull/128');
    expect(result.current.info?.body).toBe('正文');
    expect(result.current.loading).toBe(false);
    expect(gitApi.viewPr).toHaveBeenCalledWith(expect.anything(), 128);
  });

  it('失败：info 为 null、错误可读（不能把「读失败」当成「没有地址」）', async () => {
    gitApi.viewPr.mockRejectedValue('gh: no such PR');
    const { result } = renderHook(() => usePrDetail('p1', 128));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.error).toBe('gh: no such PR');
    expect(result.current.info).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('重试：再拉一次（失败不是终局）', async () => {
    const { result } = renderHook(() => usePrDetail('p1', 128));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.info).not.toBeNull();

    act(() => result.current.reload());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(gitApi.viewPr).toHaveBeenCalledTimes(2);
  });

  it('上下文两条就位：files 与 commits 一并落地', async () => {
    gitApi.listPrFiles.mockResolvedValue([
      { path: 'a.ts', status: 'modified', additions: 3, deletions: 1 },
    ]);
    gitApi.listPrCommits.mockResolvedValue([
      {
        hash: 'abc1234567890',
        shortHash: 'abc1234',
        message: 'fix: x',
        author: 'tincopper',
        timestamp: '2026-11-02T09:00:00Z',
      },
    ]);

    const { result } = renderHook(() => usePrDetail('p1', 128));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.info).not.toBeNull();
    expect(result.current.files).toHaveLength(1);
    expect(result.current.commits).toHaveLength(1);
  });

  it('上下文失败**不拖垮详情**：正文仍在，两段退成空数组', async () => {
    gitApi.listPrFiles.mockRejectedValue('files boom');
    gitApi.listPrCommits.mockRejectedValue('commits boom');

    const { result } = renderHook(() => usePrDetail('p1', 128));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(result.current.info).not.toBeNull();
    // 正文（必需的那条）照常可用 —— 一次统计失败不该把整块详情变成错误页。
    expect(result.current.info?.body).toBe('正文');
    expect(result.current.error).toBeNull();
    expect(result.current.files).toEqual([]);
    expect(result.current.commits).toEqual([]);
  });
});
