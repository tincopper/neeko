import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  selectBottomPanelLocked,
  selectBottomPanelOwner,
  selectDockLayoutState,
} from '@/shared/ui-scope';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import {
  DEFAULT_ZONE_SIZE_PERCENT,
  DOCK_VIEW_META,
  MIN_ZONE_SIZE_PERCENT,
  appViewKey,
  panelView,
  slotViews,
  tabHostView,
} from '../../dock';
import { isAppView, useAppViewStore } from '../appViewStore';
import { useProjectStore } from '../projectStore';
import {
  createDefaultUiSnapshot,
  migrateFromV5,
  migrateFromV6,
  sanitizeUiSnapshot,
  useUiStateStore,
} from '../uiStateStore';

/**
 * 用例的「当前项目」。zone 类 action 的项目身份由 store 内部解析 `activeProjectId`
 * （design §5：全部调用点都作用于当前 UI），所以测试必须像真实组合根那样先立一个项目。
 */
const PROJECT = 'proj-test' as ProjectId;
const OTHER_PROJECT = 'proj-other' as ProjectId;

/**
 * 生产读口：多项目快照 → 单项目布局。测试**不另写一份判据**（否则投影漂移测不出来）。
 */
function layoutOf(projectId: ProjectId | null = PROJECT) {
  return selectDockLayoutState(useUiStateStore.getState(), projectId);
}

/** 当前项目的 zone 运行态（旧 `state.zones` 的对应读者）。 */
function zones() {
  return layoutOf().zones;
}

/**
 * 注入三类「P0 声明表里刻意还没落地」的视图行，用来钉住 store action 层的能力校验
 * 与分支（P1/P2 才会真的加行，但校验不能等到那时才第一次被跑到）：
 *
 * - `appView:mysteryTab`：activation 声称 appView，值却非法（保留旧 `openAs:'tab'` 负例的防护思路）
 * - `tabHost:right`：`movable:false`（G5：宿主固定在自己的槽）
 * - `tabKind:agent-chat`：`openTab`（P0 无 tab 端口 → 点击必须是 no-op）
 *
 * 工厂里用字面量而不是 import 的 mint：`vi.mock` 会被提升到 import 之前。
 */
vi.mock('../../dock/panelMeta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../dock/panelMeta')>();
  return {
    ...actual,
    DOCK_VIEW_META: {
      ...actual.DOCK_VIEW_META,
      'appView:mysteryTab': {
        view: 'appView:mysteryTab',
        host: 'none',
        activation: { kind: 'appView', view: 'mysteryTab' },
        defaultSlot: 'left',
        defaultOrder: 99,
      },
      'tabHost:right': {
        view: 'tabHost:right',
        host: 'tabHost',
        activation: { kind: 'toggleZone' },
        defaultSlot: 'right',
        defaultOrder: 98,
        movable: false,
      },
      'tabKind:agent-chat': {
        view: 'tabKind:agent-chat',
        host: 'none',
        activation: { kind: 'openTab', tabKind: 'agent-chat' },
        defaultSlot: 'right',
        defaultOrder: 97,
      },
    },
  };
});

const PROJECTS = panelView('projects');
const FILES = panelView('files');
const LIBRARY = appViewKey('library');
const TASKS = appViewKey('tasks');
const MYSTERY = appViewKey('mysteryTab');
const TAB_HOST = 'tabHost:right' as never;

/** 每个用例从「声明表 → 默认布局」重建基线（不手抄默认值，避免测试固化一份过期事实）。 */
function resetStores() {
  useAppViewStore.setState({ appView: 'normal' });
  useProjectStore.setState({ activeProjectId: PROJECT });
  useUiStateStore.setState({ ...createDefaultUiSnapshot(), leftZoneExpandedBeforeLibrary: null });
}

beforeEach(() => {
  localStorage.clear();
  resetStores();
});

describe('uiStateStore — 落位是唯一真源（G3）', () => {
  it('声明表里每个视图都有一条落位，且默认槽来自 meta', () => {
    const { placements } = useUiStateStore.getState();

    for (const [view, meta] of Object.entries(DOCK_VIEW_META)) {
      expect(placements[view]?.view).toBe(view);
      expect(placements[view].slot).toBe(meta.defaultSlot);
    }
  });

  it('每槽 order 归一化为 0..n-1（order 是槽内相对序，不是全局序）', () => {
    const state = useUiStateStore.getState();

    for (const slot of ['left', 'right'] as const) {
      const orders = Object.values(state.placements)
        .filter((p) => p.slot === slot)
        .map((p) => p.order)
        .sort((a, b) => a - b);
      expect(orders).toEqual(orders.map((_, index) => index));
    }
  });

  it('默认前台 = 各槽首个落位（左 projects / 右 files）', () => {
    expect(zones().left).toEqual({ expanded: true, activeView: PROJECTS });
    expect(zones().right).toEqual({ expanded: false, activeView: FILES });
  });
});

