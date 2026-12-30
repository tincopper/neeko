import { fireEvent, render, screen, within, act } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTaskCard, createTeam, createTeamSnapshot } from '@/testing/factories';

import TeamHeader from '../TeamHeader';

/**
 * 面板头的**形状**（R1 / R2）：两行 —— 一行身份 + 一行 meta。
 *
 * 三条判据：
 *
 * 1. **只有两行**：`header` 的直接子元素 = 2。回退到三行（标题 / 计数 / 动作各一行）会让
 *    260–300px 的 dock 列白掉 30+ px，而这一点在任何内容断言里都看不出来。
 * 2. **信息一条不丢，只降级**：成员数 / 待批（仅 >0）/ 项目根末段 / sealed 的「只读快照」
 *    全在 meta 行，并且「只进 title」不算数（禁 hover-only 信息）。
 * 3. **`返回列表` 的可访问名不变**（图标按钮靠 `aria-label`，测试与用户习惯都靠它）。
 */
const SNAPSHOT = createTeamSnapshot({
  memberCount: 3,
  tasks: [],
  team: createTeam({ name: 'refactor', projectPath: '/repo/worktrees/feat-team' }),
});

function renderHeader(overrides: Partial<React.ComponentProps<typeof TeamHeader>> = {}) {
  const props: React.ComponentProps<typeof TeamHeader> = {
    teamId: 'tm_1',
    snapshot: SNAPSHOT,
    closing: false,
    resuming: false,
    onRenameTeam: vi.fn(),
    onRefresh: vi.fn(),
    refreshing: false,
    onBack: vi.fn(),
    onRequestClose: vi.fn(),
    ...overrides,
  };
  const view = render(<TeamHeader {...props} />);
  return { ...view, props };
}

describe('TeamHeader — 两行形状', () => {
  it('header 直接子元素恰好两行（防回退到三行）', () => {
    renderHeader();
    const header = screen.getByRole('banner');
    // 「几行」是 DOM 层级本身，没有可访问名能表达它
    // eslint-disable-next-line testing-library/no-node-access -- 结构关系断言（DOM 层级）
    expect(header.children).toHaveLength(2);
  });

  it('meta 行：N 成员 · 项目根末段（完整路径进 title），待批为 0 时不出现', () => {
    renderHeader();

    // 第二行 = meta 行（结构断言：可访问名表达不了「第几行」）
    // eslint-disable-next-line testing-library/no-node-access -- 结构关系断言（DOM 层级）
    const meta = screen.getByRole('banner').children[1] as HTMLElement;
    expect(meta).toHaveTextContent('3 members');
    const root = within(meta).getByText('feat-team');
    expect(root).toHaveAttribute('title', '/repo/worktrees/feat-team');
    expect(within(meta).queryByText(/awaiting approval/)).not.toBeInTheDocument();
  });

  it('有待批时出现「M 待批」并保留 data-awaiting 钩子（信息不丢，只降级成文字）', () => {
    renderHeader({
      snapshot: createTeamSnapshot({
        memberCount: 3,
        tasks: [
          createTaskCard({ id: 't1', state: 'awaiting_approval' }),
          createTaskCard({ id: 't2', state: 'awaiting_approval' }),
        ],
      }),
    });

    expect(screen.getByText('2 awaiting approval')).toHaveAttribute('data-awaiting', '2');
  });

  it('sealed ⇒ meta 行补「只读快照（不随重启恢复）」这句可见文字', () => {
    renderHeader({
      snapshot: createTeamSnapshot({
        team: createTeam({ name: 'refactor', state: 'sealed', sealedAt: 1_700_000_000_000 }),
      }),
    });

    expect(screen.getByText(/Read-only snapshot/)).toBeInTheDocument();
    // 只读快照没有可关的东西
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Team actions: refactor' }));
    expect(screen.queryByRole('menuitem', { name: /Close team/ })).not.toBeInTheDocument();
  });

  it('返回列表是图标按钮，可访问名仍是「返回列表」', () => {
    const { props } = renderHeader();
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('刷新快照在菜单里（事件通道断掉时唯一的手动恢复路径）', () => {
    const { props } = renderHeader();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Team actions: refactor' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh snapshot' }));
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });
});

