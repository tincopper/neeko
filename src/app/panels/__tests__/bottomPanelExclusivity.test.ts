// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { useBottomPanelStore, type BottomPanelId } from '@/shared/store/bottomPanelStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 底部固定面板的**互斥与按项目记忆**契约（PRD AC1/AC2/AC3 的纯状态层证据）。
 *
 * 渲染侧的对应证据在 `src/app/panels/__tests__/PanelHost.test.tsx`（同一时刻只挂载一个面板）；
 * 本文件钉的是「为什么结构上不可能并存」—— 槽位是单值映射。
 *
 * 三个面板的写入方（taskStore / debugStore / lsp 域）都只是这个 store 的调用者，
 * 所以这里用真实 store 覆盖全部两两组合与轮转，不需要 mock 任一 feature。
 */

const P_A = 'proj-a' as ProjectId;
const P_B = 'proj-b' as ProjectId;

const PANELS: BottomPanelId[] = ['task-console', 'debug', 'problems'];

const ownerOf = (projectId: ProjectId): BottomPanelId | null =>
  useBottomPanelStore.getState().ownerByProject[projectId] ?? null;

/** 当前项目「可见的面板集合」—— 渲染闸门只看这一个值，故长度恒 ≤ 1。 */
const visiblePanels = (projectId: ProjectId): BottomPanelId[] => {
  const owner = ownerOf(projectId);
  return owner ? [owner] : [];
};

describe('底部面板互斥（AC1）', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ ownerByProject: {} });
  });

  it('任意两两组合：后打开者接管，前一个不可见', () => {
    for (const first of PANELS) {
      for (const second of PANELS) {
        if (first === second) continue;
        useBottomPanelStore.setState({ ownerByProject: {} });
        const store = useBottomPanelStore.getState();
        store.openPanel(P_A, first);
        store.openPanel(P_A, second);
        expect(visiblePanels(P_A)).toEqual([second]);
      }
    }
  });

  it('三者轮转：每一轮都恰好一个面板可见', () => {
    const store = useBottomPanelStore.getState();
    for (const panel of [...PANELS, ...PANELS]) {
      store.openPanel(P_A, panel);
      expect(visiblePanels(P_A)).toEqual([panel]);
      expect(visiblePanels(P_A).length).toBe(1);
    }
  });

  it('反复打开同一面板不会出现两个（幂等）', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P_A, 'debug');
    store.openPanel(P_A, 'debug');
    expect(visiblePanels(P_A)).toEqual(['debug']);
  });
});

describe('按项目记忆（AC2 / AC3）', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ ownerByProject: {} });
  });

  it('切到从未打开过面板的项目 → 全部收起；切回 → 恢复', () => {
    useBottomPanelStore.getState().openPanel(P_A, 'task-console');

    // 切到 B（B 从未打开过任何面板）
    expect(visiblePanels(P_B)).toEqual([]);
    // 切回 A
    expect(visiblePanels(P_A)).toEqual(['task-console']);
  });

  it('两个项目各自记住自己的面板，互不影响', () => {
    const store = useBottomPanelStore.getState();
    store.openPanel(P_A, 'task-console');
    store.openPanel(P_B, 'problems');

    expect(visiblePanels(P_A)).toEqual(['task-console']);
    expect(visiblePanels(P_B)).toEqual(['problems']);

    // A 换面板不影响 B
    store.openPanel(P_A, 'debug');
    expect(visiblePanels(P_A)).toEqual(['debug']);
    expect(visiblePanels(P_B)).toEqual(['problems']);

    // 关掉 B 不影响 A
    store.closePanel(P_B, 'problems');
    expect(visiblePanels(P_B)).toEqual([]);
    expect(visiblePanels(P_A)).toEqual(['debug']);
  });

  it('在 B 里关掉 A 占着的面板是 no-op（关闭动作按项目隔离）', () => {
    useBottomPanelStore.getState().openPanel(P_A, 'task-console');
    // 关 B 的 task-console（B 根本没占用）不得动到 A
    useBottomPanelStore.getState().closePanel(P_B, 'task-console');
    expect(visiblePanels(P_A)).toEqual(['task-console']);
    expect(visiblePanels(P_B)).toEqual([]);
  });
});
