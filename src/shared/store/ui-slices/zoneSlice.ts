import type { StateCreator } from 'zustand';

import {
  DOCK_VIEW_META,
  applyActivate,
  applyMove,
  applyToggle,
  isCenterTakeoverView,
  isDockSlot,
  type DockLayoutState,
} from '@/shared/dock';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { isAppView, useAppViewStore } from '../appViewStore';
import { useProjectStore } from '../projectStore';

import { layoutOf, withZones } from './shared';
import type { UiStateStore, ZoneSlice } from './types';

/**
 * zone 运行态 slice —— `byProject[*].zones` 的**唯一**写入口。
 *
 * ## 不变量（写进 spec，改签名前先读）
 *
 * `zoneSlice` 的每个 action 只写**当前项目**（`activeProjectId`）的 zones。项目身份在 slice
 * 内部解析，而不是显式入参，因为**全部真实调用点都作用于当前 UI**：`DockBarButton`、
 * 键盘快捷键、`useDockBarOpenTab`、`useActivateSession`（在 `activateUnit` **结算后**才调
 * `activateView`）、`lspHoverExtension`、`consoleLinks`……给 26 个调用点加一个恒为
 * `activeProjectId` 的参数，只是把同一个事实抄 26 遍。
 *
 * 将来若出现**跨项目**写 zone 的需求（例如后台项目预先展开某个面板），必须显式改签名
 * （每个 action 加 `projectId` 参数），**不允许**加 `projectId?: ProjectId` 这类可选降级分支
 * —— 那种签名会让「忘了传」与「故意不传」在类型层面不可区分，误用直接编译通过。
 *
 * 对比：`bottomSlice` 保留显式 `projectId`，因为 `taskStore` 的会话属于各自项目，
 * 后台项目跑完的会话必须能写自己的槽（design §5）。
 */

/** 当前 UI 项目身份（zone 写入的唯一作用域来源）。 */
function currentProjectId(): ProjectId | null {
  return useProjectStore.getState().activeProjectId;
}

