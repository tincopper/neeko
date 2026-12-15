// @vitest-environment node
/**
 * 领域层投影契约（`src/shared/ui-scope/`）。
 *
 * **变异验证（本轮实做，结论记录）**：把 `selectContext` 的兜底链插一级「回退到任一已有项目的
 * 真值」（`own || state.byProject[Object.keys(state.byProject)[0]] || initialContext`），单文件
 * 跑出 **5 条红**：`缺该项目的键 → 返 initialContext`、`未登记的项目…（A4 锚点）`、
 * `无激活项目 → 用 initialContext 的 zones`、以及底部槽的两条「从未打开过」。改回两级兜底即
 * 全绿。⇒ 这组断言真的能拦住症状 1 的实现形态（缺键 = 默认），不是恒绿的门面。
 */
import { describe, expect, it } from 'vitest';

import { panelView, tabHostView, type DockPlacement } from '@/shared/dock';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { emptyContext } from '../context';
import {
  selectBottomPanelLocked,
  selectBottomPanelOwner,
  selectContext,
  selectDockLayoutState,
} from '../scope';
import type { ProjectUiContext, UiViewState } from '../types';

const PROJECTS = panelView('projects');
const FILES = panelView('files');
const GIT_CONTROL = panelView('gitControl');
const RIGHT_TAB_HOST = tabHostView('right');

const PROJECT_A = 'proj-a' as ProjectId;
const PROJECT_B = 'proj-b' as ProjectId;

/** A：右栏前台打开 Files，底部被 Debug 占着，且用户关过（否决位）。 */
const CONTEXT_A: ProjectUiContext = {
  zones: {
    left: { expanded: true, activeView: PROJECTS },
    right: { expanded: true, activeView: FILES },
  },
  bottomPanel: 'debug',
  bottomPanelLocked: true,
};

/** B：右栏前台是 tab 宿主，左栏收起，底部全收起。 */
const CONTEXT_B: ProjectUiContext = {
  zones: {
    left: { expanded: false, activeView: PROJECTS },
    right: { expanded: true, activeView: RIGHT_TAB_HOST },
  },
  bottomPanel: null,
  bottomPanelLocked: false,
};

/** 与 A / B 都不同：用来证明「缺键取的是 initialContext」而不是「取了某个已有项目」。 */
const INITIAL_CONTEXT: ProjectUiContext = {
  zones: {
    left: { expanded: true, activeView: PROJECTS },
    right: { expanded: false, activeView: GIT_CONTROL },
  },
  bottomPanel: 'task-console',
  bottomPanelLocked: false,
};

const PLACEMENTS: Record<string, DockPlacement> = {};

function makeState(overrides: Partial<UiViewState> = {}): UiViewState {
  return {
    placements: PLACEMENTS,
    viewSizes: {},
    leftSlotSize: 18,
    byProject: { [PROJECT_A]: CONTEXT_A, [PROJECT_B]: CONTEXT_B },
    initialContext: INITIAL_CONTEXT,
    ...overrides,
  };
}

describe('emptyContext — R2「缺键 = 默认」的唯一实现点', () => {
  it('左栏 = projects 且展开，右栏 = 收起', () => {
    const context = emptyContext();

    expect(context.zones.left).toEqual({ expanded: true, activeView: PROJECTS });
    expect(context.zones.right).toEqual({ expanded: false, activeView: null });
  });

  it('底部无占用、无否决位', () => {
    const context = emptyContext();

    expect(context.bottomPanel).toBeNull();
    expect(context.bottomPanelLocked).toBe(false);
  });

  it('每次调用返回新对象（调用方可以就地改而不污染全局默认）', () => {
    const first = emptyContext();
    const second = emptyContext();

    expect(first).not.toBe(second);
    expect(first.zones).not.toBe(second.zones);
    expect(first).toEqual(second);
  });
});

