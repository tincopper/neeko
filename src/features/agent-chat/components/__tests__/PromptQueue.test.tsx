import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { AgentChatQueuedPrompt } from '@/shared/types/tab';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import PromptQueue from '../PromptQueue';

/**
 * 队列列表的可见面：序号 / 截断文本 / 状态 / 失败原因 / 删除 / 继续。
 *
 * 组件本身没有状态 —— 所有数据来自 tab data（`useCommandQueue`），动作经 props 上抛。
 * 这条边界让「切 tab 后队列仍可见」成为事实而不是巧合。
 */

const WORKSPACE_KEY = WorkspaceSession.of('p1', null).key;

function item(over: Partial<AgentChatQueuedPrompt> = {}): AgentChatQueuedPrompt {
  return {
    id: 'q1',
    text: 'first prompt',
    files: [],
    skills: [],
    agentId: 'opencode',
    workspaceKey: WORKSPACE_KEY,
    status: 'queued',
    ...over,
  };
}

describe('PromptQueue', () => {
  it('空队列不渲染（不占位、不留空壳）', () => {
    const { container } = render(
      <PromptQueue
        items={[]}
        onRemove={() => undefined}
        onContinue={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('prompt-queue')).not.toBeInTheDocument();
  });

  it('渲染序号、文本与状态', () => {
    render(
      <PromptQueue
        items={[item(), item({ id: 'q2', text: 'second prompt', status: 'queued' })]}
        onRemove={() => undefined}
        onContinue={() => undefined}
        onRetry={() => undefined}
      />,
    );

    expect(screen.getByTestId('prompt-queue')).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('1');
    expect(items[0]).toHaveTextContent('first prompt');
    expect(items[0]).toHaveTextContent('Queued');
    expect(items[1]).toHaveTextContent('2');
  });

  it('删除按钮带上该条文本（无障碍可辨识）并回传 id', () => {
    const onRemove = vi.fn();
    render(
      <PromptQueue
        items={[item({ text: 'delete me' })]}
        onRemove={onRemove}
        onContinue={() => undefined}
        onRetry={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Remove queued prompt: delete me/ }));
    expect(onRemove).toHaveBeenCalledWith('q1');
  });

  it('有 paused 项时显示 Continue 并回传；失败原因可见', () => {
    const onContinue = vi.fn();
    render(
      <PromptQueue
        items={[
          item({ id: 'f1', text: 'broken', status: 'failed', error: 'Conflict: session gone' }),
          item({ id: 'p1', text: 'paused one', status: 'paused' }),
        ]}
        onRemove={() => undefined}
        onContinue={onContinue}
        onRetry={() => undefined}
      />,
    );

    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('Conflict: session gone')).toBeInTheDocument();
    expect(screen.getByText('Paused')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Continue'));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('failed 项显示 Retry 并回传 id', () => {
    const onRetry = vi.fn();
    render(
      <PromptQueue
        items={[item({ status: 'failed', error: '余额不足' })]}
        onRemove={() => undefined}
        onContinue={() => undefined}
        onRetry={onRetry}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry prompt: first prompt' }));
    expect(onRetry).toHaveBeenCalledWith('q1');
  });

  it('没有 paused 项时不显示 Continue（只有 failed 也需要用户显式处理）', () => {
    render(
      <PromptQueue
        items={[item({ status: 'failed', error: 'boom' })]}
        onRemove={() => undefined}
        onContinue={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(screen.queryByText('Continue')).not.toBeInTheDocument();
  });
});
