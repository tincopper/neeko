/**
 * `useGitlabMrs`：GitLab MR 的可用性 + 列表。
 *
 * 只 mock **api 层**（`features/git/api/gitApi` + `features/git` 的探测函数）：`glab`
 * 探测与 `list_prs` 都是外部进程调用，在这一层替换即可。
 *
 * 钉住的四条（每条的反面都是一类真实坏行为）：
 * 1. **不是 GitLab 仓库 ⇒ 不发请求**（`list_prs` 按 remote 路由，请求会拿到 GitHub 的 PR）；
 * 2. `glab` 不可用 ⇒ 不请求；
 * 3. 同一 Workspace 重复挂载只拉一次；
 * 4. 失败保留同槽旧列表（一次抖动不该清空看板）。
 *
 * 不可用**原因文案**不在这里钉：它是呈现，且 Tasks 内容区已不再展示（见
 * `.trellis/spec/frontend/component-guidelines.md` 判据六）。本 hook 的契约是**门控**
 * （`availability` + 发不发请求），测试就钉这两件。
 */
import { renderHook, act } from '@testing-library/react';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gitApi = vi.hoisted(() => ({ listPrs: vi.fn() }));
const probe = vi.hoisted(() => ({ probeGlabCli: vi.fn() }));

vi.mock('@/features/git/api/gitApi', () => gitApi);
vi.mock('@/features/git', async (importOriginal) => ({
  // 只替换探测函数与文案常量：`GlabProbe` 是类型（编译期擦除），无需 mock。
  ...(await importOriginal<typeof import('@/features/git')>()),
  probeGlabCli: probe.probeGlabCli,
}));

import { VisibilityScope } from '@/shared/contexts';
import type { PRListItem } from '@/shared/types/git';
import { flushMicrotasks } from '@/testing/async';

import { useGitlabMrs } from '../useGitlabMrs';

function mr(overrides: Partial<PRListItem> = {}): PRListItem {
  return {
    number: 42,
    title: 'Add GitLab provider',
    state: 'OPEN',
    author: 'tincopper',
    headRefName: 'feat/gitlab',
    baseRefName: 'main',
    createdAt: '2026-11-26T10:00:00Z',
    isCrossRepository: false,
    headRepositoryOwner: 'tincopper',
    labels: [],
    assignees: [],
    ...overrides,
  };
}

function wrapper({ children }: { children: React.ReactNode }) {
  return createElement(VisibilityScope, { visible: true }, children);
}

async function mount(isGitlabWorkspace = true, projectId: string | null = 'p1') {
  const rendered = renderHook(() => useGitlabMrs(projectId, 'neeko', isGitlabWorkspace), {
    wrapper,
  });
  if (projectId !== null) {
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.availability).not.toBe('checking');
  }
  return rendered;
}

beforeEach(() => {
  gitApi.listPrs.mockReset();
  probe.probeGlabCli.mockReset();
  gitApi.listPrs.mockResolvedValue([mr()]);
  probe.probeGlabCli.mockResolvedValue({ status: 'ready', reason: null });
});

describe('useGitlabMrs', () => {
  it('GitLab 仓库 + glab ready ⇒ 拉一次并映射成 gitlab 来源', async () => {
    const rendered = await mount();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.items).toHaveLength(1);
    expect(gitApi.listPrs).toHaveBeenCalledTimes(1);
    expect(rendered.result.current.items[0].source).toBe('gitlab');
    expect(rendered.result.current.items[0].id).toBe('gitlab:mr:42');
  });

  it('不是 GitLab 仓库 ⇒ 不发请求（availability 仍为 ready：仓库形态不是错误）', async () => {
    const rendered = await mount(false);

    expect(rendered.result.current.availability).toBe('ready');
    expect(gitApi.listPrs).not.toHaveBeenCalled();
    expect(rendered.result.current.items).toEqual([]);
  });

  it('glab 不可用 ⇒ 不请求', async () => {
    probe.probeGlabCli.mockResolvedValue({
      status: 'blocked',
      reason: 'GitLab CLI (glab) is not installed',
    });

    const rendered = await mount();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.availability).toBe('blocked');
    expect(gitApi.listPrs).not.toHaveBeenCalled();
  });

  it('没有激活项目 ⇒ blocked，且不探测、不请求', async () => {
    const rendered = await mount(true, null);

    expect(rendered.result.current.availability).toBe('blocked');
    expect(probe.probeGlabCli).not.toHaveBeenCalled();
    expect(gitApi.listPrs).not.toHaveBeenCalled();
  });

  it('同一 Workspace 重复渲染只拉一次（去重不靠渲染次数）', async () => {
    const rendered = await mount();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.items).toHaveLength(1);
    rendered.rerender();
    rendered.rerender();

    expect(gitApi.listPrs).toHaveBeenCalledTimes(1);
  });

  it('失败保留同槽旧列表，并把原因挂到 error', async () => {
    const rendered = await mount();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.items).toHaveLength(1);

    gitApi.listPrs.mockRejectedValueOnce('network down');
    rendered.result.current.refresh();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(rendered.result.current.error).toContain('network down');
    // 一次抖动不该清空看板：旧列表仍在。
    expect(rendered.result.current.items).toHaveLength(1);
  });
});
