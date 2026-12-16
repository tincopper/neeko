import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { DapSessionInfo } from '../../types';
import DebugSessionBadge from '../DebugSessionBadge';

const SESSIONS: DapSessionInfo[] = [
  {
    sessionId: 'dap-1',
    projectId: 'p1',
    projectPath: '/repo',
    configName: 'Debug test: com.acme.ArrayTest#test1',
    status: 'running',
  },
  {
    sessionId: 'dap-2',
    projectId: 'p1',
    projectPath: '/repo',
    configName: 'Debug test: com.other.ArrayTest#test1',
    status: 'stopped',
  },
];

function setup(overrides: Partial<React.ComponentProps<typeof DebugSessionBadge>> = {}) {
  const onSelectSession = vi.fn();
  render(
    <DebugSessionBadge
      sessions={SESSIONS}
      selectedSessionId="dap-1"
      onSelectSession={onSelectSession}
      {...overrides}
    />,
  );
  return { onSelectSession };
}

describe('DebugSessionBadge session selector', () => {
  it('trigger shows the short label without the redundant Debug prefix', () => {
    setup();

    expect(screen.getByRole('combobox', { name: 'Debug session' })).toBeInTheDocument();
    // 徽标只放类简单名 + 方法；标题里的 Debug 已表达种类，不再重复。
    expect(screen.getByText('ArrayTest#test1')).toBeInTheDocument();
    expect(screen.queryByText(/^Debug test:/)).not.toBeInTheDocument();
    expect(screen.queryByText('No session')).not.toBeInTheDocument();
  });

  it('trigger exposes the full label through title (not truncating the only copy)', () => {
    setup();

    expect(screen.getByRole('combobox', { name: 'Debug session' })).toHaveAttribute(
      'title',
      'Running · Debug test: com.acme.ArrayTest#test1',
    );
  });

  it('dropdown items render the full qualified name without truncation', () => {
    setup();

    fireEvent.click(screen.getByRole('combobox', { name: 'Debug session' }));

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    // 同名方法靠包名区分：两项都必须完整，不能都截成 `ArrayTest#test1`。
    expect(options[0]).toHaveTextContent('com.acme.ArrayTest#test1');
    expect(options[1]).toHaveTextContent('com.other.ArrayTest#test1');
    // 下拉里也不重复 Debug 前缀（标题已有）。
    expect(options[0]).not.toHaveTextContent(/^Debug /);
  });

  it('keeps the No session placeholder when there are no sessions', () => {
    setup({ sessions: [], selectedSessionId: null });

    expect(screen.getByText('No session')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Debug session' })).not.toBeInTheDocument();
  });

  it('selects a different session through the accessible list', () => {
    const { onSelectSession } = setup();

    fireEvent.click(screen.getByRole('combobox', { name: 'Debug session' }));
    fireEvent.click(screen.getByRole('option', { name: /com\.other/ }));

    expect(onSelectSession).toHaveBeenCalledWith('dap-2');
  });

  it('shows terminal sessions in the selector without changing the current one', () => {
    setup();

    fireEvent.click(screen.getByRole('combobox', { name: 'Debug session' }));
    expect(screen.getByRole('option', { name: /ArrayTest#test1.*Running/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /ArrayTest#test1.*Stopped/ })).toBeInTheDocument();
  });
});

describe('DebugSessionBadge history deletion', () => {
  const withHistory: DapSessionInfo[] = [
    ...SESSIONS,
    {
      sessionId: 'dap-3',
      projectId: 'p1',
      projectPath: '/repo',
      configName: 'Debug test: com.acme.ArrayTest#test2',
      status: 'terminated',
    },
  ];

  it('renders a remove button only for terminal sessions and deletes without selecting', () => {
    const onDeleteSession = vi.fn();
    const onSelectSession = vi.fn();
    render(
      <DebugSessionBadge
        sessions={withHistory}
        selectedSessionId="dap-1"
        onSelectSession={onSelectSession}
        onDeleteSession={onDeleteSession}
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: 'Debug session' }));
    const removeButtons = screen.getAllByRole('button', { name: /Remove .* from history/ });
    expect(removeButtons).toHaveLength(1);

    fireEvent.click(removeButtons[0]);
    expect(onDeleteSession).toHaveBeenCalledWith('dap-3');
    expect(onSelectSession).not.toHaveBeenCalled();
  });

  it('hides remove buttons when no delete handler is provided', () => {
    setup({ sessions: withHistory });
    fireEvent.click(screen.getByRole('combobox', { name: 'Debug session' }));
    expect(
      screen.queryByRole('button', { name: /Remove .* from history/ }),
    ).not.toBeInTheDocument();
  });
});
