import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useConnectionStore } from '@/shared/store/connectionStore';
import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project } from '@/shared/types';
import { needsRemoteAuthOf, remoteEntryOf } from '@/shared/utils/remoteProject';

import { useRemoteProjectSession } from '../useRemoteProjectSession';

function makeRemoteProject(id = 'p1', host = 'h1'): Project {
  return {
    id,
    name: 'P',
    path: '/p',
    environment: { type: 'Remote', host, port: 22, username: 'u', auth: { type: 'password' } },
  } as unknown as Project;
}

function makeParams(overrides: Partial<Parameters<typeof useRemoteProjectSession>[0]> = {}) {
  return {
    activeProject: null,
    remoteAuthStore: new Map<string, AuthMethod>(),
    activeRemoteCheckoutPath: null,
    setRemoteOpenSessions: vi.fn(),
    setPendingAuthEntry: vi.fn(),
    ...overrides,
  };
}

const ENTRY = { id: 'r1', host: 'h1', port: 22, username: 'u' };

/**
 * hook 的契约只剩「装配 `remoteProjectProp` + 两个动作」—— 鉴权判据搬到
 * `shared/utils/remoteProject`（纯函数，判据用例在同一文件尾部的独立 describe）。
 */
describe('useRemoteProjectSession', () => {
  beforeEach(() => {
    useConnectionStore.setState({ remoteEntries: [] });
    useProjectStore.setState({ activeProject: null });
  });

  it('returns no remote prop for a non-remote project', () => {
    const activeProject = { id: 'p1', environment: { type: 'Local' } } as unknown as Project;
    const { result } = renderHook(() => useRemoteProjectSession(makeParams({ activeProject })));
    expect(result.current.remoteProjectProp).toBeNull();
  });

  it('returns no prop when the remote entry lacks credentials', () => {
    useConnectionStore.setState({ remoteEntries: [ENTRY] as never });
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ activeProject: makeRemoteProject() })),
    );
    expect(result.current.remoteProjectProp).toBeNull();
  });

  it('builds remoteProjectProp when credentials exist', () => {
    useConnectionStore.setState({ remoteEntries: [ENTRY] as never });
    const auth: AuthMethod = { Password: 's' };
    const { result } = renderHook(() =>
      useRemoteProjectSession(
        makeParams({
          activeProject: makeRemoteProject(),
          remoteAuthStore: new Map([['r1', auth]]),
        }),
      ),
    );
    expect(result.current.remoteProjectProp).toMatchObject({
      entryId: 'r1',
      projectId: 'p1',
      projectName: 'P',
      host: 'h1',
      port: 22,
      username: 'u',
      auth,
    });
  });

  it('订阅 entries：条目后到时 prop 会补上（不是 getState 快照）', () => {
    const auth: AuthMethod = { Password: 's' };
    const { result } = renderHook(() =>
      useRemoteProjectSession(
        makeParams({
          activeProject: makeRemoteProject(),
          remoteAuthStore: new Map([['r1', auth]]),
        }),
      ),
    );
    expect(result.current.remoteProjectProp).toBeNull();

    act(() => useConnectionStore.setState({ remoteEntries: [ENTRY] as never }));

    expect(result.current.remoteProjectProp).toMatchObject({ entryId: 'r1' });
  });

  it('handleEnterCredentials opens pending auth for the matching entry', () => {
    useConnectionStore.setState({ remoteEntries: [ENTRY] as never });
    useProjectStore.setState({ activeProject: makeRemoteProject() });
    const setPendingAuthEntry = vi.fn();
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ setPendingAuthEntry })),
    );
    act(() => result.current.handleEnterCredentials());
    expect(setPendingAuthEntry).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }));
  });

  it('onRemoteSessionReady adds the pid to open sessions', () => {
    const setRemoteOpenSessions = vi.fn((updater) => updater(new Set(['a'])));
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ setRemoteOpenSessions })),
    );
    act(() => result.current.onRemoteSessionReady('pid-9'));
    expect(setRemoteOpenSessions).toHaveBeenCalled();
    const updater = setRemoteOpenSessions.mock.calls[0][0];
    expect([...updater(new Set(['a']))]).toEqual(['a', 'pid-9']);
  });
});

/**
 * 纯判据住在 `shared/utils/remoteProject`（不再是 hook 模块的导出）。
 * 放在同一文件尾部：与上面的 hook 共享同一批夹具，拆开会把 `ENTRY` /
 * `makeRemoteProject` 复制两份。
 */
describe('remoteProject 纯判据', () => {
  it('remoteEntryOf：非远程项目 / 无匹配 host 都返回 null', () => {
    expect(remoteEntryOf(null, [ENTRY])).toBeNull();
    expect(
      remoteEntryOf({ environment: { type: 'Local' } } as unknown as Project, [ENTRY]),
    ).toBeNull();
    expect(remoteEntryOf(makeRemoteProject('p1', 'h1'), [ENTRY])).toMatchObject({ id: 'r1' });
    expect(remoteEntryOf(makeRemoteProject('p1', 'other'), [ENTRY])).toBeNull();
  });

  it('needsRemoteAuthOf：有 entry 且无凭据才 true', () => {
    const project = makeRemoteProject();
    expect(needsRemoteAuthOf(project, [ENTRY], new Map())).toBe(true);
    expect(needsRemoteAuthOf(project, [], new Map())).toBe(false);
    expect(needsRemoteAuthOf(project, [ENTRY], new Map([['r1', { Password: 's' }]]))).toBe(false);
    expect(needsRemoteAuthOf(null, [ENTRY], new Map())).toBe(false);
  });
});
