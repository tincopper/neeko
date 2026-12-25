import { fireEvent, render, screen, act } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSave, mockStart, mockDebugEntry, mockRunEntry, debugState } = vi.hoisted(() => {
  const config = { name: 'cfg', type: 'go', request: 'launch' };
  const mockSave = vi.fn(async () => true);
  const mockStart = vi.fn(async () => {});
  const mockDebugEntry = vi.fn(async () => {});
  const mockRunEntry = vi.fn();
  return {
    mockSave,
    mockStart,
    mockDebugEntry,
    mockRunEntry,
    debugState: {
      configs: [config],
      entries: [],
      selectedConfigName: 'cfg',
      loadConfigs: vi.fn(async () => {}),
      selectConfig: vi.fn(),
      addConfig: vi.fn(async () => {}),
      updateConfig: vi.fn(async () => {}),
      deleteConfig: vi.fn(async () => {}),
      start: mockStart,
      debugEntry: mockDebugEntry,
      runEntry: mockRunEntry,
      stop: vi.fn(async () => {}),
      subscribeEvents: vi.fn(async () => () => {}),
      clearError: vi.fn(),
      launchingProjects: {},
      buildProgressByProject: {},
    },
  };
});

vi.mock('@/shared/contexts', () => ({ useRunPreflight: () => mockSave }));
vi.mock('@/features/runner/store/debugStore', () => ({ useDebugStore: () => debugState }));
vi.mock('@/features/runner/hooks/useDebugSessionLifecycle', () => ({
  useDebugSessionLifecycle: () => {},
}));
vi.mock('@/features/runner/hooks/useVisibleDebugSession', () => ({
  useVisibleDebugSession: () => null,
}));
vi.mock('../LaunchConfigDialog', () => ({ default: () => null }));
vi.mock('../DebugRunDropdown', async () => {
  const React = await import('react');
  return {
    default: (props: {
      onDebugEntry: (entry: { name: string }) => void;
      onRunEntry: (e: React.MouseEvent, entry: { name: string }) => void;
    }) =>
      React.createElement(
        'div',
        null,
        React.createElement(
          'button',
          { type: 'button', onClick: () => props.onDebugEntry({ name: 'e1' }) },
          'debug-entry',
        ),
        React.createElement(
          'button',
          { type: 'button', onClick: (e) => props.onRunEntry(e, { name: 'e1' }) },
          'run-entry',
        ),
      ),
  };
});

import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import { flushMicrotasks } from '@/testing/async';

import DebugRunButton from '../DebugRunButton';

beforeEach(() => {
  mockSave.mockReset().mockResolvedValue(true);
  mockStart.mockReset();
  mockDebugEntry.mockReset();
  mockRunEntry.mockReset();
  debugState.clearError.mockReset();
  useProjectStore.setState({
    activeProjectId: 'p1' as never,
    activeProject: { id: 'p1', name: 'Proj' } as never,
  });
  useWorkspaceStore.getState().setActiveWorkspace('p1', null);
});

describe('DebugRunButton preflight gate', () => {
  it('blocks start when saving dirty files fails', async () => {
    mockSave.mockResolvedValue(false);
    render(<DebugRunButton />);

    fireEvent.click(screen.getByTitle(/^Debug:/));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockSave).toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('blocks debugEntry when saving dirty files fails', async () => {
    mockSave.mockResolvedValue(false);
    render(<DebugRunButton />);

    fireEvent.click(screen.getByTitle('Launch configurations & entries'));
    fireEvent.click(screen.getByText('debug-entry'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockSave).toHaveBeenCalled();
    expect(mockDebugEntry).not.toHaveBeenCalled();
  });

  it('blocks runEntry when saving dirty files fails', async () => {
    mockSave.mockResolvedValue(false);
    render(<DebugRunButton />);

    fireEvent.click(screen.getByTitle('Launch configurations & entries'));
    fireEvent.click(screen.getByText('run-entry'));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockSave).toHaveBeenCalled();
    expect(mockRunEntry).not.toHaveBeenCalled();
  });

  it('starts in the same workspace after a successful save', async () => {
    render(<DebugRunButton />);

    fireEvent.click(screen.getByTitle(/^Debug:/));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockStart).toHaveBeenCalledWith(
      'p1',
      null,
      expect.objectContaining({ projectId: 'p1', worktreePath: null }),
    );
  });

  it('blocks start when the workspace changes while saving', async () => {
    mockSave.mockImplementation(async () => {
      useWorkspaceStore.getState().setActiveWorkspace('p1', '/repo/.worktrees/other');
      return true;
    });
    render(<DebugRunButton />);

    fireEvent.click(screen.getByTitle(/^Debug:/));

    await act(async () => {
      await flushMicrotasks();
    });
    expect(mockSave).toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
  });
});
