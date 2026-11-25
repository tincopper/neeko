// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  selectBottomPanelOwner,
  useBottomPanelStore,
  type BottomPanelId,
} from '../bottomPanelStore';

const P1 = 'p1' as ProjectId;
const P2 = 'p2' as ProjectId;

/** 当前占用者（测试读口与生产 selector 同一实现，避免测试另写一份判据）。 */
const ownerOf = (projectId: ProjectId | null): BottomPanelId | null =>
  selectBottomPanelOwner(useBottomPanelStore.getState(), projectId);

describe('bottomPanelStore — 单槽占用', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ ownerByProject: {} });
  });

  it('openPanel 把槽位交给该面板', () => {
    useBottomPanelStore.getState().openPanel(P1, 'debug');
    expect(ownerOf(P1)).toBe('debug');
  });

  it('openPanel 幂等：重复打开同一面板不产生第二条记录', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P1, 'problems');
    store.openPanel(P1, 'problems');
    expect(ownerOf(P1)).toBe('problems');
    expect(Object.keys(useBottomPanelStore.getState().ownerByProject)).toEqual([String(P1)]);
  });

  it('互斥：打开另一个面板即接管槽位（结构上不可能并存）', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P1, 'task-console');
    expect(ownerOf(P1)).toBe('task-console');
    store.openPanel(P1, 'problems');
    expect(ownerOf(P1)).toBe('problems');
    store.openPanel(P1, 'debug');
    expect(ownerOf(P1)).toBe('debug');
  });

  it('closePanel 只在占用者是自己时清空（关别人的面板是 no-op）', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P1, 'problems');
    store.closePanel(P1, 'task-console');
    expect(ownerOf(P1)).toBe('problems');
    store.closePanel(P1, 'problems');
    expect(ownerOf(P1)).toBeNull();
  });

  it('closePanel 清空后不残留键（缺省即收起）', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P1, 'debug');
    store.closePanel(P1, 'debug');
    expect(useBottomPanelStore.getState().ownerByProject).toEqual({});
  });

  it('togglePanel 在未占用时打开、占用时收起，且只翻自己的面板', () => {
    const store = useBottomPanelStore.getState();
    store.togglePanel(P1, 'task-console');
    expect(ownerOf(P1)).toBe('task-console');
    // 另一个面板的 toggle 是「切换占用者」，不是「关掉当前」
    store.togglePanel(P1, 'debug');
    expect(ownerOf(P1)).toBe('debug');
    store.togglePanel(P1, 'debug');
    expect(ownerOf(P1)).toBeNull();
  });

  it('按项目记忆：两个项目各自独立，互不影响', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P1, 'task-console');
    store.openPanel(P2, 'problems');
    expect(ownerOf(P1)).toBe('task-console');
    expect(ownerOf(P2)).toBe('problems');
    store.closePanel(P2, 'problems');
    expect(ownerOf(P1)).toBe('task-console');
    expect(ownerOf(P2)).toBeNull();
  });

  it('从未打开过的项目 = 收起（不继承别的项目的占用）', () => {
    useBottomPanelStore.getState().openPanel(P1, 'task-console');
    expect(ownerOf(P2)).toBeNull();
  });

  it('null 项目（无激活项目）恒为收起', () => {
    useBottomPanelStore.getState().openPanel(P1, 'task-console');
    expect(ownerOf(null)).toBeNull();
  });
});