/**
 * 面板头的行内改名（`team_rename` 的第二个入口）。
 *
 * 三条键路各钉一条 —— 它们共享同一份状态机（`shared/hooks/useInlineRename.ts`）与提交判据
 * （`shared/utils/renameDraft.ts`），而列表行与头部
 * 各写一遍时，「一个入口点两次写两条审计、另一个不会」只会在用久了之后显形：
 *
 * | 键路 | 期望 |
 * | --- | --- |
 * | Enter + 真的改了 | 回调收到**裁过**的新名字 |
 * | Enter + 没改 / 清空 | 零回调（空名在后端是 `InvalidInput`，没改只是白写一条审计）|
 * | Esc | 零回调，回到显示态（旧名字还在，界面不假装改过）|
 */
afterEach(() => {
  vi.useRealTimers();
});

/**
 * 开 `⋯` 菜单 → 点「改名」进编辑态（R1：低频入口收进菜单）。
 *
 * `await`：编辑态在菜单**卸载之后**才开（菜单的焦点陷阱会把输入框的焦点抢走 → blur → 关掉）。
 */
async function startEditing(): Promise<HTMLInputElement> {
  // 编辑态在菜单卸载后（Radix 的 setTimeout(0) 回焦回调）才开：接管时钟推进它。
  vi.useFakeTimers();
  fireEvent.pointerDown(
    screen.getByRole('button', { name: `Team actions: ${SNAPSHOT.team.name}` }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
  await act(async () => {
    await vi.runOnlyPendingTimersAsync();
  });
  return screen.getByRole('textbox') as HTMLInputElement;
}

describe('TeamHeader — 行内改名', () => {
  it('编辑态预填当前名字（改名不是重新起名）', async () => {
    renderHeader();
    expect(await startEditing()).toHaveValue(SNAPSHOT.team.name);
  });

  it('Enter 提交 ⇒ 回调收到裁过的新名字', async () => {
    const { props } = renderHeader();
    const input = await startEditing();

    fireEvent.change(input, { target: { value: '  求和小队  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(props.onRenameTeam).toHaveBeenCalledExactlyOnceWith('求和小队');
    // 提交后回到显示态（输入框卸了）
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('没改就 Enter ⇒ 零回调（白写一条审计没有意义）', async () => {
    const { props } = renderHeader();
    const input = await startEditing();

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(props.onRenameTeam).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('清空后 Enter ⇒ 零回调（空名不是名字，后端也会拒）', async () => {
    const { props } = renderHeader();
    const input = await startEditing();

    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(props.onRenameTeam).not.toHaveBeenCalled();
  });

  it('Esc 取消 ⇒ 零回调，旧名字照旧显示', async () => {
    const { props } = renderHeader();
    const input = await startEditing();

    fireEvent.change(input, { target: { value: '改了但又反悔' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(props.onRenameTeam).not.toHaveBeenCalled();
    expect(screen.getByText(SNAPSHOT.team.name)).toBeInTheDocument();
  });

  it('双击名字也是入口（按钮仍是主入口：双击对键盘 / 读屏用户不存在）', () => {
    renderHeader();
    fireEvent.doubleClick(screen.getByText(SNAPSHOT.team.name));
    expect(screen.getByRole('textbox')).toHaveValue(SNAPSHOT.team.name);
  });

  it('宿主没注入回调 ⇒ 菜单里没有「改名」（而不是一个点了没反应的项）', () => {
    renderHeader({ onRenameTeam: undefined });
    fireEvent.pointerDown(
      screen.getByRole('button', { name: `Team actions: ${SNAPSHOT.team.name}` }),
    );
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).not.toBeInTheDocument();
  });
});