describe('uiStateStore — Library（中心视图入口）', () => {
  it('library 有落位（图标在左栏）但主机是 none：不进 zone', () => {
    expect(useUiStateStore.getState().placements[LIBRARY].slot).toBe('left');
    expect(DOCK_VIEW_META[LIBRARY].host).toBe('none');
  });

  it('打开 library：切 appView、收起左栏并记住展开态', () => {
    useUiStateStore.getState().toggleView(LIBRARY);

    expect(useAppViewStore.getState().appView).toBe('library');
    expect(zones().left.expanded).toBe(false);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBe(true);
  });

  it('Library 打开时激活 zone 视图：先退出中心视图，不留「中心是 Library 但左栏展开」', () => {
    useUiStateStore.getState().toggleView(LIBRARY);
    expect(useAppViewStore.getState().appView).toBe('library');
    expect(zones().left.expanded).toBe(false);

    useUiStateStore.getState().activateView(TAB_HOST);

    // 激活 dock 视图 = 离开全宽中心视图（与 toggleView 同一语义）
    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().right.expanded).toBe(true);
    expect(zones().right.activeView).toBe(TAB_HOST);
  });

  it('关闭 library：恢复记住的左栏展开态', () => {
    useUiStateStore.getState().toggleView(LIBRARY);
    useUiStateStore.getState().toggleView(LIBRARY);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left.expanded).toBe(true);
  });

  it('打开前左栏已收起：关闭后仍保持收起', () => {
    useUiStateStore.getState().setSlotExpanded('left', false);

    useUiStateStore.getState().toggleView(LIBRARY);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBe(false);

    useUiStateStore.getState().toggleView(LIBRARY);
    expect(zones().left.expanded).toBe(false);
  });

  it('打开 dock 面板会退出 library 视图并恢复左栏', () => {
    useUiStateStore.getState().toggleView(LIBRARY);
    expect(useAppViewStore.getState().appView).toBe('library');

    useUiStateStore.getState().toggleView(FILES);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left.expanded).toBe(true);
    expect(zones().right.expanded).toBe(true); // files 被激活
  });

  it('声明表里的 AppView 非法时忽略（防御，不把 appViewStore 推到未知值）', () => {
    useUiStateStore.getState().toggleView(MYSTERY);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left.expanded).toBe(true);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBeNull();
  });

  it('openTab 类入口在 P0 是 no-op（tab 端口属于 app 层，P2 才接）', () => {
    const before = useUiStateStore.getState();
    const zonesBefore = zones();

    useUiStateStore.getState().toggleView('tabKind:agent-chat' as never);

    expect(useUiStateStore.getState().placements).toBe(before.placements);
    expect(zones()).toBe(zonesBefore);
    expect(useAppViewStore.getState().appView).toBe('normal');
  });

  it('未知视图 → 状态不变', () => {
    const zonesBefore = zones();
    useUiStateStore.getState().toggleView(panelView('ghost'));

    expect(zones()).toBe(zonesBefore);
  });
});

describe('uiStateStore — 中心独占态的进出（library）', () => {
  /**
   * 「谁独占中心」是 `DOCK_VIEW_META.centerTakeover` 的数据位，进出由**前后状态之差**驱动。
   *
   * 这里钉的是曾经漏掉的那条路：`library → tasks` 是**一步** appView 切换，
   * 按「目标是不是 library」分支的写法会让两个分支都不进 —— 左栏永久收起，
   * 且 `leftZoneExpandedBeforeLibrary` 悬空（下次进入时被覆写成已收起）。
   */
  it('library → tasks：左栏恢复展开，记账归零（不留悬空副本）', () => {
    useUiStateStore.getState().toggleView(LIBRARY);
    expect(zones().left.expanded).toBe(false);

    useUiStateStore.getState().toggleView(TASKS);

    expect(useAppViewStore.getState().appView).toBe('tasks');
    expect(zones().left.expanded).toBe(true);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBeNull();
  });

  it('library → tasks → 关 tasks：仍是展开（不会被二次收起）', () => {
    useUiStateStore.getState().toggleView(LIBRARY);
    useUiStateStore.getState().toggleView(TASKS);
    useUiStateStore.getState().toggleView(TASKS);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left.expanded).toBe(true);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBeNull();
  });

  it('library 往返之后仍能恢复「进入前是收起的」', () => {
    useUiStateStore.getState().setSlotExpanded('left', false);

    useUiStateStore.getState().toggleView(LIBRARY);
    useUiStateStore.getState().toggleView(TASKS);
    useUiStateStore.getState().toggleView(LIBRARY);
    useUiStateStore.getState().toggleView(LIBRARY);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left.expanded).toBe(false);
  });

  it('重复进入不覆盖记账（幂等：已在独占态再 enter 不改写保存的展开态）', () => {
    useUiStateStore.getState().toggleView(LIBRARY);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBe(true);

    // 直接再进一次（模拟任何未来新增的调用路径）
    useUiStateStore.getState().enterCenterView();
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBe(true);
  });
});

describe('uiStateStore — tasks（中心分栏，左栏保持）', () => {
  /**
   * tasks 与 library 的分野：library 是**中心全宽视图**（打开收左栏、关闭恢复，
   * `enterCenterView/exitCenterView` 唯一写入口）；tasks 是「工作区 │ 看板」的中心分栏
   * —— 看板按项目存数据，收起左栏等于让用户看不见自己在看哪个项目的工作项
   * （panelMeta tasks 声明行的注释意图，2026-11-22 起在 store 分支兑现）。
   */
  it('打开 tasks：切 appView，左栏保持展开（不收起）', () => {
    useUiStateStore.getState().toggleView(TASKS);

    expect(useAppViewStore.getState().appView).toBe('tasks');
    expect(zones().left.expanded).toBe(true);
    expect(useUiStateStore.getState().leftZoneExpandedBeforeLibrary).toBeNull();
  });

  it('关闭 tasks：回到 normal，左栏状态不变（没收过也无须恢复）', () => {
    useUiStateStore.getState().toggleView(TASKS);
    useUiStateStore.getState().toggleView(TASKS);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left.expanded).toBe(true);
  });

  it('打开 tasks 前左栏已收起：保持收起（尊重用户的折叠，不强制展开）', () => {
    useUiStateStore.getState().setSlotExpanded('left', false);

    useUiStateStore.getState().toggleView(TASKS);

    expect(useAppViewStore.getState().appView).toBe('tasks');
    expect(zones().left.expanded).toBe(false);
  });

  it('打开 dock 面板不退出 tasks（它是与工作区并存的侧分栏，不是独占中心）', () => {
    useUiStateStore.getState().toggleView(TASKS);
    expect(useAppViewStore.getState().appView).toBe('tasks');

    useUiStateStore.getState().toggleView(FILES);

    expect(useAppViewStore.getState().appView).toBe('tasks');
    expect(zones().right.activeView).toBe(FILES);
  });
});

