import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';

const api = vi.hoisted(() => ({
  removeWorktree: vi.fn(),
  renameWorktree: vi.fn(),
  isWorktreeDirty: vi.fn(),
  deleteUnitSessions: vi.fn(),
  moveUnit: vi.fn(),
}));

vi.mock('@/features/git/api/gitApi', () => ({
  removeWorktree: api.removeWorktree,
  renameWorktree: api.renameWorktree,
  isWorktreeDirty: api.isWorktreeDirty,
}));

// 只堵门面那一层的会话拆除入口：其余真实导出保留（门面里还有 `UnitSessionList` 等）。
vi.mock('@/features/live-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/live-sessions')>()),
  deleteUnitSessions: api.deleteUnitSessions,
  moveUnit: api.moveUnit,
}));

import { useConnectionWorktreeActions } from '../useConnectionWorktreeActions';

const PROJECT_ID = 'p1' as ProjectId;
const WT_PATH = '/home/u/wts/feature-x';

function renderActions() {
  return renderHook(() => useConnectionWorktreeActions(PROJECT_ID, '[WSL]')).result;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.removeWorktree.mockResolvedValue(undefined);
  api.renameWorktree.mockResolvedValue(undefined);
  api.isWorktreeDirty.mockResolvedValue(false);
  api.deleteUnitSessions.mockResolvedValue(1);
  // 默认：后端铸造的 canonical 与前端派生串同形（常见情形）；需要异形态的用例自己覆盖。
  api.moveUnit
    .mockReset()
    .mockImplementation((unit, path: string) =>
      Promise.resolve(WorkspaceSession.of(unit.projectId, path)),
    );
});

describe('useConnectionWorktreeActions — 删除 worktree（远端也有 live sessions）', () => {
  /**
   * 远端侧栏与本地侧栏走**同一条**拆除实现（`deleteUnitSessions`：关 tab 空间 → 后端拆条目），
   * 顺序也只有一处。这里钉住的是「拆会话先于删树」——反过来会让会话条目指向一个已不存在的
   * 路径，且用户再没有入口点回它们。
   */
  it('先拆该单元的会话，再删树', async () => {
    const result = renderActions();

    await act(async () => {
      await result.current.remove(WT_PATH);
    });

    expect(api.deleteUnitSessions).toHaveBeenCalledWith(
      WorkspaceSession.of(PROJECT_ID, WT_PATH ?? null),
    );
    expect(api.deleteUnitSessions).toHaveBeenCalledTimes(1);
    expect(api.removeWorktree).toHaveBeenCalledWith(PROJECT_ID, WT_PATH);
    expect(api.deleteUnitSessions.mock.invocationCallOrder[0]).toBeLessThan(
      api.removeWorktree.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  /**
   * 成员会话拒绝（`Conflict`）= 一条都没动 ⇒ **不得**继续删树，否则就是「树没了、会话还在」
   * 的反向孤儿。失败形式仍是既有的 `console.error`（行状态机的 `try/catch` 会吞 Promise，
   * 这里不上抛，与 `rename` 同一口径）。
   */
  it('会话拆除失败 ⇒ 不删树，错误按既有 console.error 形式上报', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    api.deleteUnitSessions.mockRejectedValue(
      new Error('This workspace still hosts team-member sessions.'),
    );

    const result = renderActions();
    await act(async () => {
      await result.current.remove(WT_PATH);
    });

    expect(api.removeWorktree).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith(
      '[WSL] Failed to remove worktree:',
      expect.objectContaining({ message: expect.stringContaining('team-member') }),
    );
    consoleError.mockRestore();
  });
});

describe('useConnectionWorktreeActions — 改名 worktree（会话跟着搬）', () => {
  /**
   * 改名后 agent 继续跑：会话必须**搬迁**而不得拆掉。顺序不变量与本地侧一样：
   * 先 `git worktree move`（树到位，新路径才能归一）→ 再让后端改指新地址。
   */
  it('先改名，再迁移会话', async () => {
    const result = renderActions();

    await act(async () => {
      await result.current.rename(WT_PATH, 'feature-y');
    });

    expect(api.renameWorktree).toHaveBeenCalledWith(PROJECT_ID, WT_PATH, '/home/u/wts/feature-y');
    expect(api.moveUnit).toHaveBeenCalledWith(
      WorkspaceSession.of(PROJECT_ID, WT_PATH ?? null),
      '/home/u/wts/feature-y',
    );
    expect(api.renameWorktree.mock.invocationCallOrder[0]).toBeLessThan(
      api.moveUnit.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it('改名不是销毁：不调 deleteUnitSessions', async () => {
    const result = renderActions();

    await act(async () => {
      await result.current.rename(WT_PATH, 'feature-y');
    });

    expect(api.deleteUnitSessions).not.toHaveBeenCalled();
  });

  /** 迁移失败仍然只按既有 `console.error` 形式上报（不上抛，由行状态机吞）。 */
  it('迁移失败 ⇒ console.error 上报，不抛出到调用方', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    api.moveUnit.mockRejectedValue(new Error('path is gone'));

    const result = renderActions();
    await act(async () => {
      await result.current.rename(WT_PATH, 'feature-y');
    });

    expect(consoleError).toHaveBeenCalledWith(
      '[WSL] Failed to rename worktree:',
      expect.objectContaining({ message: 'path is gone' }),
    );
    consoleError.mockRestore();
  });
});
