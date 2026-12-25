// @vitest-environment jsdom
import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { invalidateAgentModels } from '@/features/agent';
import { useAgentStore } from '@/shared/store/agentStore';
import type { AgentConfig } from '@/shared/types/agent';
import { flushMicrotasks } from '@/testing/async';

import type { AiDispatchTarget } from '../../../selection-ai/dispatchTarget';
import DispatchTargetPicker from '../DispatchTargetPicker';

const listAgentModels = vi.fn();
vi.mock('@/features/agent/api/agentApi', () => ({
  listAgentModels: (...args: unknown[]) => listAgentModels(...args),
}));

const agent = (id: string, name: string, patch: Partial<AgentConfig> = {}): AgentConfig => ({
  id,
  name,
  enabled: true,
  command: id,
  args: [],
  env: {},
  chat: { args: ['acp'] },
  ...patch,
});

const CHAT_AGENT = agent('claude', 'Claude');
const PLAIN_AGENT = agent('plain', 'Plain CLI', { chat: null });

const target = (t: AiDispatchTarget) => t;
const labelOf = (t: AiDispatchTarget) =>
  t.kind === 'new-chat'
    ? 'New Chat'
    : t.kind === 'new-cli'
      ? 'New Terminal'
      : t.kind === 'chat-tab'
        ? 'Open Chat'
        : 'Open Terminal';

const baseProps = {
  targets: [
    { kind: 'cli-terminal' as const, tabId: 't1' },
    { kind: 'chat-tab' as const, tabId: 'c1' },
    { kind: 'new-chat' as const, agentId: '', modelId: null },
    { kind: 'new-cli' as const, agentId: '' },
  ],
  labelOf,
};

beforeEach(() => {
  listAgentModels.mockReset();
  // 模型目录是进程级缓存：每个用例从干净状态开始，否则前一个用例的结果会漏过来。
  invalidateAgentModels();
  useAgentStore.setState({ agents: [CHAT_AGENT, PLAIN_AGENT], loading: false });
});

describe('DispatchTargetPicker — 分组与目标切换', () => {
  it('按四组列出目标（已打开终端 / 已打开 Chat / 新建 Chat / 新建终端）', () => {
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-chat', agentId: '', modelId: null })}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('group', { name: /Open terminals/ })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Open chats/ })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: /New/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Open Terminal' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Open Chat' })).toBeInTheDocument();
  });

  it('选已有目标 → 不显示 Agent / 模型 / 自动发送相关控件', () => {
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'chat-tab', tabId: 'c1' })}
        onChange={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText('Agent')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
  });

  it('选新建 Chat → 显示 Agent 与模型选择（只列支持 chat 的 agent）', async () => {
    listAgentModels.mockResolvedValue({ kind: 'available', models: [{ id: 'm1', name: 'M1' }] });
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-chat', agentId: 'claude', modelId: null })}
        onChange={vi.fn()}
      />,
    );

    const agentSelect = screen.getByLabelText('Agent');
    expect(agentSelect).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Claude' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Plain CLI' })).not.toBeInTheDocument();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByLabelText('Model')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'M1' })).toBeInTheDocument();
  });

  it('选新建终端 → 显示 Agent 选择，但不显示模型', () => {
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-cli', agentId: 'plain' })}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Agent')).toBeInTheDocument();
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument();
  });

  it('切换目标 → onChange 携带新的 union 值', () => {
    const onChange = vi.fn();
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-chat', agentId: '', modelId: null })}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText('Dispatch target'), { target: { value: 'chat:c1' } });

    expect(onChange).toHaveBeenCalledWith({ kind: 'chat-tab', tabId: 'c1' });
  });

  it('切换 Agent → 保留目标种类、更新 agentId 并清空模型', () => {
    const onChange = vi.fn();
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-chat', agentId: '', modelId: 'm-old' })}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'claude' } });

    expect(onChange).toHaveBeenCalledWith({ kind: 'new-chat', agentId: 'claude', modelId: null });
  });

  it('切换模型 → 更新 modelId', async () => {
    listAgentModels.mockResolvedValue({ kind: 'available', models: [{ id: 'm1', name: 'M1' }] });
    const onChange = vi.fn();
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-chat', agentId: 'claude', modelId: null })}
        onChange={onChange}
      />,
    );

    await act(async () => {
      await flushMicrotasks();
    });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'm1' } });
    expect(onChange).toHaveBeenCalledWith({ kind: 'new-chat', agentId: 'claude', modelId: 'm1' });
  });
});

describe('DispatchTargetPicker — 模型目录四态', () => {
  const renderWithModelState = () =>
    render(
      <DispatchTargetPicker
        {...baseProps}
        value={target({ kind: 'new-chat', agentId: 'claude', modelId: null })}
        onChange={vi.fn()}
      />,
    );

  it('session-scoped → 说明「会话内可选」，不显示错误', async () => {
    listAgentModels.mockResolvedValue({ kind: 'session-scoped' });
    renderWithModelState();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText(/session/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('unsupported → 说明该 Agent 不支持选择模型', async () => {
    listAgentModels.mockResolvedValue({ kind: 'unsupported' });
    renderWithModelState();

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByText(/does not support model selection/i)).toBeInTheDocument();
  });

  it('error → 显示失败原因并可重试', async () => {
    listAgentModels.mockRejectedValueOnce(new Error('ipc broke'));
    listAgentModels.mockResolvedValueOnce({ kind: 'available', models: [] });
    renderWithModelState();

    await act(async () => {
      await flushMicrotasks();
    });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('ipc broke');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(listAgentModels).toHaveBeenCalledTimes(2);
  });

  it('加载中 → 显示 Loading', () => {
    listAgentModels.mockReturnValue(new Promise(() => {}));
    renderWithModelState();

    expect(screen.getByText(/Loading models/)).toBeInTheDocument();
  });
});
