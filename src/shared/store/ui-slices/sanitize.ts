import {
  DEFAULT_ZONE_SIZE_PERCENT,
  DOCK_SLOTS,
  DOCK_VIEW_META,
  MIN_ZONE_SIZE_PERCENT,
  appViewKey,
  isDockSlot,
  panelView,
  placementsInSlot,
  type DockPlacement,
  type DockSlot,
  type DockZoneRuntime,
  type ViewKey,
} from '@/shared/dock';
import type {
  BottomPanelId,
  LayoutPreferences,
  ProjectUiContext,
  UiSnapshot,
} from '@/shared/ui-scope';

import { finiteNumber, isRecord, normalizeOrders, onBarOf } from './shared';

/**
 * 窗口视图状态的**唯一**清洗 / 迁移入口（R5）。
 *
 * 三条不变量：
 * 1. `sanitizeUiSnapshot` 对**任意输入**（`undefined` / 字符串 / 数组 / 手改坏的
 *    localStorage）都返回合法快照，绝不抛异常 —— 它是每次 `merge` 都必须做的收口；
 * 2. 迁移只负责「旧形状 → 新形状」，合法性一律交给 sanitize（迁移里不重复实现 clamp /
 *    归一化，否则两处判据会漂移）；
 * 3. **sanitize 不做 prune**：rehydrate 时 `projects` 还是空数组，若在这里按「不在 projects
 *    里就删」执行，会把用户全部项目现场清空。集合差的判定在组合根（`projectUiScopePrune`）。
 */

/** v6 的持久化形状（迁移中间态，不再被写回磁盘）。 */
interface V6DockSnapshot extends LayoutPreferences {
  placements: Record<string, DockPlacement>;
  zones: Record<DockSlot, DockZoneRuntime>;
  viewSizes: Record<string, number>;
}

/** 没有任何登记时的槽展开态（左栏常驻项目列表，右栏按需打开）。 */
const DEFAULT_ZONE_EXPANDED: Record<DockSlot, boolean> = { left: true, right: false };

const BOTTOM_PANEL_IDS: readonly BottomPanelId[] = ['task-console', 'debug', 'problems'];

/** 值域校验：底部槽 id 的合法性只有这一份判据（`app/panels/registry.ts` 的 id 与它同域）。 */
function isBottomPanelId(value: unknown): value is BottomPanelId {
  return typeof value === 'string' && (BOTTOM_PANEL_IDS as readonly string[]).includes(value);
}

/**
 * 落位清洗：未知视图丢弃（registry 删面板后的旧快照）、非法槽位与非有限 order 回默认、
 * 每槽归一化、容器强制不上工具栏（D10）。
 */
function sanitizePlacements(
  savedPlacements: Record<string, unknown>,
): Record<string, DockPlacement> {
  const placements: Record<string, DockPlacement> = {};
  for (const [view, meta] of Object.entries(DOCK_VIEW_META)) {
    const raw = isRecord(savedPlacements[view]) ? savedPlacements[view] : {};
    // 不可移动的视图（tabHost）永远回自己的槽：拖拽不得打破「宿主在自己槽」
    const slot = meta.movable !== false && isDockSlot(raw.slot) ? raw.slot : meta.defaultSlot;
    placements[view] = {
      view: meta.view,
      slot,
      order: finiteNumber(raw.order) ?? meta.defaultOrder,
      // 容器（槽位宿主）**永不上工具栏**（D10）：工具栏是功能入口列，宿主不是功能。
      // 在 sanitize 里强制而不是靠 `defaultOnBar` —— 后者只是初始值，旧快照里可能存着
      // true（P1 曾默认可见），不覆盖就会出现「删了图标又自己回来」。
      onBar: meta.host === 'tabHost' ? false : onBarOf(raw, meta),
    };
  }
  normalizeOrders(placements);
  return placements;
}