describe('uiStateStore — toggle/activate 框架契约', () => {
  it('normal 下点已展开的面板 → 收起（toggle-off 仅当前可见时成立）', () => {
    useUiStateStore.getState().toggleView(PROJECTS);

    expect(zones().left.expanded).toBe(false);
  });

  it('Library 中点 Projects → 退出并展开（不反转为收起）', () => {
    useUiStateStore.getState().toggleView(LIBRARY);

    useUiStateStore.getState().toggleView(PROJECTS);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().left).toEqual({ expanded: true, activeView: PROJECTS });
  });

  it('Library 中点右栏已展开面板 → 保持展开（不 toggle 关掉）', () => {
    useUiStateStore.getState().activateView(FILES);
    useUiStateStore.getState().toggleView(LIBRARY);

    useUiStateStore.getState().toggleView(FILES);

    expect(useAppViewStore.getState().appView).toBe('normal');
    expect(zones().right).toEqual({ expanded: true, activeView: FILES });
  });

  it('dock 面板不驱动 appView', () => {
    useUiStateStore.getState().toggleView(PROJECTS);
    useUiStateStore.getState().activateView(PROJECTS);

    expect(useAppViewStore.getState().appView).toBe('normal');
  });
});

describe('uiStateStore.moveView — 能力校验在 action 层（G5）', () => {
  it('G5：不可移动的视图（tabHost）被拒，状态原样不动', () => {
    const before = useUiStateStore.getState();
    const zonesBefore = zones();

    expect(before.moveView(TAB_HOST, 'left')).toBe(false);

    expect(useUiStateStore.getState().placements).toBe(before.placements);
    expect(zones()).toBe(zonesBefore);
  });

  it('未知视图 / 非法槽位 → false', () => {
    expect(useUiStateStore.getState().moveView(panelView('ghost'), 'left')).toBe(false);
    expect(useUiStateStore.getState().moveView(FILES, 'top' as never)).toBe(false);
  });

  it('跨槽移动：落位与 zone 前台同时更新（不可能只改一半）', () => {
    expect(useUiStateStore.getState().moveView(PROJECTS, 'right', 0)).toBe(true);

    const state = useUiStateStore.getState();
    expect(state.placements[PROJECTS]).toMatchObject({ slot: 'right', order: 0 });
    expect(zones().right).toEqual({ expanded: true, activeView: PROJECTS });
    // 源槽前台改指邻位（projects 原在位置 0 → 新的第 0 项），且必须仍在槽内（G4 永不悬挂）
    const remainingLeft = slotViews(layoutOf(), 'left');
    expect(remainingLeft).not.toContain(PROJECTS);
    expect(zones().left.activeView).toBe(remainingLeft[0]);
  });

  it('同位置 → false（幂等：不改状态也不触发订阅）', () => {
    expect(useUiStateStore.getState().moveView(FILES, 'right', 0)).toBe(false);
  });

  it('host:none 的视图换栏：只改图标落位，不把目标槽前台指向「无内容」的视图', () => {
    const before = useUiStateStore.getState();
    const rightBefore = zones().right;

    expect(before.moveView(LIBRARY, 'right', 0)).toBe(true);

    // 落位确实移动了（图标换到右栏）
    expect(useUiStateStore.getState().placements[LIBRARY]).toMatchObject({
      slot: 'right',
      order: 0,
    });
    // 右槽运行态原样：拖的是 Library 图标，不该顺带把右槽展开并顶掉 files 前台
    expect(zones().right).toBe(rightBefore);
    // 源（左）槽前台就地改指邻位，不悬挂（applyMove 的修复不能被覆盖）
    const leftViews = slotViews(layoutOf(), 'left');
    expect(leftViews).not.toContain(LIBRARY);
    expect(zones().left.activeView).toBe(leftViews[0]);
  });
});

describe('uiStateStore — 容器不上工具栏（D10）', () => {
  it('默认态：两个槽位宿主的 onBar 都是 false（工具栏那列只放功能入口）', () => {
    const { placements } = useUiStateStore.getState();
    for (const view of [tabHostView('left'), tabHostView('right')]) {
      expect(placements[view].onBar).toBe(false);
    }
  });

  it('sanitize：快照里写成 true 也强制丢弃（否则删掉的图标会自己回来）', () => {
    const saved = createDefaultUiSnapshot();
    const dirty = {
      ...saved,
      placements: {
        ...saved.placements,
        [tabHostView('right')]: { ...saved.placements[tabHostView('right')], onBar: true },
      },
    };

    expect(sanitizeUiSnapshot(dirty).placements[tabHostView('right')].onBar).toBe(false);
  });

  it('setViewOnBar 对容器是 no-op（能力校验在 action 层）', () => {
    const before = useUiStateStore.getState().placements;

    useUiStateStore.getState().setViewOnBar(tabHostView('right'), true);

    expect(useUiStateStore.getState().placements).toBe(before);
  });
});

