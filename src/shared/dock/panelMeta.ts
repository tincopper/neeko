import type { DockViewMeta, ViewKey } from './types';
import { appViewKey, panelView, tabHostView, tabKindView } from './viewKey';

/**
 * 尺寸百分比单源：DockLayout 的 ResizablePanel minSize 与 dockStore 的尺寸 clamp
 * 必须引用同一常量（避免「must match」手工同步）。
 */
export const MIN_ZONE_SIZE_PERCENT = 12;

/** 没有登记的尺寸时的兜底槽宽百分比（store 默认值与 DockLayout 渲染兜底共用）。 */
export const DEFAULT_ZONE_SIZE_PERCENT = 18;

/**
 * 一行声明：`view` 与表的键由同一个值给出 —— 手写两处就会漂移。
 */
function row(view: ViewKey, rest: Omit<DockViewMeta, 'view'>): [string, DockViewMeta] {
  return [view, { view, ...rest }];
}

/**
 * Dock 视图声明表 —— 「哪些视图可以被落位」的**唯一**有界清单。
 *
 * UI 绑定（title / icon / lazy 组件）在 `app/dock/registry.ts`；本表只有结构默认值，
 * 因此 `shared/dock` 可以被 store 直接依赖，而 layout 对面板清单零感知。
 *
 * `defaultOrder` 只用于建表排序：入库时归一化为该槽内的 0..n-1（order 是槽内相对序，
 * 不是跨槽的全局序）。
 *
 * **P0 只含既有 8 个 panel + library 入口**。`tabKind:*`（P2）行在 P2 阶段落地 ——
 * 提前声明会让「图标已经在那里、点了却没反应」成为默认体验。
 *
 * **P1 加了 `tabHost:left` / `tabHost:right`**（槽位 tab 宿主）：它们固定在自己的槽
 * （`movable: false` —— 能力校验在 `dockStore.moveView`，拖拽不得打破「宿主在自己槽」），
 * 且默认宽度 28%（18% 对 chat 太窄）。图标默认可见性按已定 D1：**右 true / 左 false**。
 *
 * **P2 加了 `tabKind:agent-chat` / `tabKind:terminal`**（种类级入口）：`host: 'none'`
 * （不进 zone —— 它们打开的是 tab，tab 的落点是**宿主**而不是自己），点击行为是
 * `openTab`（落地在 app 层 `useDockBarOpenTab`：已有该 kind 就激活，否则新建并移到
 * **图标当前所在的槽**，所以没有单独的「kind → slot」策略字段 —— 图标在哪栏就是答案）。
 * `defaultOnBar: true` 是需求本身（「入口图标固定在右侧工具栏」）；`movable: true`
 * 让用户能把图标挪到左栏，落点跟着走。
 *
 * **D11：`tabKind:terminal` 的语义是「纯 shell」** —— 图标叫 `Terminal`（不是 Agent Terminal），
 * 点它建 `agentId: null` 的终端，绝不因为项目选了 agent 就拉起 agent 会话；会话恢复那一步
 * 也只认 `agentId === null` 的会话（`matchOfOpenableKind`）。「开 agent 终端」仍走 agent 自己的
 * 入口（Agent Bar / Action Menu），不在工具栏重复一遍。
 */
