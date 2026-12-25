import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetTeamListStoreForTests,
  useTeamListStore,
} from '@/features/agent-team/store/teamListStore';
import { useGitStore } from '@/shared/store/gitStore';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { GitStatusSnapshot, Worktree } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';
import { createSessionView, createTeamList, createTeamSummary } from '@/testing/factories';
import { createProjectActionsWrapper } from '@/testing/ProjectActionsTestUtils';

// spy 必须经 vi.hoisted 创建：`vi.mock` 的 factory 会被提升到模块顶层语句之前执行，
// 直接引用外层 `const api` 会拿到 undefined —— 组件调用的就不是这里断言的那个函数。
const api = vi.hoisted(() => ({
  removeWorktree: vi.fn(),
  deleteBranch: vi.fn(),
  renameWorktree: vi.fn(),
  canonicalWorktreePath: vi.fn(),
  getWorkspaceStatus: vi.fn(),
  isWorktreeDirty: vi.fn(),
  closeTerminalSession: vi.fn(),
  deleteUnitSessions: vi.fn(),
  moveUnit: vi.fn(),
}));

vi.mock('@/features/git/api/gitApi', () => ({
  removeWorktree: api.removeWorktree,
  deleteBranch: api.deleteBranch,
  renameWorktree: api.renameWorktree,
  canonicalWorktreePath: api.canonicalWorktreePath,
  getWorkspaceStatus: api.getWorkspaceStatus,
  isWorktreeDirty: api.isWorktreeDirty,
}));
vi.mock('@/features/terminal/api/terminalApi', () => ({
  closeTerminalSession: api.closeTerminalSession,
}));
// 会话拆除只堵门面那一层：`UnitSessionList` 等真实导出必须保留（行展开即见会话子列表）。
vi.mock('@/features/live-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/live-sessions')>()),
  deleteUnitSessions: api.deleteUnitSessions,
  moveUnit: api.moveUnit,
}));

import WorktreeList from '../WorktreeList';

const PROJECT_ID = 'p1';
const WT_PATH = '/repo/.worktrees/dev';
const WT_KEY = String(WorkspaceSession.of(PROJECT_ID, WT_PATH ?? null).key);

const worktrees = [{ path: WT_PATH, branch: 'feature/dev' }] as unknown as Worktree[];

function snapshot(version = 3): GitStatusSnapshot {
  return {
    workspace_key: WT_KEY,
    project_id: PROJECT_ID,
    worktree_path: WT_PATH,
    version,
    branch: 'feature/dev',
    entries: [{ path: 'dirty.ts', status: 'Modified', additions: 1, deletions: 0 }],
    truncated: false,
  } as unknown as GitStatusSnapshot;
}

/** 铺好前置状态：当前视图 = 该 worktree 单元，且它的槽里有一份权威数据。 */
function seedActiveUnit() {
  useWorkspaceStore.setState({ byProject: {} });
  useProjectStore.setState({ statuses: {} } as never);
  useWorkspaceStore.getState().setActiveWorkspace(PROJECT_ID, WT_PATH, 'feature/dev');
  useProjectStore.getState().applyStatus(snapshot());
}

function renderList(
  onShowToast: (message: string, type?: 'info' | 'error') => void = () => undefined,
) {
  return render(
    <WorktreeList
      worktrees={worktrees}
      projectId={PROJECT_ID}
      onRefreshGit={vi.fn()}
      onOpenWorktreeTerminal={() => undefined}
      onShowToast={onShowToast}
    />,
    // 行展开后是会话子列表（`UnitSessionList`）—— 它需要项目动作上下文（切项目）。
    { wrapper: createProjectActionsWrapper() },
  );
}