describe('selectContext — 两级兜底链', () => {
  it('有该项目真值 → 返真值（不混入 initialContext）', () => {
    const state = makeState();

    expect(selectContext(state, PROJECT_A)).toBe(CONTEXT_A);
    expect(selectContext(state, PROJECT_B)).toBe(CONTEXT_B);
  });

  it('缺该项目的键 → 返 initialContext（不是继承任何已有项目）', () => {
    const state = makeState();

    expect(selectContext(state, 'proj-never-opened' as ProjectId)).toBe(INITIAL_CONTEXT);
  });

  it('未登记的项目取 initialContext，不继承别的项目的现场（A4 / 变异验证锚点）', () => {
    const state = makeState();
    const context = selectContext(state, 'proj-never-opened' as ProjectId);

    expect(context.zones).not.toBe(CONTEXT_A.zones);
    expect(context.zones.right.activeView).toBe(GIT_CONTROL);
  });

  it('byProject 与 initialContext 都没有 → emptyContext()（无第三级兜底）', () => {
    const state = makeState({ byProject: {}, initialContext: undefined });

    expect(selectContext(state, PROJECT_A)).toEqual(emptyContext());
  });

  it('initialContext 悬空（缺字段）时仍取 emptyContext()', () => {
    const state = makeState({ byProject: {}, initialContext: null as never });

    expect(selectContext(state, PROJECT_A)).toEqual(emptyContext());
  });
});

describe('selectDockLayoutState — 交给纯 reducer 的单项目投影', () => {
  it('placements 逐字来自 state，zones 来自该项目', () => {
    const state = makeState();
    const layout = selectDockLayoutState(state, PROJECT_B);

    expect(layout.placements).toBe(PLACEMENTS);
    expect(layout.zones).toBe(CONTEXT_B.zones);
  });

  it('两个项目的 zones 互不覆盖（同一次调用序列里各自稳定）', () => {
    const state = makeState();

    expect(selectDockLayoutState(state, PROJECT_A).zones.right.activeView).toBe(FILES);
    expect(selectDockLayoutState(state, PROJECT_B).zones.right.activeView).toBe(RIGHT_TAB_HOST);
    expect(selectDockLayoutState(state, PROJECT_A).zones.right.activeView).toBe(FILES);
  });

  it('无激活项目 → 用 initialContext 的 zones（不抛、不返回 undefined）', () => {
    const state = makeState();

    expect(selectDockLayoutState(state, null).zones).toBe(INITIAL_CONTEXT.zones);
  });
});

describe('selectBottomPanelOwner / selectBottomPanelLocked', () => {
  it('有项目 → 该项目自己的占用与否决位', () => {
    const state = makeState();

    expect(selectBottomPanelOwner(state, PROJECT_A)).toBe('debug');
    expect(selectBottomPanelLocked(state, PROJECT_A)).toBe(true);
    expect(selectBottomPanelOwner(state, PROJECT_B)).toBeNull();
    expect(selectBottomPanelLocked(state, PROJECT_B)).toBe(false);
  });

  it('从未打开过的项目走的是 initialContext，不是某个已有项目的值', () => {
    const state = makeState();

    // 夹具故意给 INITIAL_CONTEXT.bottomPanel 一个非 null 值，好让「走的是哪一级兜底」可见。
    // 生产里它恒为 null：`emptyContext()` 与 `migrateFromV6` 都写 null。
    expect(selectBottomPanelOwner(state, 'proj-new' as ProjectId)).toBe('task-console');
    expect(selectBottomPanelLocked(state, 'proj-new' as ProjectId)).toBe(false);
  });

  it('生产形态（initialContext 由 emptyContext 构成）：从未打开过的项目 = 收起', () => {
    const state = makeState({ initialContext: emptyContext() });

    expect(selectBottomPanelOwner(state, 'proj-new' as ProjectId)).toBeNull();
    expect(selectBottomPanelLocked(state, 'proj-new' as ProjectId)).toBe(false);
  });

  it('projectId 为 null → null / false（刻意不吃 initialContext 的底部值）', () => {
    const state = makeState();

    expect(selectBottomPanelOwner(state, null)).toBeNull();
    expect(selectBottomPanelLocked(state, null)).toBe(false);
  });
});