/**
 * zone 清洗：悬挂前台回落槽内首个、非法展开态回默认。
 *
 * **不再强制左槽 `expanded: true`**（v6 的全局特判）：每个项目有自己的现场后，
 * 「左栏默认展开」由 `emptyContext()` 表达，而不是每次读快照时覆盖用户的折叠动作。
 */
function sanitizeZones(
  savedZones: unknown,
  placements: Readonly<Record<string, DockPlacement>>,
): Record<DockSlot, DockZoneRuntime> {
  const raw = isRecord(savedZones) ? savedZones : {};
  const zones = {} as Record<DockSlot, DockZoneRuntime>;
  for (const slot of DOCK_SLOTS) {
    const saved = isRecord(raw[slot]) ? raw[slot] : {};
    const views = placementsInSlot(placements, slot).map((placement) => placement.view);
    const savedActive = typeof saved.activeView === 'string' ? (saved.activeView as ViewKey) : null;
    zones[slot] = {
      expanded: typeof saved.expanded === 'boolean' ? saved.expanded : DEFAULT_ZONE_EXPANDED[slot],
      activeView:
        savedActive !== null && views.includes(savedActive) ? savedActive : (views[0] ?? null),
    };
  }
  return zones;
}

/** 一个项目的现场清洗（也用于 `initialContext` —— 两者形状相同，判据也只许一份）。 */
function sanitizeContext(
  saved: unknown,
  placements: Readonly<Record<string, DockPlacement>>,
): ProjectUiContext {
  const raw = isRecord(saved) ? saved : {};
  return {
    zones: sanitizeZones(raw.zones, placements),
    // 非法 id / 非字符串 → 收起；非法否决位（`'yes'` / `1`）→ 未上锁（宁可让系统能开面板，
    // 也不要把一个手改坏的快照变成「永远打不开」，那是无法从 UI 恢复的状态）。
    bottomPanel: isBottomPanelId(raw.bottomPanel) ? raw.bottomPanel : null,
    bottomPanelLocked: raw.bottomPanelLocked === true,
  };
}

/** 布局偏好清洗（跨项目共享的部分）。 */
export function sanitizePreferences(persisted: unknown): LayoutPreferences {
  const saved = isRecord(persisted) ? persisted : {};
  const placements = sanitizePlacements(isRecord(saved.placements) ? saved.placements : {});

  const viewSizes: Record<string, number> = {};
  const savedSizes = isRecord(saved.viewSizes) ? saved.viewSizes : {};
  for (const [view, size] of Object.entries(savedSizes)) {
    const value = finiteNumber(size);
    if (!DOCK_VIEW_META[view] || value === null) continue;
    viewSizes[view] = Math.max(value, MIN_ZONE_SIZE_PERCENT);
  }

  return {
    placements,
    viewSizes,
    leftSlotSize: finiteNumber(saved.leftSlotSize) ?? DEFAULT_ZONE_SIZE_PERCENT,
  };
}

/**
 * 整份快照的清洗（`persist.merge` 每次水合都跑）。
 *
 * 未知 `projectId` 键**保留**（prune 是另一件事，理由见文件头第 3 条）；
 * 非法项目现场折成该项目的「首次进入」现场，而不是丢弃整条 —— 丢掉会让用户在某项目里
 * 看到的布局被悄悄重置，而我们还无法解释是谁改的。
 */
export function sanitizeUiSnapshot(persisted: unknown): UiSnapshot {
  const saved = isRecord(persisted) ? persisted : {};
  const preferences = sanitizePreferences(saved);

  const byProject: Record<string, ProjectUiContext> = {};
  const savedByProject = isRecord(saved.byProject) ? saved.byProject : {};
  for (const [projectId, rawContext] of Object.entries(savedByProject)) {
    if (!projectId) continue;
    byProject[projectId] = sanitizeContext(rawContext, preferences.placements);
  }

  return {
    ...preferences,
    byProject,
    initialContext: sanitizeContext(saved.initialContext, preferences.placements),
  };
}

/** 空输入即默认值（默认布局只由 `sanitizeUiSnapshot` 一条实现给出）。 */
export function createDefaultUiSnapshot(): UiSnapshot {
  return sanitizeUiSnapshot(undefined);
}

