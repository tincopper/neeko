import { describe, expect, it, vi } from 'vitest';

import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import type { GitBranchRef } from '@/shared/types';

import { buildBranchContextMenuItems } from '../branchContextMenuItems';

/** 取出菜单里的可点项（丢掉分隔线）。 */
function entries(items: ContextMenuItem[]) {
  return items.filter((item): item is Exclude<ContextMenuItem, { separator: true }> => {
    return item.separator !== true;
  });
}

function entry(items: ContextMenuItem[], label: string) {
  const found = entries(items).find((item) => item.label === label);
  if (!found) throw new Error(`menu item not found: ${label}`);
  return found;
}

const devBranch: GitBranchRef = { kind: 'local', name: 'dev' };

function context(overrides: Partial<Parameters<typeof buildBranchContextMenuItems>[0]> = {}) {
  return {
    branch: devBranch,
    currentBranch: 'main',
    onCheckout: vi.fn(),
    onClose: vi.fn(),
    onCopyName: vi.fn(),
    ...overrides,
  };
}

describe('buildBranchContextMenuItems', () => {
  it('enables Checkout on a non-current branch and closes the panel after checkout', () => {
    const ctx = context();
    const checkout = entry(buildBranchContextMenuItems(ctx), 'Checkout');

    expect(checkout.disabled).toBeFalsy();
    checkout.action();
    expect(ctx.onCheckout).toHaveBeenCalledWith(devBranch);
    expect(ctx.onClose).toHaveBeenCalledTimes(1);
  });

  it('disables Checkout on the current branch without inventing an action', () => {
    const checkout = entry(
      buildBranchContextMenuItems(context({ branch: { kind: 'local', name: 'main' } })),
      'Checkout',
    );

    expect(checkout.disabled).toBe(true);
    // 类型层面 `disabled: true` 就不允许带 action —— 不再有「点了没反应」的合法形态。
    expect('action' in checkout).toBe(false);
  });

  it('keeps the unimplemented entries disabled and actionless', () => {
    const items = buildBranchContextMenuItems(context());

    for (const label of [
      'Compare with Current',
      'Merge into Current',
      'Rebase onto Current',
      'Delete',
    ]) {
      const item = entry(items, label);
      expect(item.disabled).toBe(true);
      expect('action' in item).toBe(false);
    }
  });

  it('copies the right-clicked branch name', () => {
    const ctx = context();
    entry(buildBranchContextMenuItems(ctx), 'Copy Name').action();
    expect(ctx.onCopyName).toHaveBeenCalledWith('dev');
  });

  it('groups entries with separators and keeps the order stable', () => {
    const items = buildBranchContextMenuItems(context());
    expect(items.map((item) => (item.separator === true ? '---' : item.label))).toEqual([
      'Checkout',
      '---',
      'Compare with Current',
      'Merge into Current',
      'Rebase onto Current',
      '---',
      'Delete',
      '---',
      'Copy Name',
    ]);
  });
});
