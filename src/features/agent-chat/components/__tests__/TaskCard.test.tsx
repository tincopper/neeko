import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ToolCard } from '../../types';
import TaskCard from '../TaskCard';

function makeTool(overrides: Partial<ToolCard> = {}): ToolCard {
  return {
    callId: 'task1',
    name: 'task',
    title: 'general Task: 扫描代码库并总结模块边界',
    status: 'running',
    ...overrides,
  };
}

describe('TaskCard', () => {
  it('renders task name from title', () => {
    render(<TaskCard tool={makeTool()} />);
    expect(screen.getByTestId('task-card')).toBeInTheDocument();
    expect(screen.getByText('general Task: 扫描代码库并总结模块边界')).toBeInTheDocument();
  });

  it('shows running status by default', () => {
    render(<TaskCard tool={makeTool({ status: 'running' })} />);
    expect(screen.getByTestId('task-card')).toHaveClass('running');
    expect(screen.getByText('running')).toBeInTheDocument();
  });

  it('running 且已收到 output 时默认展开（运行中可直接查看输出）', () => {
    render(<TaskCard tool={makeTool({ status: 'running', output: 'task output content' })} />);
    expect(screen.getByTestId('task-card-header')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('task-body')).toHaveTextContent('task output content');
  });

  it('done 且已有 output 时默认折叠，点击 header 后展开', () => {
    render(<TaskCard tool={makeTool({ status: 'done', output: 'task output content' })} />);
    expect(screen.getByTestId('task-card-header')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('task-body')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('task-card-header'));
    expect(screen.getByTestId('task-card-header')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('task-body')).toHaveTextContent('task output content');
  });

  it('failed 且已有 output 时默认折叠，点击 header 后展开', () => {
    render(<TaskCard tool={makeTool({ status: 'failed', output: 'boom' })} />);
    expect(screen.getByTestId('task-card-header')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('task-body')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('task-card-header'));
    expect(screen.getByTestId('task-body')).toHaveTextContent('boom');
  });

  it('running 但没有 output 时不渲染 body，也不渲染可展开 header', () => {
    render(<TaskCard tool={makeTool({ status: 'running' })} />);
    expect(screen.queryByTestId('task-body')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-card-header')).not.toBeInTheDocument();
  });

  it('折叠后再点击 header 可再次收起', () => {
    render(<TaskCard tool={makeTool({ status: 'done', output: 'task output content' })} />);
    const header = screen.getByTestId('task-card-header');
    fireEvent.click(header);
    expect(screen.getByTestId('task-body')).toBeInTheDocument();
    fireEvent.click(header);
    expect(screen.queryByTestId('task-body')).not.toBeInTheDocument();
  });

  it('shows done status with correct class', () => {
    render(<TaskCard tool={makeTool({ status: 'done' })} />);
    expect(screen.getByTestId('task-card')).toHaveClass('done');
    expect(screen.getByText('done')).toBeInTheDocument();
  });

  it('shows failed status with correct class', () => {
    render(<TaskCard tool={makeTool({ status: 'failed' })} />);
    expect(screen.getByTestId('task-card')).toHaveClass('failed');
    expect(screen.getByText('failed')).toBeInTheDocument();
  });
});