describe('uiStateStore 其它 mutator', () => {
  it('setSlotExpanded：同值不改引用', () => {
    const before = zones().left.expanded;
    useUiStateStore.getState().setSlotExpanded('left', before);
    expect(zones().left.expanded).toBe(before);

    useUiStateStore.getState().setSlotExpanded('right', true);
    expect(zones().right.expanded).toBe(true);
  });

  it('setViewOnBar：取消钉住只改 onBar', () => {
    useUiStateStore.getState().setViewOnBar(FILES, false);

    const state = useUiStateStore.getState();
    expect(state.placements[FILES].onBar).toBe(false);
    expect(state.placements[FILES].slot).toBe('right');
  });

  it('setViewSize：clamp 到 MIN_ZONE_SIZE_PERCENT，同值不写', () => {
    useUiStateStore.getState().setViewSize(FILES, 3);
    expect(useUiStateStore.getState().viewSizes[FILES]).toBe(MIN_ZONE_SIZE_PERCENT);

    const sizes = useUiStateStore.getState().viewSizes;
    useUiStateStore.getState().setViewSize(FILES, MIN_ZONE_SIZE_PERCENT);
    expect(useUiStateStore.getState().viewSizes).toBe(sizes);
  });

  it('setLeftSlotSize', () => {
    useUiStateStore.getState().setLeftSlotSize(22);
    expect(useUiStateStore.getState().leftSlotSize).toBe(22);
  });
});

describe('uiStateStore sanitize — 坏输入必须被吞掉，不炸不空白（G6）', () => {
  it('未知视图 / 非法槽位 / 非有限 order / 非法 onBar 全部回默认', () => {
    const snapshot = sanitizeUiSnapshot({
      placements: {
        // 未知视图：声明表里没有 → 整条丢弃
        'panel:ghost': { view: 'panel:ghost', slot: 'left', order: 0, onBar: true },
        // 非法槽位 + NaN order + 非 boolean onBar
        [FILES]: { view: FILES, slot: 'top', order: Number.NaN, onBar: 'yes' },
      },
      initialContext: {
        zones: {
          left: { expanded: false, activeView: 'panel:ghost' },
          right: { expanded: 'nope', activeView: FILES },
        },
      },
      viewSizes: { [panelView('browser')]: 2, 'panel:ghost': 30, [FILES]: Number.NaN },
      leftSlotSize: Number.POSITIVE_INFINITY,
    });

    expect(snapshot.placements['panel:ghost']).toBeUndefined();
    expect(snapshot.placements[FILES]).toMatchObject({ slot: 'right', onBar: true });
    // 展开态按快照如实保留（v6 的「左槽强制展开」特判已随项目级上下文删除）；
    // 悬挂的前台回落到槽内首个
    expect(snapshot.initialContext.zones.left).toEqual({ expanded: false, activeView: PROJECTS });
    expect(snapshot.initialContext.zones.right).toEqual({ expanded: false, activeView: FILES });
    // 尺寸键必须能在声明表查到，且 clamp 到下限；NaN 丢弃
    expect(snapshot.viewSizes).toEqual({ [panelView('browser')]: MIN_ZONE_SIZE_PERCENT });
    expect(snapshot.leftSlotSize).toBe(DEFAULT_ZONE_SIZE_PERCENT);
  });

  it('缺字段（空对象 / 非对象）→ 完整默认布局', () => {
    for (const input of [undefined, null, 42, 'oops', {}, { placements: [] }]) {
      const snapshot = sanitizeUiSnapshot(input);
      expect(Object.keys(snapshot.placements).sort()).toEqual(Object.keys(DOCK_VIEW_META).sort());
      expect(snapshot.initialContext.zones.left.expanded).toBe(true);
      expect(snapshot.initialContext.zones.right.expanded).toBe(false);
    }
  });

  it('createDefaultUiSnapshot 与 sanitize(空) 同源', () => {
    expect(createDefaultUiSnapshot()).toEqual(sanitizeUiSnapshot(undefined));
  });
});