export const DOCK_VIEW_META: Record<string, DockViewMeta> = Object.fromEntries([
  row(panelView('projects'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'left',
    defaultOrder: 0,
  }),
  // 槽位宿主（左/右）：**容器不上工具栏**（D10）—— 工具栏那一列是「功能入口」，
  // 而宿主不是功能，它只是「被移进侧区的 tab 住的地方」。没有图标并不丢可达性：
  // 新建/接回/移动都会经 `activateView` 把该区域展开；自动停靠（不经这三条路径）由
  // app 层 `useDockTabHostReveal` 的「内容到达即前置」接住（shared 不认识 tab 域，故不点名）。
  row(tabHostView('left'), {
    host: 'tabHost',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'left',
    defaultOrder: 1,
    movable: false,
    defaultSlotSize: 28,
  }),
  row(panelView('files'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 0,
  }),
  row(panelView('gitControl'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 1,
  }),
  row(panelView('pullRequests'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 2,
  }),
  row(panelView('browser'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 3,
    defaultSlotSize: 50,
  }),
  row(panelView('conversations'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 4,
  }),
  // 团队面板（协调基质）：常驻右栏的工具面板 —— 「聊完要看的下一步」，与 conversations 同层。
  // 排序取 7（search 5 / tabHost:right 6 之后）：**不挤动既有条目的序**。面板顺序一旦重排，
  // 用户已存的快照会被 sanitize 重新归一化成新序，等于替他改布局。tabHost 不上工具栏（D10），
  // 所以观众看到的顺序仍是 … → search → team。
  row(panelView('team'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 7,
  }),
  row(panelView('search'), {
    host: 'singleton',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 5,
  }),
  // 宽度 28% —— 18% 对 chat 太窄；无图标（理由见左槽宿主那条注释）
  row(tabHostView('right'), {
    host: 'tabHost',
    activation: { kind: 'toggleZone' },
    defaultSlot: 'right',
    defaultOrder: 6,
    movable: false,
    defaultSlotSize: 28,
  }),
  // 中心全宽展示（**独占中心**：打开即收起左栏，退出即恢复）。它有落位（图标占某一栏），
  // 但 `host: 'none'` ⇒ 不进 zone —— 「图标在哪栏」与「面板渲染在哪」是两件事。
  //
  // `centerTakeover` 是这条「独占」事实的**唯一声明点**：dockStore 不再比较
  // `view === 'library'` 字面量，而是问 `isCenterTakeoverView(appView)`。
  row(appViewKey('library'), {
    host: 'none',
    activation: { kind: 'appView', view: 'library' },
    defaultSlot: 'left',
    defaultOrder: 3,
    centerTakeover: true,
  }),
  // 中心视图入口：工作项看板是中心区的「工作区 │ 看板」**分栏右格**（`host: 'none'` ⇒ 不进 zone，只上 bar）。
  // 排序 4 紧跟 library（3）—— 两者都是「中心视图入口」，在左栏菜单里连排。
  // 打开 tasks 时左栏 Projects **保持展开**（2026-11-22 兑现）：看板按项目存数据，收起左栏
  // 等于让用户看不见自己在看哪个项目的工作项 —— tasks 行**刻意不声明** `centerTakeover`，
  // dockStore 因此不会为它收起左栏。`search`(5) 仍在右栏，两处不同 slot 故不同序无冲突。
  row(appViewKey('tasks'), {
    host: 'none',
    activation: { kind: 'appView', view: 'tasks' },
    defaultSlot: 'left',
    defaultOrder: 4,
  }),
  // 种类级入口（需求 C「快速打开」）：默认给图标（否则功能不可发现），可拖到左栏。
  // 顺序 50 / 51 让它们排在功能区下方、与工具面板分开（图标语义不同：开 tab ≠ 开面板）。
  row(tabKindView('agent-chat'), {
    host: 'none',
    activation: { kind: 'openTab', tabKind: 'agent-chat' },
    defaultSlot: 'right',
    defaultOrder: 50,
    // 显式写 true（不靠缺省）：这条需求就是「图标默认在右栏」，缺省值将来一改
    // 就会静默地让功能不可见。
    defaultOnBar: true,
    // 新开的 agent-chat **默认落侧区宿主**（D3 选项②：否则「从右侧打开会话」只在
    // 点图标那一条路径成立，侧栏 / Action Menu / Histor 恢复出来的 chat 全在中间）。
    docksNewTabs: true,
  }),
  // `docksNewTabs` 在这里**刻意缺省（false）**：普通 shell / 任务终端 / 文件拖拽出来的
  // 终端都经 `addTab` 创建，把它们一起搬进侧区是另一个功能（会改变所有人的终端习惯）。
  // 只有「点图标新建」这一条路径显式调 `moveTabToSlot` 落到图标所在槽。
  row(tabKindView('terminal'), {
    // 终端是「这一栏的草稿」，不是唯一文档：中间与右侧各一条应当并存
    dockEntryScope: 'slot',
    host: 'none',
    activation: { kind: 'openTab', tabKind: 'terminal' },
    defaultSlot: 'right',
    defaultOrder: 51,
    defaultOnBar: true,
  }),
]);

/**
 * 「这个 appView 是否独占中心」的**唯一判据**（`DOCK_VIEW_META` 是唯一声明点）。
 *
 * 输入保持裸字符串：`shared/dock` 不依赖 `shared/store/appViewStore`（依赖方向是
 * store → dock，反过来会成环）。未登记的 appView（`normal` / `settings`）自然落到
 * false —— 那正是「不独占」的缺省语义，不需要额外分支。
 */
export function isCenterTakeoverView(appView: string): boolean {
  return DOCK_VIEW_META[appViewKey(appView)]?.centerTakeover === true;
}
