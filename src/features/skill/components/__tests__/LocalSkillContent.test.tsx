import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, beforeEach, vi } from 'vitest';

import { flushMicrotasks } from '@/testing/async';
import { invoke } from '@/testing/tauriCore';

import { createDiscoveredSkill } from '../../../../testing/factories';
import { useSkillStore, initialSkillState } from '../../store';
import LocalSkillContent from '../LocalSkillContent';
import type { SkillDialogState } from '../skillItemTypes';

const mockInvoke = vi.mocked(invoke);

// stub 重型子组件，专注测试 LocalSkillContent 组合行为
vi.mock('../SkillListSection', () => ({
  default: () => <div data-testid="skill-list-section">SkillListSection</div>,
}));
vi.mock('../MarkdownEditor', () => ({
  default: () => <div data-testid="markdown-editor">MarkdownEditor</div>,
}));
vi.mock('@/features/agent/api/agentApi', () => ({
  listAgents: () => Promise.resolve([]),
}));

beforeEach(() => {
  useSkillStore.setState(initialSkillState);
  mockInvoke.mockReset();
});

// ─── 辅助 ────────────────────────────────────────────────────────────────────

function renderComponent(setDialog = vi.fn<[SkillDialogState], void>()) {
  const view = render(<LocalSkillContent setDialog={setDialog} />);
  return { ...view, setDialog };
}

// ─── 测试 ────────────────────────────────────────────────────────────────────

describe('LocalSkillContent', () => {
  it('渲染 SkillHeader 中的操作按钮', async () => {
    renderComponent();
    // 等待 mount 后异步加载完成（同时 flush 其 setState）
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Create')).toBeInTheDocument();
    expect(screen.getByText('Install')).toBeInTheDocument();
    expect(screen.getByText('Scan')).toBeInTheDocument();
  });

  it('渲染搜索框', async () => {
    renderComponent();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('渲染 SkillListSection', async () => {
    renderComponent();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('skill-list-section')).toBeInTheDocument();
  });

  it('点击 Create 按钮调用 setDialog({ type: "create" })', async () => {
    const { setDialog } = renderComponent();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('Create')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Create'));
    expect(setDialog).toHaveBeenCalledWith({ type: 'create' });
  });

  it('Install 菜单含 From Git / GitHub 并打开 git-install 对话框', async () => {
    const user = userEvent.setup();
    const { setDialog } = renderComponent();
    await user.click(screen.getByText('Install'));
    await act(async () => {
      await flushMicrotasks();
    });
    const gitItem = screen.getByText(/From Git/i);
    await user.click(gitItem);
    expect(setDialog).toHaveBeenCalledWith({ type: 'git-install' });
  });

  it('discoveredSkills 非空时渲染 DiscoveredSkillsList', async () => {
    const discovered = [createDiscoveredSkill({ id: 'd1', name_guess: 'My Skill' })];
    mockInvoke.mockResolvedValue(discovered);

    renderComponent();
    fireEvent.click(screen.getByText('Scan'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText('My Skill')).toBeInTheDocument();
  });

  it('初始时不渲染 DiscoveredSkillsList', async () => {
    renderComponent();
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.queryByText(/Discovered/)).not.toBeInTheDocument();
  });
});
