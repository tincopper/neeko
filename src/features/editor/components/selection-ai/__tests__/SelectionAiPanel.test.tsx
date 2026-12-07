// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentStore } from '@/shared/store/agentStore';
import type { AgentConfig } from '@/shared/types/agent';

import type { AiDispatchTarget } from '../../../selection-ai/dispatchTarget';
import SelectionAiPanel, { type SelectionAiResult } from '../SelectionAiPanel';

const listAgentModels = vi.fn();
vi.mock('@/features/agent/api/agentApi', () => ({
  listAgentModels: (...args: unknown[]) => listAgentModels(...args),
}));

const CHAT_AGENT: AgentConfig = {
  id: 'claude',
  name: 'Claude',
  enabled: true,
  command: 'claude',
  args: [],
  env: {},
  chat: { args: ['acp'] },
};

const targets: AiDispatchTarget[] = [
  { kind: 'cli-terminal', tabId: 't1' },
  { kind: 'chat-tab', tabId: 'c1' },
  { kind: 'new-chat', agentId: '', modelId: null },
  { kind: 'new-cli', agentId: '' },
];

const labelOf = (t: AiDispatchTarget) =>
  t.kind === 'new-chat'
    ? 'New Chat'
    : t.kind === 'new-cli'
      ? 'New Terminal'
      : t.kind === 'chat-tab'
        ? 'Open Chat'
        : 'Open Terminal';

const ok: SelectionAiResult = { ok: true };

function setup(overrides: Partial<React.ComponentProps<typeof SelectionAiPanel>> = {}) {
  const props: React.ComponentProps<typeof SelectionAiPanel> = {
    top: 0,
    left: 0,
    selectionLabel: 'src/a.ts:12-30',
    targets,
    defaultTarget: { kind: 'chat-tab', tabId: 'c1' },
    defaultAutoSend: true,
    labelOf,
    onAsk: vi.fn(async () => ok),
    onQuickAction: vi.fn(async () => ok),
    onCollapse: vi.fn(),
    onClose: vi.fn(),
    onCopySelection: vi.fn(),
    ...overrides,
  };
  const utils = render(<SelectionAiPanel {...props} />);
  return { props, ...utils };
}

beforeEach(() => {
  listAgentModels.mockReset();
  listAgentModels.mockResolvedValue({ kind: 'available', models: [{ id: 'm1', name: 'M1' }] });
  useAgentStore.setState({ agents: [CHAT_AGENT], loading: false });
});

describe('SelectionAiPanel — 结构', () => {
  it('显示选区位置标签、快捷动作与输入框', () => {
    setup();

    expect(screen.getByText('src/a.ts:12-30')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Explain' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fix' })).toBeInTheDocument();
    expect(screen.getByLabelText('Question')).toBeInTheDocument();
  });

  it('打开时焦点进入输入框', () => {
    setup();

    expect(screen.getByLabelText('Question')).toHaveFocus();
  });

  it('空输入时发送按钮禁用', () => {
    setup();

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});

describe('SelectionAiPanel — 键盘', () => {
  it('⌘↵ / Ctrl↵ 发送问题到当前目标', async () => {
    const { props } = setup();

    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'why is this?' } });
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(props.onAsk).toHaveBeenCalledWith(
        { kind: 'chat-tab', tabId: 'c1' },
        'why is this?',
        true,
      ),
    );
  });

  it('输入为空时 ⌘↵ 不发送', () => {
    const { props } = setup();

    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', ctrlKey: true });

    expect(props.onAsk).not.toHaveBeenCalled();
  });

  it('Esc 先收起为胶囊（保留选区）', () => {
    const { props } = setup();

    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Escape' });

    expect(props.onCollapse).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('SelectionAiPanel — 快捷动作', () => {
  it.each(['Explain', 'Review', 'Fix'] as const)('%s 直接派发到当前目标', async (name) => {
    const { props } = setup();

    fireEvent.click(screen.getByRole('button', { name }));

    await waitFor(() =>
      expect(props.onQuickAction).toHaveBeenCalledWith(
        name.toLowerCase(),
        { kind: 'chat-tab', tabId: 'c1' },
        true,
      ),
    );
  });
});

describe('SelectionAiPanel — 目标相关控件', () => {
  it('Chat 目标显示自动发送开关；CLI 目标不显示', () => {
    const chat = setup();
    expect(screen.getByRole('switch', { name: 'Auto send' })).toBeInTheDocument();
    chat.unmount();

    setup({ defaultTarget: { kind: 'cli-terminal', tabId: 't1' } });
    expect(screen.queryByRole('switch', { name: 'Auto send' })).not.toBeInTheDocument();
  });

  it('自动发送开关变化会用于派发', async () => {
    const { props } = setup();

    fireEvent.click(screen.getByRole('switch', { name: 'Auto send' }));
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'hi' } });
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });

    await waitFor(() =>
      expect(props.onAsk).toHaveBeenCalledWith({ kind: 'chat-tab', tabId: 'c1' }, 'hi', false),
    );
  });
});

describe('SelectionAiPanel — 失败可见', () => {
  it('派发失败 → 面板内联显示错误且不收起', async () => {
    const { props } = setup({ onAsk: vi.fn(async () => ({ ok: false, error: 'agent 未配置' })) });

    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'q' } });
    fireEvent.keyDown(screen.getByLabelText('Question'), { key: 'Enter', metaKey: true });

    expect(await screen.findByRole('alert')).toHaveTextContent('agent 未配置');
    expect(props.onCollapse).not.toHaveBeenCalled();
  });
});