async function clickRemoveAndConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTitle('Remove worktree and branch'));
  await act(async () => {
    await flushMicrotasks();
  });
  await user.click(screen.getByRole('button', { name: /^Remove$/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetTeamListStoreForTests();
  useGitStore.setState({ aheadBehind: {} });
  api.removeWorktree.mockResolvedValue(undefined);
  api.deleteUnitSessions.mockReset().mockResolvedValue(2);
  api.deleteBranch.mockResolvedValue(undefined);
  api.renameWorktree.mockResolvedValue(undefined);
  // 归一默认原样返回（本地无符号链接形态差的常见情形）；单个用例可覆盖成异形态
  api.canonicalWorktreePath.mockImplementation((_projectId: string, path: string) =>
    Promise.resolve(path),
  );
  // 改名迁移：默认把同一个新路径铸成地址（真实实现会返回后端 canonical 身份串）。
  api.moveUnit
    .mockReset()
    .mockImplementation((unit, path: string) =>
      Promise.resolve(WorkspaceSession.of(unit.projectId, path)),
    );
  api.isWorktreeDirty.mockResolvedValue(false);
  api.closeTerminalSession.mockResolvedValue(undefined);
  // 列表不再为未挂载单元按需拉 status（那个 chip 的数据源已随 G4 失效并删除）；
  // 默认拒绝，若将来重新引入拉取，测试会立刻显形。
  api.getWorkspaceStatus.mockImplementation((_projectId: string, path: string | null) =>
    path === WT_PATH ? Promise.reject(new Error('worktree is gone')) : Promise.resolve(snapshot(1)),
  );
});

describe('WorktreeList — 行尾工具栏', () => {
  it('删除按钮在 hover 覆盖槽内，不固定占行宽', () => {
    renderList();
    const overlay = screen.getByTestId('unit-row-trailing');
    const button = screen.getByTitle('Remove worktree and branch');
    expect(overlay).toContainElement(button);
    expect(overlay).toHaveClass('absolute', 'bg-bg-hover', 'opacity-0', 'group-hover:opacity-100');
    expect(button).not.toHaveClass('opacity-0');
  });
});

describe("WorktreeList — 被团队占用的工作树不再是地点行（R1' 第 4 条）", () => {
  /** 把一个团队记在这棵树里（`workspaceWorktree` 与工作树路径**逐字相等**）。 */
  function seedTeamAt(workspaceWorktree: string | null): void {
    useTeamListStore.setState({
      list: createTeamList({
        teams: [createTeamSummary({ teamId: 'tm_1', projectId: PROJECT_ID, workspaceWorktree })],
        truncated: false,
      }),
      loading: false,
      error: null,
    });
  }

  /** 这棵树的单元里有一条**用户自己的**会话（成员会话不算：它在 `sessionsByUnit` 里被过滤）。 */
  function seedOwnSessionInUnit(): void {
    useLiveSessionsStore.setState({
      version: 1,
      sessions: [createSessionView({ sessionId: 'pty-mine', workspaceKey: WT_KEY })],
      hydratedAt: Date.now(),
    });
  }

  it('团队记着跑在这棵树里 ⇒ 该工作树不再作为地点行出现（团队行承担那个视角）', () => {
    seedTeamAt(WT_PATH);
    renderList();

    // 行已过滤 ⇒ `WorktreeRowList` 整块渲染 null（连删除按钮都没有）
    expect(screen.queryByText('dev')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Remove worktree and branch')).not.toBeInTheDocument();
  });

  it('团队占用的是别的工作树 ⇒ 本行照旧列出（判据是字段相等，不是「有团队」）', () => {
    seedTeamAt('/repo/.worktrees/other');
    renderList();

    expect(screen.getByText('dev')).toBeInTheDocument();
  });

  it('主 checkout 的团队不会连坐被隐藏（team.workspaceWorktree 为 null 时 key 与工作树的不同）', () => {
    seedTeamAt(null);
    renderList();

    expect(screen.getByText('dev')).toBeInTheDocument();
  });

  it('没有团队 ⇒ 输出与今天逐字一致（零回归锚点）', () => {
    renderList();

    expect(screen.getByText('dev')).toBeInTheDocument();
  });

  /**
   * 隐藏的前提是「这一行没有自己的东西」：一旦树里有**用户自己的**会话，它就是唯一入口。
   * 隐藏它等于把那几条会话从侧栏彻底删掉（团队行只列成员，不列用户的）。
   */
  it('树里有用户自己的会话 ⇒ 照旧列出（不能把它唯一的入口隐掉）', () => {
    seedTeamAt(WT_PATH);
    seedOwnSessionInUnit();
    renderList();

    expect(screen.getByText('dev')).toBeInTheDocument();
    // 会话子列表就是「用户自己的东西」本身 —— 它必须还在（行展开即见）。
    expect(screen.getByText('fix the parser')).toBeInTheDocument();
  });

  /**
   * 同理：**当前就在这棵树里**时，行不能凭空消失（否则第二级没有任何一行是「当前」）。
   */
  it('这棵树就是当前单元 ⇒ 照旧列出（「当前」不允许消失）', () => {
    seedTeamAt(WT_PATH);
    seedActiveUnit();
    renderList();

    expect(screen.getByText('dev')).toBeInTheDocument();
  });
});

describe('WorktreeList — 待 push 提交数（与 local 行逐字同一条读取规则）', () => {
  it('激活的 worktree 行渲染 ↑N（键 = 该 worktree 单元）', async () => {
    seedActiveUnit();
    useGitStore.setState({ aheadBehind: { [WT_KEY]: { ahead: 3, behind: 0 } } });
    renderList();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('↑3')).toBeInTheDocument();
  });
});

describe('WorktreeList — 单元生命周期收口（R2.4 / I1-b）', () => {
  it('删除 worktree 后：该单元槽位作废，且它是当前视图时激活态回落主仓', async () => {
    seedActiveUnit();
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeDefined();

    renderList();
    await clickRemoveAndConfirm(userEvent.setup());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.removeWorktree).toHaveBeenCalledWith(PROJECT_ID, WT_PATH);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeUndefined();
    expect(useWorkspaceStore.getState().byProject[PROJECT_ID]?.activePath).toBeNull();
  });

  it('先拆该单元的会话（含关掉它的 tab 空间），再删树', async () => {
    seedActiveUnit();

    renderList();
    await clickRemoveAndConfirm(userEvent.setup());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.deleteUnitSessions).toHaveBeenCalledTimes(1);
    // 地址对象是唯一入参：单元归属判据就是地址本身，不是两个可独立错配的散参。
    expect(api.deleteUnitSessions).toHaveBeenCalledWith(
      WorkspaceSession.of(PROJECT_ID, WT_PATH ?? null),
    );
    expect(api.deleteUnitSessions.mock.invocationCallOrder[0]).toBeLessThan(
      api.removeWorktree.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
  });

  it('会话拆除失败（单元里还有团队成员会话）⇒ 不删树、槽位仍在、toast 报错', async () => {
    seedActiveUnit();
    const onShowToast = vi.fn();
    api.deleteUnitSessions.mockRejectedValue(
      new Error('This workspace still hosts team-member sessions.'),
    );

    renderList(onShowToast);
    await clickRemoveAndConfirm(userEvent.setup());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onShowToast).toHaveBeenCalled();
    expect(onShowToast.mock.calls[0]?.[1]).toBe('error');
    expect(String(onShowToast.mock.calls[0]?.[0])).toContain('team-member sessions');
    expect(api.removeWorktree).not.toHaveBeenCalled();
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeDefined();
    expect(useWorkspaceStore.getState().byProject[PROJECT_ID]?.activePath).toBe(WT_PATH);
  });

  it('删除命令失败时不作废槽位（工作树还在，数据仍然有效）', async () => {
    seedActiveUnit();
    api.removeWorktree.mockRejectedValue(new Error('busy'));

    renderList();
    await clickRemoveAndConfirm(userEvent.setup());

    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.removeWorktree).toHaveBeenCalled();
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeDefined();
    expect(useWorkspaceStore.getState().byProject[PROJECT_ID]?.activePath).toBe(WT_PATH);
  });

  it('改名后：旧路径单元作废，激活态改指**后端 canonical** 的新路径', async () => {
    seedActiveUnit();
    // 后端 canonical 形态与前端派生串不同（macOS 符号链接根的常态）：激活态必须写后端形态
    const canonicalNewPath = '/private/repo/.worktrees/renamed';
    api.moveUnit.mockResolvedValue(WorkspaceSession.of(PROJECT_ID, canonicalNewPath));

    const user = userEvent.setup();
    renderList();
    await user.dblClick(screen.getByTitle('Double-click to rename'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'renamed');
    await user.keyboard('{Enter}');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.renameWorktree).toHaveBeenCalled();
    const [, oldPath, newPath] = api.renameWorktree.mock.calls[0] as unknown as [
      string,
      string,
      string,
    ];
    expect(oldPath).toBe(WT_PATH);
    expect(newPath).toBe('/repo/.worktrees/renamed');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.moveUnit).toHaveBeenCalledWith(
      WorkspaceSession.of(PROJECT_ID, WT_PATH ?? null),
      newPath,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeUndefined();
    expect(useWorkspaceStore.getState().byProject[PROJECT_ID]?.activePath).toBe(canonicalNewPath);
  });

  /**
   * 改名换的是单元身份，但**会话不拆**（agent 继续跑）：后端改指新地址，前端连带搬 tab 空间。
   * 顺序不变量：树先到位（`renameWorktree`）→ 再归一 + 搬会话（反向会在即将不存在的旧路径上归一）。
   */
  it('改名后迁移会话：moveUnit 收到旧 unit + 新路径，且 renameWorktree 先于它', async () => {
    seedActiveUnit();

    const user = userEvent.setup();
    renderList();
    await user.dblClick(screen.getByTitle('Double-click to rename'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'renamed');
    await user.keyboard('{Enter}');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(api.moveUnit).toHaveBeenCalled();
    expect(api.moveUnit).toHaveBeenCalledWith(
      WorkspaceSession.of(PROJECT_ID, WT_PATH ?? null),
      '/repo/.worktrees/renamed',
    );
    expect(api.renameWorktree.mock.invocationCallOrder[0]).toBeLessThan(
      api.moveUnit.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY,
    );
    // 改名不是销毁：不走删除通道（那条会结束 agent 进程）。
    expect(api.deleteUnitSessions).not.toHaveBeenCalled();
  });

  it('迁移失败 ⇒ toast 报错，槽位作废 + 激活态回落主仓（树已改名，收尾不得跳过）', async () => {
    seedActiveUnit();
    const onShowToast = vi.fn();
    api.moveUnit.mockRejectedValue(new Error('path is gone'));

    const user = userEvent.setup();
    renderList(onShowToast);
    await user.dblClick(screen.getByTitle('Double-click to rename'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'renamed');
    await user.keyboard('{Enter}');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onShowToast).toHaveBeenCalled();
    expect(onShowToast.mock.calls[0]?.[1]).toBe('error');
    expect(String(onShowToast.mock.calls[0]?.[0])).toContain('path is gone');
    // 旧身份已不存在（树真的改名了）：槽位作废、激活态回落主仓。
    // 没拿到后端铸造的 canonical ⇒ 绝不把前端派生串写成身份（红线 8/12）。
    await act(async () => {
      await flushMicrotasks();
    });
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeUndefined();
    expect(useWorkspaceStore.getState().byProject[PROJECT_ID]?.activePath).toBeNull();
  });

  it('改名命令失败（树没动）⇒ 不迁移会话，槽位与激活态原样', async () => {
    seedActiveUnit();
    const onShowToast = vi.fn();
    api.renameWorktree.mockRejectedValue(new Error('busy'));

    const user = userEvent.setup();
    renderList(onShowToast);
    await user.dblClick(screen.getByTitle('Double-click to rename'));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'renamed');
    await user.keyboard('{Enter}');

    await act(async () => {
      await flushMicrotasks();
    });
    expect(onShowToast).toHaveBeenCalled();
    expect(onShowToast.mock.calls[0]?.[1]).toBe('error');
    expect(api.moveUnit).not.toHaveBeenCalled();
    expect(useProjectStore.getState().statuses[WT_KEY]).toBeDefined();
    expect(useWorkspaceStore.getState().byProject[PROJECT_ID]?.activePath).toBe(WT_PATH);
  });
});