export const createZoneSlice: StateCreator<UiStateStore, [], [], ZoneSlice> = (set, get) => ({
  leftZoneExpandedBeforeLibrary: null,

  moveView: (view, slot, index) => {
    // 能力校验只在 action 层（placement.ts 不依赖声明表）：不可移动的视图固定在自己的槽，
    // 任何 move 请求都必须被拒 —— 否则「宿主在本槽」的不变量可被拖拽打破。
    const meta = DOCK_VIEW_META[view];
    if (!meta || meta.movable === false || !isDockSlot(slot)) return false;

    // 图标换边是**偏好**操作（`placements` 跨项目共享），因此没有当前项目时也必须生效 ——
    // 项目只决定 zone 的修复写到哪一格（无项目时没有可修的槽，丢弃那半边即可）。
    const projectId = currentProjectId();
    const state = get();
    const layout: DockLayoutState = layoutOf(state, projectId);
    const next = applyMove(layout, { view, to: slot, index });
    if (next === layout) return false;

    // `host: 'none'` 的视图没有 zone 内容（中心视图入口，如 Library）：移动它**只改图标落位**。
    // 否则目标槽的前台会被指向一个渲染不出内容的视图 —— `DockZone` 只能兜底显示槽内别的
    // 面板，用户拖的是 Library 图标却看到 Files 打开。源槽的前台修复照旧保留（applyMove 已做），
    // 这里只把目标槽运行态原样还回去。
    const zones = meta.host === 'none' ? { ...next.zones, [slot]: layout.zones[slot] } : next.zones;

    set({
      placements: next.placements,
      ...(projectId ? withZones(state, projectId, zones) : {}),
    });
    return true;
  },

  activateView: (view) => {
    // 激活一个 zone 视图 = 离开中心独占视图（与 `toggleView` 同一语义：打开任何 dock 面板
    // 都会退出 Library）。缺了这一步，「把 tab 停靠到左栏」会得到「中心仍是 Library、
    // 左栏却展开」—— 互斥不变量在构造上被打破（P1 发现的边缘态）。
    const meta = DOCK_VIEW_META[view];
    if (meta && meta.host !== 'none' && isCenterTakeoverView(useAppViewStore.getState().appView)) {
      useAppViewStore.getState().setAppView('normal');
      get().exitCenterView();
    }

    const projectId = currentProjectId();
    if (!projectId) return;

    const state = get();
    const layout = layoutOf(state, projectId);
    const next = applyActivate(layout, view);
    if (next === layout) return;
    set(withZones(state, projectId, next.zones));
  },

  toggleView: (view) => {
    const meta = DOCK_VIEW_META[view];
    if (!meta) return;

    if (meta.activation.kind === 'appView') {
      const target = meta.activation.view;
      // 防御：声明表写了非法 AppView 时忽略（不把 appViewStore 推到未知值）
      if (!isAppView(target)) return;
      const current = useAppViewStore.getState().appView;
      const next = current === target ? 'normal' : target;
      useAppViewStore.getState().setAppView(next);
      // 进入/退出中心独占态**只由「前后状态之差」驱动**，不看「目标是谁」。
      //
      // 按目标分支的失败形态：`library → tasks` 是一步 appView 切换，target 是 tasks，
      // 于是两个分支都不进 —— 左栏就此永久收起（直到用户手展开），且
      // `leftZoneExpandedBeforeLibrary` 悬空成脏数据。判据必须问「我是不是正在离开
      // 独占态」，而不是「我要去的地方叫不叫 library」。
      //
      // 「谁独占中心」不在 store 里列举，而是问声明表（`isCenterTakeoverView`）：
      // 新增第三种中心视图只改 `DOCK_VIEW_META` 一行。
      if (next !== current) {
        if (isCenterTakeoverView(next)) get().enterCenterView();
        else if (isCenterTakeoverView(current)) get().exitCenterView();
      }
      return;
    }

    // store 不持有 tab 空间：`openTab` 的落地（找已有 / 新建 / 停靠）全部在 app 层
    // `useDockBarOpenTab`，由 `useDockBarButtons` 注入给 DockBarButton。这里只负责
    // 「点了图标但 store 什么都不该动」—— 否则会出现「槽被打开了、tab 却没出现」。
    if (meta.activation.kind === 'openTab') return;

    // 从中心独占视图退出：本次点击强制**激活**（tab 覆盖期间 zone 可见态是过期的，
    // 此时走 toggle 会反直觉地关掉用户刚点的面板）。
    const exitedCenterView = isCenterTakeoverView(useAppViewStore.getState().appView);
    if (exitedCenterView) {
      useAppViewStore.getState().setAppView('normal');
      get().exitCenterView();
    }

    const projectId = currentProjectId();
    if (!projectId) return;

    const state = get();
    const layout = layoutOf(state, projectId);
    const next = exitedCenterView ? applyActivate(layout, view) : applyToggle(layout, view);
    if (next.zones === layout.zones) return;
    set(withZones(state, projectId, next.zones));
  },

  setSlotExpanded: (slot, expanded) => {
    const projectId = currentProjectId();
    if (!projectId) return;
    set((state) => {
      const layout = layoutOf(state, projectId);
      const zone = layout.zones[slot];
      if (!zone || zone.expanded === expanded) return state;
      return withZones(state, projectId, { ...layout.zones, [slot]: { ...zone, expanded } });
    });
  },

  enterCenterView: () => {
    const projectId = currentProjectId();
    if (!projectId) return;
    set((state) => {
      // 幂等：已在独占态时不重写记账 —— 否则「再次进入」会把上次保下的展开态
      // 覆盖成当前的收起态（退出时就把左栏永久收起了）。
      if (state.leftZoneExpandedBeforeLibrary !== null) return state;
      const layout = layoutOf(state, projectId);
      return {
        leftZoneExpandedBeforeLibrary: layout.zones.left?.expanded ?? true,
        ...withZones(state, projectId, {
          ...layout.zones,
          left: { ...layout.zones.left, expanded: false },
        }),
      };
    });
  },

  exitCenterView: () => {
    const projectId = currentProjectId();
    if (!projectId) return;
    set((state) => {
      const layout = layoutOf(state, projectId);
      return {
        ...withZones(state, projectId, {
          ...layout.zones,
          left: { ...layout.zones.left, expanded: state.leftZoneExpandedBeforeLibrary ?? true },
        }),
        // 记账只在独占态存续期间有效：恢复后立即归零。留着它就是一条悬空的
        // 「另一方的状态副本」（红线 17 同族）—— 任何没走 exit 的路径都会让它变成错误事实。
        leftZoneExpandedBeforeLibrary: null,
      };
    });
  },
});
