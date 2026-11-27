/**
 * `WorkItemRunsActions`：执行区动作行的**分组与密度**（2026-11-27 重排）。
 *
 * 这一组判据都是「看起来对不对」的可测部分 —— 它们各自挡一种真实退化：
 *
 * | 判据 | 挡住的退化 |
 * | --- | --- |
 * | 一个动作 + 它的选择器属于同一个 `group` | 五个控件平铺成一个 `flex-wrap`，换行后「哪个下拉配哪个按钮」靠猜 |
 * | 可见文案短、可访问名完整 | `Run with agent` 撑满半行；或者反过来把可访问名砍断（label in name 失效） |
 * | 不可用的事实**各自成句**在同一行 | 三条理由各占一整段正文，把列表挤出屏幕 |
 * | `Flow` 恒可见但置灰 + `title` | 隐藏入口（用户以为能力不存在）或做成能点的假按钮 |
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import WorkItemRunsActions, { type WorkItemRunsActionsProps } from '../WorkItemRunsActions';

function props(overrides: Partial<WorkItemRunsActionsProps> = {}): WorkItemRunsActionsProps {
  return {
    agentId: 'opencode',
    agentOptions: [
      { id: 'opencode', label: 'OpenCode' },
      { id: 'pi', label: 'Pi' },
    ],
    leadId: 'claude-code',
    leadOptions: [{ id: 'claude-code', label: 'Claude Code' }],
    teamBlockedReason: null,
    leadsError: null,
    launching: false,
    dispatching: false,
    noProject: false,
    onRun: vi.fn(),
    onSelectAgent: vi.fn(),
    onDispatch: vi.fn(),
    onSelectLead: vi.fn(),
    ...overrides,
  };
}

describe('WorkItemRunsActions — 分组', () => {
  it('一个动作 + 它的选择器 = 一个 group（不是五个平铺控件）', () => {
    render(<WorkItemRunsActions {...props()} />);

    const groups = screen.getAllByRole('group');
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'Run with agent',
      'Dispatch to team',
    ]);
    // 组内恰好两个元素：动作按钮 + 该档的选择器。
    expect(within(groups[0]).getAllByRole('button')).toHaveLength(1);
    expect(within(groups[0]).getAllByRole('combobox')).toHaveLength(1);
    expect(within(groups[0]).getByRole('combobox', { name: 'Select agent' })).toHaveValue(
      'opencode',
    );
    expect(within(groups[1]).getByRole('combobox', { name: 'Select lead CLI' })).toHaveValue(
      'claude-code',
    );
  });

  it('可见文案短、可访问名完整（label in name：可见文字是名字的前缀）', () => {
    render(<WorkItemRunsActions {...props()} />);

    const run = screen.getByRole('button', { name: 'Run with agent' });
    expect(run).toHaveTextContent(/^Run$/);
    const dispatch = screen.getByRole('button', { name: 'Dispatch to team' });
    expect(dispatch).toHaveTextContent(/^Dispatch$/);
    // `Flow` 的可见文字同样只占一格；可访问名仍是完整的 `Run flow…`。
    expect(screen.getByRole('button', { name: 'Run flow…' })).toHaveTextContent(/^Flow$/);
  });
});

describe('WorkItemRunsActions — 不可用的三档', () => {
  it('三档入口始终可见：两档可用、Flow 恒置灰（不做假按钮、也不隐藏）', () => {
    render(<WorkItemRunsActions {...props()} />);

    expect(screen.getByRole('button', { name: 'Run with agent' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Dispatch to team' })).toBeEnabled();
    const flow = screen.getByRole('button', { name: 'Run flow…' });
    expect(flow).toBeDisabled();
    expect(flow).toHaveAttribute('title', expect.stringContaining('fixed-flow engine'));
  });

  it('候选 CLI 加载中：Dispatch 置灰并说明正在读取', () => {
    render(
      <WorkItemRunsActions
        {...props({
          leadId: null,
          leadOptions: [],
          leadLoading: true,
          teamBlockedReason: 'Loading team leads…',
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Dispatch to team' })).toBeDisabled();
    expect(
      within(screen.getByRole('list', { name: 'Unavailable reasons' })).getByText(
        'Loading team leads…',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('combobox', { name: 'Select lead CLI' })).getByRole('option', {
        name: 'Loading team leads…',
      }),
    ).toBeInTheDocument();
  });

  it('候选 CLI 读取失败：Dispatch 置灰并显示读取错误', () => {
    render(
      <WorkItemRunsActions
        {...props({ leadId: null, leadOptions: [], leadsError: 'Could not read lead CLIs' })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Dispatch to team' })).toBeDisabled();
    expect(screen.getByText('Could not read lead CLIs')).toBeInTheDocument();
    expect(
      within(screen.getByRole('combobox', { name: 'Select lead CLI' })).getByRole('option', {
        name: 'Lead list unavailable',
      }),
    ).toBeInTheDocument();
  });

  it('没有可当队长的 CLI：Dispatch 置灰、理由可见、选择器写明「没有」', () => {
    render(
      <WorkItemRunsActions
        {...props({
          leadId: null,
          leadOptions: [],
          teamBlockedReason: 'No CLI can lead a team right now',
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Dispatch to team' })).toBeDisabled();
    expect(screen.getByText('No CLI can lead a team right now')).toBeInTheDocument();
    expect(
      within(screen.getByRole('combobox', { name: 'Select lead CLI' })).getByRole('option', {
        name: 'No launchable lead',
      }),
    ).toBeInTheDocument();
  });

  it('理由各自成句、共用一行（不合并成一句，也不各占一段）', () => {
    render(
      <WorkItemRunsActions
        {...props({ teamBlockedReason: 'No active project', leadsError: 'ipc down' })}
      />,
    );

    // 每一句都完整存在（合并写法会让两条理由里的一条永远为假）。
    expect(screen.getByText('No active project')).toBeInTheDocument();
    expect(screen.getByText('ipc down')).toBeInTheDocument();
    expect(screen.getByText(/fixed-flow engine is not implemented/)).toBeInTheDocument();

    // 三句住在**同一个**列表里（一行元信息，而不是三段正文）。
    const reasons = screen.getByRole('list', { name: 'Unavailable reasons' });
    expect(within(reasons).getAllByRole('listitem')).toHaveLength(3);
  });

  it('没有绑定项目：Run 置灰并在 title 里说明', () => {
    render(<WorkItemRunsActions {...props({ noProject: true })} />);

    const run = screen.getByRole('button', { name: 'Run with agent' });
    expect(run).toBeDisabled();
    expect(run).toHaveAttribute('title', 'No active project');
  });

  it('点击把意图交给宿主（选择器的变更走回调，组件自己不记状态）', async () => {
    const user = userEvent.setup();
    const onRun = vi.fn();
    const onDispatch = vi.fn();
    const onSelectAgent = vi.fn();
    const onSelectLead = vi.fn();
    render(<WorkItemRunsActions {...props({ onRun, onDispatch, onSelectAgent, onSelectLead })} />);

    await user.click(screen.getByRole('button', { name: 'Run with agent' }));
    await user.click(screen.getByRole('button', { name: 'Dispatch to team' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Select agent' }), 'pi');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Select lead CLI' }),
      'claude-code',
    );

    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onDispatch).toHaveBeenCalledTimes(1);
    expect(onSelectAgent).toHaveBeenCalledWith('pi');
    expect(onSelectLead).toHaveBeenCalledWith('claude-code');
  });
});