/**
 * v5 的键是**无前缀的 panel id**（`projects` / `library`）。这里按「panel: → appView:」
 * 各查一次表把它映射回 ViewKey —— 查表而不是解析前缀，所以已删的面板自然映射失败并被丢弃。
 */
function legacyViewOf(panelId: string): ViewKey | null {
  const asPanel = panelView(panelId);
  if (DOCK_VIEW_META[asPanel]) return asPanel;
  const asAppView = appViewKey(panelId);
  return DOCK_VIEW_META[asAppView] ? asAppView : null;
}

/**
 * v5 → v6：把「两份表示」折成一份（产出 v6 中间形状，再经 `migrateFromV6` 落到 v7）。
 *
 * v5 里 `barItems[]`（side / order / visible）与 `zones[].panels` 各自表达同一事实，
 * `zones[].activePanelId` 是 zone 前台，`rightPanelSizes` 以 panelId 为键。v6 只留
 * `placements` + `zones.activeView` + `viewSizes`。任何非法值都交给 sanitize 收口
 * （迁移函数不重复实现 clamp / 归一化）。
 */
export function migrateFromV5(persisted: unknown): V6DockSnapshot {
  const saved = isRecord(persisted) ? persisted : {};

  const placements: Record<string, unknown> = {};
  const barItems = Array.isArray(saved.barItems) ? saved.barItems : [];
  for (const item of barItems) {
    if (!isRecord(item) || typeof item.panelId !== 'string') continue;
    const view = legacyViewOf(item.panelId);
    if (!view) continue;
    placements[view] = { view, slot: item.side, order: item.order, onBar: item.visible };
  }

  const savedZones = isRecord(saved.zones) ? saved.zones : {};
  const zones: Record<string, unknown> = {};
  for (const slot of DOCK_SLOTS) {
    const raw = isRecord(savedZones[slot]) ? savedZones[slot] : {};
    const activePanelId = typeof raw.activePanelId === 'string' ? raw.activePanelId : null;
    zones[slot] = {
      expanded: raw.expanded,
      activeView: activePanelId ? (legacyViewOf(activePanelId) ?? undefined) : undefined,
    };
  }

  const viewSizes: Record<string, number> = {};
  const savedSizes = isRecord(saved.rightPanelSizes) ? saved.rightPanelSizes : {};
  for (const [panelId, size] of Object.entries(savedSizes)) {
    const view = legacyViewOf(panelId);
    const value = finiteNumber(size);
    if (view && value !== null) viewSizes[view] = value;
  }

  const sanitized = sanitizePreferences({
    placements,
    viewSizes,
    leftSlotSize: saved.leftPanelSize,
  });
  return {
    ...sanitized,
    zones: sanitizeZones(zones, sanitized.placements),
  };
}

/**
 * v6 → v7：旧的**全局** zones 广播进 `initialContext`，`byProject` 从空开始。
 *
 * 为什么用 `initialContext` 而不是「迁移时逐项目展开」：`persist.migrate` 运行在 rehydrate
 * 的同步阶段，此时 `projects` 通常还是空数组，无法枚举项目；而把旧值塞进 `byProject` 又需要
 * 编一个假 `projectId`（类型违法 + prune 阶段还要交接）。`initialContext` 是干净的第三步：
 * 它是**偏好类**事实（「新项目首次进入长什么样」），天然属于全局部分。
 *
 * 用户可见效果：老用户升级后，每个项目首次进入看到的仍是升级前那套布局（不丢），
 * 之后各项目独立演化。
 */
export function migrateFromV6(persisted: unknown): UiSnapshot {
  const saved = isRecord(persisted) ? persisted : {};
  const preferences = sanitizePreferences(saved);
  const zones = sanitizeZones(saved.zones, preferences.placements);
  return {
    ...preferences,
    byProject: {},
    initialContext: { zones, bottomPanel: null, bottomPanelLocked: false },
  };
}