describe('uiStateStore.migrateFromV5 — 两份表示折成一份（G6）', () => {
  const V5 = {
    barItems: [
      { panelId: 'projects', side: 'left', order: 0, visible: true },
      { panelId: 'library', side: 'left', order: 3, visible: true },
      { panelId: 'files', side: 'left', order: 9, visible: false },
      { panelId: 'gitControl', side: 'right', order: 1, visible: true },
      // registry 里已删的面板 → 丢弃
      { panelId: 'deletedPanel', side: 'right', order: 2, visible: true },
      // 坏行（缺 panelId）→ 丢弃
      { side: 'right', order: 4, visible: true },
    ],
    zones: {
      left: { panels: ['projects', 'library'], activePanelId: 'library', expanded: true },
      right: { panels: ['files'], activePanelId: 'ghostPanel', expanded: true },
    },
    rightPanelSizes: { browser: 50, ghostPanel: 30 },
    leftPanelSize: 22,
  };

  it('barItems 的 side / order / visible 折叠成 placements（含 library → appView 键）', () => {
    const snapshot = migrateFromV5(V5);

    expect(snapshot.placements[FILES]).toMatchObject({ slot: 'left', onBar: false });
    expect(snapshot.placements[LIBRARY].slot).toBe('left');
    expect(snapshot.placements[PROJECTS]).toMatchObject({ slot: 'left', onBar: true });
    expect(snapshot.placements['panel:deletedPanel']).toBeUndefined();
  });

  it('槽内 order 归一化：barItems.order 的相对序被保留并重排为 0..n-1', () => {
    const snapshot = migrateFromV5(V5);
    // V5 的 barItems.order 是全局序（projects 0 < library 3 < files 9）→ 左槽相对序不变
    expect(snapshot.placements[PROJECTS].order).toBeLessThan(snapshot.placements[LIBRARY].order);
    expect(snapshot.placements[LIBRARY].order).toBeLessThan(snapshot.placements[FILES].order);
    // 绝对数值由声明表行数决定（新增 tabHost 行会插进来），断言归一化形状而不是算术
    const leftOrders = Object.values(snapshot.placements)
      .filter((placement) => placement.slot === 'left')
      .map((placement) => placement.order)
      .sort((a, b) => a - b);
    expect(leftOrders).toEqual(leftOrders.map((_, index) => index));
  });

  it('activePanelId → activeView；悬挂值回落首个；右槽展开态保留', () => {
    const snapshot = migrateFromV5(V5);

    expect(snapshot.zones.left.activeView).toBe(LIBRARY);
    expect(snapshot.zones.right.expanded).toBe(true);
    // 右槽该快照里只有 gitControl（files 被用户移到了左栏）→ 悬挂的 ghostPanel 回落首个
    expect(snapshot.zones.right.activeView).toBe(panelView('gitControl'));
  });

  it('rightPanelSizes → viewSizes（未知键丢弃），leftPanelSize 保留', () => {
    const snapshot = migrateFromV5(V5);

    expect(snapshot.viewSizes).toEqual({ [panelView('browser')]: 50 });
    expect(snapshot.leftSlotSize).toBe(22);
  });

  it('空 / 非对象输入 → 默认布局（不抛）', () => {
    // migrateFromV5 产出的是 v6 中间形状（再经 migrateFromV6 才落到 v7 快照）
    const defaults = createDefaultUiSnapshot();
    for (const input of [undefined, 'oops']) {
      const migrated = migrateFromV5(input);
      expect(migrated.placements).toEqual(defaults.placements);
      expect(migrated.zones).toEqual(defaults.initialContext.zones);
      expect(migrated.viewSizes).toEqual(defaults.viewSizes);
      expect(migrated.leftSlotSize).toBe(defaults.leftSlotSize);
    }
  });
});

describe('uiStateStore persist merge — 重新水合走 sanitize（每次 merge 都跑）', () => {
  it('v5 快照（version 5）经 migrate 落到 v6 形状', async () => {
    localStorage.setItem(
      'neeko-dock-layout',
      JSON.stringify({
        state: {
          barItems: [{ panelId: 'files', side: 'left', order: 0, visible: true }],
          zones: { right: { panels: ['files'], activePanelId: 'files', expanded: true } },
          rightPanelSizes: { browser: 50 },
          leftPanelSize: 20,
        },
        version: 5,
      }),
    );

    await useUiStateStore.persist.rehydrate();

    const state = useUiStateStore.getState();
    expect(state.placements[FILES].slot).toBe('left');
    expect(zones().right.expanded).toBe(true);
    expect(state.viewSizes).toEqual({ [panelView('browser')]: 50 });
    expect(state.leftSlotSize).toBe(20);
  });

  it('v6 快照里的坏值（手改 localStorage：未知 key / null order / 悬挂前台）被清洗', async () => {
    localStorage.setItem(
      'neeko-dock-layout',
      JSON.stringify({
        state: {
          placements: {
            [FILES]: { view: FILES, slot: 'top', order: null, onBar: true },
            'panel:ghost': { view: 'panel:ghost', slot: 'left', order: 0, onBar: true },
          },
          zones: {
            left: { expanded: false, activeView: 'panel:ghost' },
            right: { expanded: true, activeView: 'panel:ghost' },
          },
          viewSizes: { 'panel:ghost': 40 },
          leftSlotSize: null,
        },
        version: 6,
      }),
    );

    await useUiStateStore.persist.rehydrate();

    const state = useUiStateStore.getState();
    expect(state.placements['panel:ghost']).toBeUndefined();
    expect(state.placements[FILES].slot).toBe('right');
    // 展开态按快照如实保留（左槽的全局强制展开特判已删除，改由 emptyContext 表达）；
    // 悬挂的前台回落到槽内首个
    expect(zones().left).toEqual({ expanded: false, activeView: PROJECTS });
    expect(zones().right).toEqual({ expanded: true, activeView: FILES });
    expect(state.viewSizes).toEqual({});
    expect(state.leftSlotSize).toBe(DEFAULT_ZONE_SIZE_PERCENT);
  });

  it('无持久化数据时保持默认布局', async () => {
    await useUiStateStore.persist.rehydrate();

    expect(zones().right.activeView).toBe(FILES);
  });
});

describe('appViewStore isAppView guard', () => {
  it('accepts real AppView values', () => {
    expect(isAppView('normal')).toBe(true);
    expect(isAppView('library')).toBe(true);
    expect(isAppView('settings')).toBe(true);
  });

  it('rejects arbitrary strings', () => {
    expect(isAppView('mysteryTab')).toBe(false);
    expect(isAppView('')).toBe(false);
    expect(isAppView('projects')).toBe(false);
    expect(isAppView('skills')).toBe(false); // 独立 skills 中心视图已并入 Library
  });
});

