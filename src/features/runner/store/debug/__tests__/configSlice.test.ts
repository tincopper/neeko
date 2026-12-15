// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';
import { resetUiState, uiBottomPanelOwner } from '@/testing/uiState';

import type * as DebugApi from '../../../api/debugApi';
import { useDebugStore } from '../../debugStore';

const dapListConfigs = vi.hoisted(() => vi.fn());
const dapListSessions = vi.hoisted(() => vi.fn());
const dapSaveConfigs = vi.hoisted(() => vi.fn());
const dapDiscoverEntries = vi.hoisted(() => vi.fn());
const dapGetSession = vi.hoisted(() => vi.fn());
const dapGetBreakpoints = vi.hoisted(() => vi.fn());
const dapGetBreakpointsMuted = vi.hoisted(() => vi.fn());

vi.mock('../../../api/debugApi', async (importOriginal) => ({
  ...(await importOriginal<typeof DebugApi>()),
  dapListConfigs,
  dapListSessions,
  dapSaveConfigs,
  dapDiscoverEntries,
  dapGetSession,
  dapGetBreakpoints,
  dapGetBreakpointsMuted,
}));

const WORKTREE = '/home/u/.neeko/worktrees/fix-1';

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ byProject: {} });
  useDebugStore.setState({ sessionsById: {}, selectedSessionIdByProject: {} });
  resetUiState('p1' as ProjectId);
  dapListConfigs.mockResolvedValue([]);
  dapListSessions.mockResolvedValue([]);
  dapGetSession.mockResolvedValue(null);
  dapGetBreakpoints.mockResolvedValue([]);
  dapGetBreakpointsMuted.mockResolvedValue(false);
  dapDiscoverEntries.mockResolvedValue([]);
});

describe('configSlice 启动配置 / 入口点按执行单元根读写', () => {
  it('激活 worktree → list / discover / save 的 worktreePath 均带该根', async () => {
    useWorkspaceStore.getState().setActiveWorkspace('p1', WORKTREE);

    await useDebugStore.getState().loadConfigs('p1');
    expect(dapListConfigs).toHaveBeenCalledWith('p1', WORKTREE);

    await useDebugStore.getState().loadEntries('p1');
    expect(dapDiscoverEntries).toHaveBeenCalledWith('p1', WORKTREE);

    await useDebugStore.getState().saveConfigs('p1', []);
    expect(dapSaveConfigs).toHaveBeenCalledWith('p1', WORKTREE, []);
  });

  it('无激活 worktree → null（主仓单元，后端收敛成项目根）', async () => {
    await useDebugStore.getState().loadConfigs('p1');
    expect(dapListConfigs).toHaveBeenCalledWith('p1', null);
  });
});

/**
 * 症状 2 的另一条回放路径：项目切换时的会话回填。
 *
 * `DebugRunButton` 在 `projectId` 变化时调用 `loadConfigs` 把后端遗留会话回填进前端；
 * 这是**回放既有数据**，不是「用户刚发起调试」。若它走 `beginFlow`，就会解除用户手动关闭
 * 面板时写下的否决位，切回旧项目时 debug 面板自动弹回来。
 */
describe('loadConfigs — 会话回填尊重用户否决位', () => {
  const session = {
    sessionId: 's1',
    projectId: 'p1',
    projectPath: '/proj',
    configName: 'main',
    status: 'running',
  };

  it('should_not_reopen_user_closed_panel_on_session_hydration', async () => {
    dapListSessions.mockResolvedValue([session]);
    // 用户手动关闭 debug 面板 ⇒ 写否决位（bottomPanelLocked = true）
    useBottomPanelStore.getState().togglePanel('p1' as ProjectId, 'debug');
    useBottomPanelStore.getState().closePanel('p1' as ProjectId, 'debug');
    expect(uiBottomPanelOwner('p1' as ProjectId)).toBeNull();

    await useDebugStore.getState().loadConfigs('p1');

    // 回填会话成功，但不得重开用户已关闭的面板（撤销修复时这里变红）
    expect(useDebugStore.getState().sessionsById.s1).toBeTruthy();
    expect(uiBottomPanelOwner('p1' as ProjectId)).toBeNull();
  });

  it('should_open_panel_on_session_hydration_when_never_closed', async () => {
    dapListSessions.mockResolvedValue([session]);

    await useDebugStore.getState().loadConfigs('p1');

    expect(uiBottomPanelOwner('p1' as ProjectId)).toBe('debug');
  });
});
