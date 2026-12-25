/**
 * `BranchStatusBarWidget` 的 ahead/behind 读取 —— **键必须是Workspace身份**。
 *
 * 回归（P1-2 读侧）：本组件曾读 `aheadBehind[projectId]`，而键空间里从来没有这个键
 * （写入侧用的是 `{source}:{connectionId}:{projectId}`，且三个写入点的 connectionId 约定
 * 各不相同：`distro` / `${host}:${port}` / `host`）⇒ 状态栏的 ↑N/↓N 恒空。
 *
 * 现在读写两侧共用 `WorkspaceSession.of(projectId, (worktreePath) ?? null).key`：主仓与 linked worktree 各显示
 * **自己那个单元**的待推送数 —— 这正是 ahead/behind 作为 per 工作树 事实的落地点。
 */
import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGitStore } from '@/shared/store/gitStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { createAppProviderWrapper } from '@/testing/AppProviderTestUtils';
import { flushMicrotasks } from '@/testing/async';

import BranchStatusBarWidget from '../BranchStatusBarWidget';

const ACTIONS = {
  onNewBranch: vi.fn(),
  onNewWorktree: vi.fn(),
  onCheckoutBranch: vi.fn(),
};

/** 只铺该组件读取的状态：activeProject（含 git_info）+ 激活单元。 */
function seed(projectId: string, activeCheckoutPath: string | null) {
  useProjectStore.setState({
    activeProjectId: projectId,
    activeProject: {
      id: projectId,
      git_info: {
        current_branch: 'main',
        branches: [],
        worktrees: [],
        git_provider: '',
      },
    } as never,
  });
  useWorkspaceStore.setState({
    byProject: activeCheckoutPath
      ? {
          [projectId]: {
            activePath: activeCheckoutPath,
            activeBranch: 'feature/x',
            opened: [],
          },
        }
      : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.setState({ activeProject: null, activeProjectId: null });
  useWorkspaceStore.setState({ byProject: {} });
  useGitStore.setState({ aheadBehind: {} });
});

describe('BranchStatusBarWidget — ahead/behind 按Workspace读取', () => {
  it('主仓单元：显示该单元键下的 ↑N/↓N', () => {
    seed('p1', null);
    useGitStore.setState({
      aheadBehind: { [WorkspaceSession.of('p1', null).key]: { ahead: 2, behind: 1 } },
    });

    render(<BranchStatusBarWidget {...ACTIONS} />);

    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('worktree 单元：显示**该 worktree** 的数字，主仓的数字不得串过来', () => {
    seed('p1', '/repo-wt');
    useGitStore.setState({
      aheadBehind: {
        [WorkspaceSession.of('p1', null).key]: { ahead: 7, behind: 0 },
        [WorkspaceSession.of('p1', '/repo-wt').key]: { ahead: 5, behind: 0 },
      },
    });

    render(<BranchStatusBarWidget {...ACTIONS} />);

    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.queryByText('7')).not.toBeInTheDocument();
  });

  it('键不是 projectId：只有项目维度的旧键时不得显示（键空间里没有这个键）', () => {
    seed('p1', null);
    useGitStore.setState({
      aheadBehind: { 'local:p1': { ahead: 4, behind: 0 }, p1: { ahead: 4, behind: 0 } } as never,
    });

    render(<BranchStatusBarWidget {...ACTIONS} />);

    expect(screen.queryByText('4')).not.toBeInTheDocument();
  });

  it('ahead/behind 缺失（未知）时不渲染数字，也不报错', () => {
    seed('p1', null);

    render(<BranchStatusBarWidget {...ACTIONS} />);

    expect(screen.getByTitle('Current branch: main')).toBeInTheDocument();
  });
});

describe('BranchStatusBarWidget — 分支菜单（状态栏宿主：无 Pull/Push）', () => {
  function seedWithBranches() {
    useProjectStore.setState({
      activeProjectId: 'p1',
      activeProject: {
        id: 'p1',
        git_info: {
          current_branch: 'main',
          branches: [
            { kind: 'local', name: 'main' },
            { kind: 'local', name: 'dev' },
          ],
          worktrees: [],
          git_provider: '',
        },
      } as never,
    });
    useWorkspaceStore.setState({ byProject: {} });
  }

  it('handlers 在场但无 pull/push 回调时，Pull/Push 禁用、Merge 可用', async () => {
    seedWithBranches();
    const handlers = {
      submitNewBranchFrom: vi.fn().mockResolvedValue(true),
      submitRename: vi.fn().mockResolvedValue(true),
      submitDelete: vi.fn().mockResolvedValue('ok' as const),
      submitCheckoutInNewWorktree: vi.fn().mockResolvedValue(true),
      onMergeBranch: vi.fn(),
      onRebaseBranch: vi.fn(),
    };
    render(
      <BranchStatusBarWidget
        {...ACTIONS}
        handlers={handlers}
        menuActions={{
          onMergeBranch: handlers.onMergeBranch,
          onRebaseBranch: handlers.onRebaseBranch,
        }}
      />,
      { wrapper: createAppProviderWrapper() },
    );
    fireEvent.click(screen.getByTitle('Current branch: main'));
    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.contextMenu(screen.getByText('dev'));
    const disabled = (await screen.findAllByRole('menuitem'))
      .filter((item) => item.getAttribute('aria-disabled') === 'true')
      .map((item) => item.textContent);
    expect(disabled).toContain('Pull');
    expect(disabled).toContain('Push');
    expect(disabled).not.toContain('Merge into Current Branch');
  });
});