describe('uiStateStore — A1 项目间 zone 隔离（症状 1 根治）', () => {
  it('A 项目激活 Files 后 B 项目不变形（各写各的槽）', () => {
    useUiStateStore.getState().activateView(FILES);

    expect(layoutOf(PROJECT).zones.right).toEqual({ expanded: true, activeView: FILES });
    // B 从未被写过：它看到的仍是 initialContext 的现场，不是 A 的
    expect(layoutOf(OTHER_PROJECT).zones.right.expanded).toBe(false);
  });

  it('切走再切回：两个项目各自恢复原样（互不覆盖）', () => {
    useUiStateStore.getState().activateView(FILES);
    useProjectStore.setState({ activeProjectId: OTHER_PROJECT });
    useUiStateStore.getState().activateView(TAB_HOST);

    expect(layoutOf(OTHER_PROJECT).zones.right).toEqual({ expanded: true, activeView: TAB_HOST });

    useProjectStore.setState({ activeProjectId: PROJECT });
    expect(layoutOf(PROJECT).zones.right).toEqual({ expanded: true, activeView: FILES });

    useProjectStore.setState({ activeProjectId: OTHER_PROJECT });
    expect(layoutOf(OTHER_PROJECT).zones.right).toEqual({ expanded: true, activeView: TAB_HOST });
  });

  it('展开/收起也只影响当前项目', () => {
    useUiStateStore.getState().setSlotExpanded('left', false);

    expect(layoutOf(PROJECT).zones.left.expanded).toBe(false);
    expect(layoutOf(OTHER_PROJECT).zones.left.expanded).toBe(true);
  });

  it('无激活项目时 zone action 是 no-op（没有可写的工作现场，不编造哨兵键）', () => {
    useProjectStore.setState({ activeProjectId: null });
    const before = useUiStateStore.getState().byProject;

    useUiStateStore.getState().activateView(FILES);
    useUiStateStore.getState().setSlotExpanded('right', true);

    expect(useUiStateStore.getState().byProject).toBe(before);
  });

  it('placements 是跨项目偏好：一个项目里拖图标，另一个项目也看到新落位', () => {
    useUiStateStore.getState().moveView(PROJECTS, 'right', 0);
    useProjectStore.setState({ activeProjectId: OTHER_PROJECT });

    expect(layoutOf(OTHER_PROJECT).placements[PROJECTS]).toMatchObject({ slot: 'right', order: 0 });
  });
});

describe('uiStateStore — A5 迁移 v6 → v7（旧布局广播进 initialContext）', () => {
  const V6_SNAPSHOT = {
    placements: {
      [PROJECTS]: { view: PROJECTS, slot: 'left', order: 0, onBar: true },
      [FILES]: { view: FILES, slot: 'right', order: 0, onBar: true },
    },
    zones: {
      left: { expanded: false, activeView: PROJECTS },
      right: { expanded: true, activeView: FILES },
    },
    viewSizes: { [panelView('browser')]: 42 },
    leftSlotSize: 21,
  };

  it('byProject 为空，旧全局 zones 落到 initialContext.zones', () => {
    const snapshot = migrateFromV6(V6_SNAPSHOT);

    expect(snapshot.byProject).toEqual({});
    expect(snapshot.initialContext.zones.left).toEqual({ expanded: false, activeView: PROJECTS });
    expect(snapshot.initialContext.zones.right).toEqual({ expanded: true, activeView: FILES });
    expect(snapshot.initialContext.bottomPanel).toBeNull();
    expect(snapshot.initialContext.bottomPanelLocked).toBe(false);
  });

  it('placements / viewSizes / leftSlotSize 逐字保留（用户既有布局不回退）', () => {
    const snapshot = migrateFromV6(V6_SNAPSHOT);

    expect(snapshot.placements[FILES]).toEqual({
      view: FILES,
      slot: 'right',
      order: 0,
      onBar: true,
    });
    expect(snapshot.viewSizes).toEqual({ [panelView('browser')]: 42 });
    expect(snapshot.leftSlotSize).toBe(21);
  });

  it('迁移后任何项目（含从未见过的 id）读到的都是广播值，不是 emptyContext()', () => {
    const snapshot = migrateFromV6(V6_SNAPSHOT);
    const state = { ...snapshot };

    for (const id of [PROJECT, OTHER_PROJECT, 'brand-new' as ProjectId]) {
      expect(selectDockLayoutState(state, id).zones.right.activeView).toBe(FILES);
      expect(selectDockLayoutState(state, id).zones.left.expanded).toBe(false);
    }
  });

  it('v6 的坏值仍由同一套 sanitize 收口（迁移不重复实现 clamp）', () => {
    const snapshot = migrateFromV6({
      ...V6_SNAPSHOT,
      zones: { left: { expanded: 'nope', activeView: 'panel:ghost' } },
      viewSizes: { 'panel:ghost': 40 },
    });

    expect(snapshot.initialContext.zones.left).toEqual({ expanded: true, activeView: PROJECTS });
    expect(snapshot.viewSizes).toEqual({});
  });

  it('经 persist 走 v6 → v7：旧快照重新水合后每个项目拿到同一份现场', async () => {
    localStorage.setItem('neeko-dock-layout', JSON.stringify({ state: V6_SNAPSHOT, version: 6 }));

    await useUiStateStore.persist.rehydrate();

    expect(useUiStateStore.getState().byProject).toEqual({});
    expect(zones().right.activeView).toBe(FILES);
    expect(useUiStateStore.getState().viewSizes).toEqual({ [panelView('browser')]: 42 });
  });
});

