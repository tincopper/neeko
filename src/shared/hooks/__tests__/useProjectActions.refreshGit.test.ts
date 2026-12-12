/**
 * `refreshGit` 对「不是 git 仓库」的处理。
 *
 * 后端用 `Ok(None)` 表达这个答案（`get_git_info` 返回 `Option<GitInfo>`）。前端必须把它
 * 当答案而不是异常：**不记 `console.error`、不写 `git_info`**。
 *
 * 事故形态：`Ok(None)` 曾经被编码成 `Err(AppError::Unknown("not a git repository"))`，
 * 于是「给一个非 git 的远程目录添加项目」必然在控制台留下一条
 * `[Error] [SSH] Failed to refresh git info: Unknown error: not a git repository`
 * —— 用户以为出了故障，实际只是那个目录不是仓库。
 */
import { renderHook, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProjectActions } from '@/shared/hooks/useProjectActions';
import { useProjectStore } from '@/shared/store/projectStore';
import type { AppConfig, Project } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

vi.mock('@/features/terminal/components/terminalCache', () => ({
  destroyTerminalsForProject: vi.fn(),
  refreshTerminalForSession: vi.fn(),
}));

vi.mock('@/features/terminal', () => ({
  switchAgentInTerminal: vi.fn().mockResolvedValue(undefined),
}));

const CONFIG = {} as AppConfig;

function remoteProject(): Project {
  return {
    id: 'p1' as ProjectId,
    name: 'worker',
    path: '/srv/worker',
    environment: {
      type: 'Remote',
      host: 'box.example.com',
      port: 22,
      username: 'dev',
      auth: { KeyFile: '/home/dev/.ssh/id_ed25519' },
    },
    git_info: null,
  } as unknown as Project;
}

function renderActions() {
  return renderHook(() =>
    useProjectActions({
      environment: 'remote',
      config: CONFIG,
      showToast: vi.fn(),
      saveSession: vi.fn().mockResolvedValue(undefined),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  const project = remoteProject();
  useProjectStore.setState({
    projects: [project],
    activeProjectId: project.id,
    activeProject: project,
  });
});

describe('useProjectActions · refreshGit', () => {
  it('后端答「不是 git 仓库」（null）时不记错误、不写 git_info', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    invokeMock.mockResolvedValue(null);

    const { result } = renderActions();
    await act(async () => {
      await result.current.handleRefreshGit('box.example.com:22:dev', 'p1' as ProjectId);
    });

    expect(invokeMock).toHaveBeenCalledWith('get_git_info', expect.anything());
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Failed to refresh git info'),
      expect.anything(),
    );
    expect(useProjectStore.getState().projects[0].git_info).toBeNull();
    errorSpy.mockRestore();
  });

  it('查询真的失败（reject）时仍然记错误，且不写 git_info', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    invokeMock.mockRejectedValue(new Error('connection reset'));

    const { result } = renderActions();
    await act(async () => {
      await result.current.handleRefreshGit('box.example.com:22:dev', 'p1' as ProjectId);
    });

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to refresh git info'),
      expect.anything(),
    );
    expect(useProjectStore.getState().projects[0].git_info).toBeNull();
    errorSpy.mockRestore();
  });

  it('拿到仓库信息时写进唯一投影 projectStore.projects', async () => {
    const gitInfo = {
      current_branch: 'master',
      branches: [{ kind: 'local', name: 'master' }],
      worktrees: [],
      git_provider: 'Unknown',
    };
    invokeMock.mockResolvedValue(gitInfo);

    const { result } = renderActions();
    await act(async () => {
      await result.current.handleRefreshGit('box.example.com:22:dev', 'p1' as ProjectId);
    });

    expect(useProjectStore.getState().projects[0].git_info).toEqual(gitInfo);
    expect(useProjectStore.getState().activeProject?.git_info).toEqual(gitInfo);
  });
});
