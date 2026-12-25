/**
 * `useGitBlameEditor` 装配契约：路径解析、门控、语义刷新、陈旧响应屏障。
 *
 * 门控（dirty / externallyModified）由组合根合成，本 hook 只忠实执行 `enabled` ——
 * 因此这里断言的是「enabled=false 不拉取、in-flight 不落地」，而不是重算判据。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GIT_CHANGED_EVENT } from '@/shared/events';
import type { GitBlameLine } from '@/shared/types/git';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { deferred, flushMicrotasks } from '@/testing/async';

import { createGitBlameExtensions, gitBlameField } from '../../git-blame';
import { GIT_REFRESH_DEBOUNCE_MS } from '../../utils/trailingDebounce';
import { useGitBlameEditor } from '../useGitBlameEditor';

const mocks = vi.hoisted(() => ({
  getFileBlame: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  unlistens: [] as Array<() => void>,
}));

vi.mock('@/features/git/api/gitApi', () => ({
  getFileBlame: mocks.getFileBlame,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((name: string, cb: (event: { payload: unknown }) => void) => {
    mocks.listeners.set(name, cb);
    const unlisten = () => {
      mocks.listeners.delete(name);
    };
    mocks.unlistens.push(unlisten);
    return Promise.resolve(unlisten);
  }),
  emit: vi.fn(() => Promise.resolve()),
}));

const PROJECT_ID = 'p1';
const PROJECT_ROOT = '/repo';
const FILE_PATH = '/repo/src/a.ts';
const WORKTREE = null;
const MAIN_KEY = WorkspaceSession.of(PROJECT_ID, WORKTREE ?? null).key;
const OTHER_KEY = WorkspaceSession.of('p2', null).key;

function row(overrides: Partial<GitBlameLine> = {}): GitBlameLine {
  return {
    line: 1,
    commit_hash: 'a'.repeat(40),
    short_hash: 'aaaaaaa',
    author: 'Alice',
    author_email: 'alice@example.com',
    author_time: '2026-12-13T09:00:00Z',
    subject: 'first commit',
    ...overrides,
  };
}

function makeView() {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({
      doc: 'one\ntwo\nthree',
      extensions: createGitBlameExtensions(true),
    }),
    parent,
  });
}

function mount(params: {
  enabled?: boolean;
  epoch?: number;
  view?: EditorView | null;
  filePath?: string;
  isActive?: boolean;
}) {
  const ref = { current: params.view ?? null } as { current: EditorView | null };
  const hook = renderHook(
    (props: { enabled: boolean; epoch: number }) =>
      useGitBlameEditor({
        enabled: props.enabled,
        projectId: PROJECT_ID,
        filePath: params.filePath ?? FILE_PATH,
        projectRoot: PROJECT_ROOT,
        worktreePath: WORKTREE,
        editorViewRef: ref,
        editorViewEpoch: props.epoch,
        isActive: params.isActive ?? true,
      }),
    { initialProps: { enabled: params.enabled ?? true, epoch: params.epoch ?? 1 } },
  );
  return { ...hook, ref };
}

describe('useGitBlameEditor', () => {
  const views: EditorView[] = [];

  beforeEach(() => {
    mocks.getFileBlame.mockReset();
    mocks.listeners.clear();
    mocks.unlistens.length = 0;
  });

  function openView() {
    const view = makeView();
    views.push(view);
    return view;
  }

  it('should_fetch_workspace_relative_path_and_dispatch_rows', async () => {
    const rows = [row()];
    mocks.getFileBlame.mockResolvedValue(rows);
    const view = openView();

    mount({ view });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.getFileBlame).toHaveBeenCalledTimes(1);
    expect(mocks.getFileBlame).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: PROJECT_ID, worktreePath: null }),
      'src/a.ts',
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(view.state.field(gitBlameField)).toEqual(rows);
    view.destroy();
  });

  it('should_not_fetch_before_the_view_exists', async () => {
    mount({ view: null, epoch: 0 });

    await flushMicrotasks();
    expect(mocks.getFileBlame).not.toHaveBeenCalled();
  });

  it('should_fetch_after_the_view_mounts', async () => {
    mocks.getFileBlame.mockResolvedValue([row()]);
    const view = openView();
    const { rerender, ref } = mount({ view: null, epoch: 0 });

    ref.current = view;
    rerender({ enabled: true, epoch: 1 });

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.getFileBlame).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('should_not_fetch_when_disabled_and_return_no_extensions', async () => {
    const view = openView();
    const { result } = mount({ view, enabled: false });

    await flushMicrotasks();
    expect(mocks.getFileBlame).not.toHaveBeenCalled();
    expect(result.current).toEqual([]);
    view.destroy();
  });

  it('should_expose_extensions_when_enabled', () => {
    const view = openView();
    mocks.getFileBlame.mockResolvedValue([]);
    const { result } = mount({ view });

    expect(result.current.length).toBeGreaterThan(0);
    view.destroy();
  });

  it('should_drop_in_flight_response_after_gate_closes', async () => {
    const pending = deferred<GitBlameLine[]>();
    mocks.getFileBlame.mockReturnValue(pending.promise);
    const view = openView();
    const { rerender } = mount({ view });

    // 拉取在途时用户输入 ⇒ 组合根关掉门控。
    rerender({ enabled: false, epoch: 1 });
    pending.resolve([row()]);
    await flushMicrotasks();

    expect(view.state.field(gitBlameField)).toEqual([]);
    view.destroy();
  });

  it('should_clear_rows_when_the_query_fails', async () => {
    vi.useFakeTimers();
    const view = openView();
    mocks.getFileBlame.mockResolvedValueOnce([row()]);
    mount({ view });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(view.state.field(gitBlameField)).toHaveLength(1);

    mocks.getFileBlame.mockRejectedValueOnce(new Error('not a git repo'));
    mocks.listeners.get(GIT_CHANGED_EVENT)?.({ payload: { workspace_key: MAIN_KEY } });

    // git-changed 刷新走 300ms trailing debounce：推进假时钟到它落地。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(view.state.field(gitBlameField)).toEqual([]);
    view.destroy();
  });

  it('should_refetch_on_git_changed_for_the_same_workspace_only', async () => {
    vi.useFakeTimers();
    mocks.getFileBlame.mockResolvedValue([row()]);
    const view = openView();
    mount({ view });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.getFileBlame).toHaveBeenCalledTimes(1);

    mocks.listeners.get(GIT_CHANGED_EVENT)?.({ payload: { workspace_key: OTHER_KEY } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(mocks.getFileBlame).toHaveBeenCalledTimes(1);

    mocks.listeners.get(GIT_CHANGED_EVENT)?.({ payload: { workspace_key: MAIN_KEY } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(mocks.getFileBlame).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  it('should_skip_files_outside_the_workspace_root', async () => {
    const view = openView();
    mount({ view, filePath: '/elsewhere/b.ts' });

    await flushMicrotasks();
    expect(mocks.getFileBlame).not.toHaveBeenCalled();
    view.destroy();
  });

  it('should_unlisten_on_unmount', async () => {
    mocks.getFileBlame.mockResolvedValue([]);
    const view = openView();
    const { unmount } = mount({ view });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.listeners.get(GIT_CHANGED_EVENT)).toBeTruthy();

    unmount();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.listeners.get(GIT_CHANGED_EVENT)).toBeUndefined();
    view.destroy();
  });
  it('git-changed 高频爆发 → 静默窗后只重拉一次（T3 防抖）', async () => {
    vi.useFakeTimers();
    try {
      mocks.getFileBlame.mockResolvedValue([row()]);
      const view = openView();
      mount({ view });
      await flushMicrotasks();
      expect(mocks.getFileBlame).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 5; i++) {
        mocks.listeners.get(GIT_CHANGED_EVENT)?.({ payload: { workspace_key: MAIN_KEY } });
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(mocks.getFileBlame).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(GIT_REFRESH_DEBOUNCE_MS);
      expect(mocks.getFileBlame).toHaveBeenCalledTimes(2);
      view.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('隐藏 tab（isActive=false）不拉 blame、不响应 git-changed（T3 可见性门）', async () => {
    mocks.getFileBlame.mockResolvedValue([row()]);
    const view = openView();
    mount({ view, isActive: false });

    await flushMicrotasks();
    expect(mocks.getFileBlame).not.toHaveBeenCalled();
    expect(mocks.listeners.has(GIT_CHANGED_EVENT)).toBe(false);

    mocks.listeners.get(GIT_CHANGED_EVENT)?.({ payload: { workspace_key: MAIN_KEY } });
    await flushMicrotasks();
    expect(mocks.getFileBlame).not.toHaveBeenCalled();
    view.destroy();
  });
});