describe('uiStateStore — A7 持久化快照形状', () => {
  it('partialize 含 byProject 与 initialContext，不含 transient 记账', () => {
    useUiStateStore.getState().toggleView(LIBRARY);

    const persisted = useUiStateStore.persist.getOptions().partialize?.(useUiStateStore.getState());

    expect(persisted).toMatchObject({
      placements: expect.any(Object),
      viewSizes: expect.any(Object),
      leftSlotSize: expect.any(Number),
      byProject: expect.any(Object),
      initialContext: expect.any(Object),
    });
    expect(persisted).not.toHaveProperty('leftZoneExpandedBeforeLibrary');
  });

  it('partialize 真的带上项目现场：动作之后 byProject 里有该项目的键', () => {
    useUiStateStore.getState().activateView(FILES);

    const persisted = useUiStateStore.persist.getOptions().partialize?.(useUiStateStore.getState());

    expect(persisted?.byProject[PROJECT].zones.right.activeView).toBe(FILES);
  });

  it('sanitizeUiSnapshot：非法 bottomPanel / 非布尔 locked / 非法 slot 键全部折成合法值', () => {
    const snapshot = sanitizeUiSnapshot({
      placements: {},
      byProject: {
        [PROJECT]: {
          zones: { left: { expanded: true, activeView: PROJECTS } },
          bottomPanel: 'nonsense',
          bottomPanelLocked: 'yes',
        },
        // 非法槽位键（`top` / `bottom`）必须被丢弃，只剩 left / right
        [OTHER_PROJECT]: {
          zones: { top: { expanded: true, activeView: FILES }, right: { expanded: true } },
          bottomPanel: 'debug',
          bottomPanelLocked: true,
        },
      },
      initialContext: { bottomPanel: 42, bottomPanelLocked: 1 },
    });

    const first = snapshot.byProject[PROJECT];
    expect(first.bottomPanel).toBeNull();
    expect(first.bottomPanelLocked).toBe(false);
    expect(first.zones.left.activeView).toBe(PROJECTS);

    const second = snapshot.byProject[OTHER_PROJECT];
    expect(Object.keys(second.zones).sort()).toEqual(['left', 'right']);
    expect(second.zones.right.activeView).toBe(FILES);
    expect(second.bottomPanel).toBe('debug');
    expect(second.bottomPanelLocked).toBe(true);

    expect(snapshot.initialContext.bottomPanel).toBeNull();
    expect(snapshot.initialContext.bottomPanelLocked).toBe(false);
  });

  it('sanitizeUiSnapshot：非对象输入不抛，折成完整默认快照', () => {
    for (const input of [
      undefined,
      null,
      42,
      'oops',
      [],
      { byProject: 'nope' },
      { byProject: [] },
    ]) {
      const snapshot = sanitizeUiSnapshot(input);
      expect(snapshot.byProject).toEqual({});
      expect(Object.keys(snapshot.placements).sort()).toEqual(Object.keys(DOCK_VIEW_META).sort());
      expect(snapshot.initialContext.zones.left.expanded).toBe(true);
    }
  });

  it('sanitizeUiSnapshot：byProject 里的项目现场是独立对象（不共享 initialContext 引用）', () => {
    const snapshot = sanitizeUiSnapshot({ byProject: { [PROJECT]: {} } });

    expect(snapshot.byProject[PROJECT]).not.toBe(snapshot.initialContext);
    expect(snapshot.byProject[PROJECT]).toEqual(snapshot.initialContext);
  });
});

