import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { GitRefEntry } from '@/features/git/types';

import { RefRow } from '../RefTreeParts';

function setup(entry: GitRefEntry) {
  const onSelect = vi.fn();
  const onBranchContextMenu = vi.fn();
  render(
    <RefRow
      entry={entry}
      label={entry.name}
      depth={0}
      selected={false}
      isCurrentBranch={false}
      aheadBehind={null}
      onSelect={onSelect}
      onBranchContextMenu={onBranchContextMenu}
      testId="ref-row-test"
    />,
  );
  return { onSelect, onBranchContextMenu, row: screen.getByTestId('ref-row-test') };
}

function dispatchContextMenu(row: HTMLElement, clientX = 12, clientY = 34): MouseEvent {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
  });
  row.dispatchEvent(event);
  return event;
}

describe('RefRow branch context menu', () => {
  it('branch rows fire the callback with coordinates, suppress the native menu, and never select', () => {
    const entry: GitRefEntry = { name: 'feature/x', kind: 'local', target_hash: 'b' };
    const { row, onSelect, onBranchContextMenu } = setup(entry);
    const event = dispatchContextMenu(row, 40, 50);
    expect(onBranchContextMenu).toHaveBeenCalledWith(entry, { x: 40, y: 50 });
    expect(onSelect).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('remote rows fire the callback too (gate excludes tags only)', () => {
    const entry: GitRefEntry = { name: 'origin/main', kind: 'remote', target_hash: 'a' };
    const { row, onBranchContextMenu } = setup(entry);
    dispatchContextMenu(row);
    expect(onBranchContextMenu).toHaveBeenCalledWith(entry, { x: 12, y: 34 });
  });

  it('tag rows attach no handler: no callback, no select, native menu not suppressed', () => {
    const entry: GitRefEntry = { name: 'v1.0.0', kind: 'tag', target_hash: 'd' };
    const { row, onSelect, onBranchContextMenu } = setup(entry);
    const event = dispatchContextMenu(row);
    expect(onBranchContextMenu).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
