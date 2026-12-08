import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectStore } from '@/shared/store/projectStore';
import type { AuthMethod, Project } from '@/shared/types';
import { needsRemoteAuthOf, remoteAuthOf, remoteTargetOf } from '@/shared/utils/remoteProject';

import { useRemoteProjectSession } from '../useRemoteProjectSession';

function makeRemoteProject(id = 'p1', host = 'h1', auth: AuthMethod = { Password: 'x' }): Project {
  return {
    id,
    name: 'P',
    path: '/p',
    environment: { type: 'Remote', host, port: 22, username: 'u', auth },
  } as unknown as Project;
}

function makeParams(overrides: Partial<Parameters<typeof useRemoteProjectSession>[0]> = {}) {
  return {
    activeProject: null,
    activeRemoteCheckoutPath: null,
    setRemoteOpenSessions: vi.fn(),
    onRequestRemoteAuth: vi.fn(),
    ...overrides,
  };
}

// 连接身份 = host:port:username（与 groupProjects 的分组键同一实现）
const CONNECTION_KEY = 'h1:22:u';

describe('useRemoteProjectSession', () => {
  beforeEach(() => {
    useProjectStore.setState({ activeProject: null });
  });

  it('returns no remote prop for a non-remote project', () => {
    const activeProject = { id: 'p1', environment: { type: 'Local' } } as unknown as Project;
    const { result } = renderHook(() => useRemoteProjectSession(makeParams({ activeProject })));
    expect(result.current.remoteProjectProp).toBeNull();
  });

  it('returns no prop when credentials are unset (Unset = 尚未提供)', () => {
    const project = makeRemoteProject('p1', 'h1', 'Unset');
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ activeProject: project })),
    );
    expect(result.current.remoteProjectProp).toBeNull();
  });

  it('凭据只取自 environment.auth（没有任何条目/副本可依赖）', () => {
    const project = makeRemoteProject('p1', 'h1', { Password: 'remembered' });
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ activeProject: project })),
    );
    expect(result.current.remoteProjectProp).toMatchObject({
      host: 'h1',
      port: 22,
      username: 'u',
      auth: { Password: 'remembered' },
    });
  });

  it('builds remoteProjectProp with the connection identity as entryId', () => {
    const auth: AuthMethod = { Password: 's' };
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ activeProject: makeRemoteProject('p1', 'h1', auth) })),
    );
    expect(result.current.remoteProjectProp).toMatchObject({
      entryId: CONNECTION_KEY,
      projectId: 'p1',
      projectName: 'P',
      host: 'h1',
      port: 22,
      username: 'u',
      auth,
    });
  });

  it('handleEnterCredentials 直接走 onRequestRemoteAuth（不再写 store 的 pending 字段）', () => {
    const onRequestRemoteAuth = vi.fn();
    const { result } = renderHook(() =>
      useRemoteProjectSession(makeParams({ onRequestRemoteAuth })),
    );
    act(() => result.current.handleEnterCredentials());
    expect(onRequestRemoteAuth).toHaveBeenCalledTimes(1);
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
 * 纯判据住在 `shared/utils/remoteProject`。
 * 放在同一文件尾部：与上面的 hook 共享同一批夹具。
 */
describe('remoteProject 纯判据', () => {
  it('remoteAuthOf：非远程 / Unset 都返回 null', () => {
    expect(remoteAuthOf(null)).toBeNull();
    expect(remoteAuthOf({ environment: { type: 'Local' } } as unknown as Project)).toBeNull();
    expect(remoteAuthOf(makeRemoteProject('p1', 'h1', 'Unset'))).toBeNull();
    expect(remoteAuthOf(makeRemoteProject('p1', 'h1', { Password: 'x' }))).toEqual({
      Password: 'x',
    });
  });

  it('remoteTargetOf：只给建连三元组，不需要凭据', () => {
    expect(remoteTargetOf(makeRemoteProject('p1', 'h1', 'Unset'))).toEqual({
      host: 'h1',
      port: 22,
      username: 'u',
    });
    expect(remoteTargetOf({ environment: { type: 'Local' } } as unknown as Project)).toBeNull();
    expect(remoteTargetOf(null)).toBeNull();
  });

  it('needsRemoteAuthOf：单参数，远程 ∧ Unset 才 true', () => {
    expect(needsRemoteAuthOf(makeRemoteProject('p1', 'h1', 'Unset'))).toBe(true);
    expect(needsRemoteAuthOf(makeRemoteProject('p1', 'h1', { Password: 'x' }))).toBe(false);
    expect(needsRemoteAuthOf({ environment: { type: 'Local' } } as unknown as Project)).toBe(false);
    expect(needsRemoteAuthOf(null)).toBe(false);
  });
});