describe('uiStateStore — 底部单槽占用（互斥由结构保证）', () => {
  const ownerOf = (projectId: ProjectId | null) =>
    selectBottomPanelOwner(useUiStateStore.getState(), projectId);
  const lockedOf = (projectId: ProjectId | null) =>
    selectBottomPanelLocked(useUiStateStore.getState(), projectId);

  it('openPanel 把槽位交给该面板', () => {
    useUiStateStore.getState().openPanel(PROJECT, 'debug');

    expect(ownerOf(PROJECT)).toBe('debug');
  });

  it('openPanel 幂等：重复打开同一面板不产生第二条记录', () => {
    const store = useUiStateStore.getState();
    store.openPanel(PROJECT, 'problems');
    store.openPanel(PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('problems');
    expect(Object.keys(useUiStateStore.getState().byProject)).toEqual([PROJECT]);
  });

  it('互斥：打开另一个面板即接管槽位（结构上不可能并存）', () => {
    const store = useUiStateStore.getState();
    store.openPanel(PROJECT, 'task-console');
    expect(ownerOf(PROJECT)).toBe('task-console');
    store.openPanel(PROJECT, 'problems');
    expect(ownerOf(PROJECT)).toBe('problems');
  });

  it('closePanel 只在占用者是自己时清空（关别人的面板是 no-op，id 守卫不许退化）', () => {
    const store = useUiStateStore.getState();
    store.openPanel(PROJECT, 'debug');

    store.closePanel(PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('debug');
    store.closePanel(PROJECT, 'debug');
    expect(ownerOf(PROJECT)).toBeNull();
  });

  it('按项目记忆：两个项目各自独立，互不影响', () => {
    const store = useUiStateStore.getState();
    store.openPanel(PROJECT, 'task-console');
    store.openPanel(OTHER_PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('task-console');
    expect(ownerOf(OTHER_PROJECT)).toBe('problems');

    store.closePanel(OTHER_PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('task-console');
    expect(ownerOf(OTHER_PROJECT)).toBeNull();
  });

  it('从未打开过的项目 = 收起（不继承别的项目的占用）', () => {
    useUiStateStore.getState().openPanel(PROJECT, 'task-console');

    expect(ownerOf(OTHER_PROJECT)).toBeNull();
  });

  it('null 项目恒为收起（底部槽没有「无项目」的承载现场）', () => {
    useUiStateStore.getState().openPanel(PROJECT, 'task-console');

    expect(ownerOf(null)).toBeNull();
    expect(lockedOf(null)).toBe(false);
  });
});

describe('uiStateStore — 用户否决位（intent precedence，症状 2 根治）', () => {
  const ownerOf = (projectId: ProjectId | null) =>
    selectBottomPanelOwner(useUiStateStore.getState(), projectId);
  const lockedOf = (projectId: ProjectId | null) =>
    selectBottomPanelLocked(useUiStateStore.getState(), projectId);

  it('A2：beginFlow → 用户 closePanel → openPanel 不重开（切走再切回也一样）', () => {
    const store = useUiStateStore.getState();
    store.beginFlow(PROJECT, 'debug');
    expect(ownerOf(PROJECT)).toBe('debug');

    store.closePanel(PROJECT, 'debug');
    expect(ownerOf(PROJECT)).toBeNull();
    expect(lockedOf(PROJECT)).toBe(true);

    // 命令式流程（DAP 输出 / 后台会话）不得抢回用户关掉的面板
    store.openPanel(PROJECT, 'debug');
    expect(ownerOf(PROJECT)).toBeNull();

    // 切到别的项目再切回：否决位与「无占用」都是该项目自己的事实，必须还在
    useProjectStore.setState({ activeProjectId: OTHER_PROJECT });
    useProjectStore.setState({ activeProjectId: PROJECT });
    expect(ownerOf(PROJECT)).toBeNull();
    expect(lockedOf(PROJECT)).toBe(true);
  });

  it('A2 续：给 B 上锁不影响 A（close 的 id 守卫与项目维度都未被破坏）', () => {
    const store = useUiStateStore.getState();
    store.beginFlow(PROJECT, 'task-console');
    store.beginFlow(OTHER_PROJECT, 'debug');

    store.closePanel(OTHER_PROJECT, 'debug');

    expect(ownerOf(PROJECT)).toBe('task-console');
    expect(lockedOf(PROJECT)).toBe(false);
    expect(ownerOf(OTHER_PROJECT)).toBeNull();
    expect(lockedOf(OTHER_PROJECT)).toBe(true);

    // A 的 ensure 语义仍然生效（它没被上锁）
    store.openPanel(PROJECT, 'debug');
    expect(ownerOf(PROJECT)).toBe('debug');
  });

  it('A3：beginFlow 是新起点 —— 清否决位并打开', () => {
    const store = useUiStateStore.getState();
    store.beginFlow(PROJECT, 'debug');
    store.closePanel(PROJECT, 'debug');
    expect(lockedOf(PROJECT)).toBe(true);

    store.beginFlow(PROJECT, 'debug');

    expect(ownerOf(PROJECT)).toBe('debug');
    expect(lockedOf(PROJECT)).toBe(false);
  });

  it('用户 togglePanel 打开 → 未上锁；再 toggle → 关闭且上锁', () => {
    const store = useUiStateStore.getState();

    store.togglePanel(PROJECT, 'problems');
    expect(ownerOf(PROJECT)).toBe('problems');
    expect(lockedOf(PROJECT)).toBe(false);

    store.togglePanel(PROJECT, 'problems');
    expect(ownerOf(PROJECT)).toBeNull();
    expect(lockedOf(PROJECT)).toBe(true);
  });

  it('togglePanel 换面板：接管槽位并解除否决（用户刚表达了「我要看这个」）', () => {
    const store = useUiStateStore.getState();
    store.togglePanel(PROJECT, 'debug');
    store.togglePanel(PROJECT, 'debug'); // 关掉 → 上锁
    expect(lockedOf(PROJECT)).toBe(true);

    store.togglePanel(PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('problems');
    expect(lockedOf(PROJECT)).toBe(false);
  });

  /**
   * 「槽位已被另一个面板占着 **且** 上了锁」在 action 序列里不可达（`locked === true`
   * 恒伴随 `bottomPanel === null`：关闭才上锁，而关闭必然清空占用）。但**手改快照**能造出来
   * （`sanitize` 只做形状校验，允许两者并存），所以 beginFlow 保留一层守卫：此时本次只接管
   * 槽位，不代那个面板解除否决位。
   */
  it('beginFlow 的 id 守卫：槽位被另一个面板占着时（坏快照形态）不解锁它', () => {
    const context = useUiStateStore.getState().initialContext;
    useUiStateStore.setState({
      byProject: {
        [PROJECT]: { ...context, bottomPanel: 'debug', bottomPanelLocked: true },
      },
    });

    useUiStateStore.getState().beginFlow(PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('problems');
    expect(lockedOf(PROJECT)).toBe(true);
  });

  /**
   * 单布尔无法表达「否决的是**哪个**面板」：`locked === true` 时占用恒为 `null`，
   * 于是 `beginFlow` 无从判断「这次开的是不是被否决的那一个」。A3（新起点必须能解锁）
   * 优先——任何 beginFlow 都会解除本项目的否决位。代价：`beginFlow(problems)` 之后
   * 后台 `openPanel(debug)` 可再次抢占用（v6 的既有行为，未恶化）。
   */
  it('beginFlow 总是解除本项目的否决位（A3 优先于「只解自己被否决的那个」）', () => {
    const store = useUiStateStore.getState();
    store.togglePanel(PROJECT, 'debug');
    store.togglePanel(PROJECT, 'debug'); // 用户否决 debug
    expect(lockedOf(PROJECT)).toBe(true);

    store.beginFlow(PROJECT, 'problems');

    expect(ownerOf(PROJECT)).toBe('problems');
    expect(lockedOf(PROJECT)).toBe(false);
  });

  it('openPanel 打开成功的路径不写否决位（ensure 从不改变用户意图）', () => {
    useUiStateStore.getState().openPanel(PROJECT, 'debug');

    expect(lockedOf(PROJECT)).toBe(false);
  });
});
