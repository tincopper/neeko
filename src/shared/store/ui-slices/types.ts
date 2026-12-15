import type { DockSlot, ViewKey } from '@/shared/dock';
import type { BottomPanelId, LayoutPreferences, ProjectUiContext } from '@/shared/ui-scope';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 窗口视图状态容器的**类型面**（`UiStateStore` = 三个 slice 的联合）。
 *
 * 放在独立文件而不是 store 模块里：slice 实现需要引用 `UiStateStore`（`get()` 的返回类型），
 * 而 store 模块又要 import slice —— 类型单独一层既破环，也让「谁能写哪个字段」在
 * import 边界上可见（facade 用这里的 `DockSlice` / `BottomPanelSlice` 收窄）。
 */

/**
 * 容器的共享字段（项目现场 + 首次进入初值）。
 *
 * `byProject` 会被 zoneSlice 与 bottomSlice **同时**写、但写的是不相交的子字段
 * （`zones` vs `bottomPanel`/`bottomPanelLocked`）：同一份现场必须是一格，拆两格就得到
 * 「槽位归属改了、否决位没改」这类只在时序里暴露的错。两个 slice 各自只碰自己的子字段。
 */
export interface UiContainerState {
  byProject: Readonly<Record<string, ProjectUiContext>>;
  initialContext: ProjectUiContext;
}

/** 布局偏好（全局，跨项目共享）+ 它的 action。 */
export interface LayoutSlice extends LayoutPreferences {
  setViewOnBar: (view: ViewKey, onBar: boolean) => void;
  setViewSize: (view: ViewKey, size: number) => void;
  setLeftSlotSize: (size: number) => void;
}

/** zone 运行态的 action（写**当前项目**的 `byProject[*].zones`）。 */
export interface ZoneSlice {
  /** Library 打开前左栏的展开态（transient，不持久化；关闭时据此恢复）。 */
  leftZoneExpandedBeforeLibrary: boolean | null;

  /**
   * 把视图移到某个槽的某个下标。**能力校验的权威**（`movable` / 非法槽位）：拒绝时
   * 返回 false 且状态不变 —— UI 层只负责把 false 翻译成提示，不自行放行。
   */
  moveView: (view: ViewKey, slot: DockSlot, index?: number) => boolean;
  activateView: (view: ViewKey) => void;
  toggleView: (view: ViewKey) => void;
  setSlotExpanded: (slot: DockSlot, expanded: boolean) => void;
  /** 中心视图（Library）打开：收起左栏并记住原展开态 —— 互斥语义的唯一写入口。 */
  enterCenterView: () => void;
  /** 中心视图退出：恢复左栏原展开态。 */
  exitCenterView: () => void;
}

/**
 * 底部单槽占用的 action（写**显式传入项目**的 `byProject[*].bottomPanel`）。
 *
 * `projectId` 显式入参是刻意的：`taskStore` 的会话属于各自项目，后台项目跑完的
 * git / task 会话不能改写「当前」项目的槽（design §5）。
 */
export interface BottomSlice {
  /**
   * 确保态：把该项目的槽位交给 `id`（幂等；其它面板自动让位）。
   * **用户否决位为 true 时 no-op** —— 这是「关掉的面板不自己回来」的全部机制。
   */
  openPanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /**
   * 只在**当前占用者就是 `id`** 时清空；关别的面板是 no-op。并写否决位 `true`。
   *
   * `id` 守卫不可省：否则「先开 A 再关 B」会误清 A（补偿式互斥的经典翻车）。
   */
  closePanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /** 翻转态：仅绑定用户显式动作（状态栏 item / 面板关闭按钮），按当前值决定开/关并写否决位。 */
  togglePanel: (projectId: ProjectId, id: BottomPanelId) => void;
  /**
   * 新起点：用户刚发起了一件会产生输出的事（Run / Debug 启动 / View Problem / console 启动）。
   * 解除否决位并打开。保留 id 守卫（见实现处注释）。
   */
  beginFlow: (projectId: ProjectId, id: BottomPanelId) => void;
}

/**
 * 项目现场生命周期动作（**不进任何 facade**：面板消费者永远不该 prune）。
 *
 * 单独一格的理由：`zoneSlice` / `bottomSlice` 的每个 action 都以「该项目还活着」为前提，
 * 而「整行现场随项目消失」是另一个改变理由（项目列表变了，不是用户摆了摆面板）。
 */
export interface ScopeSlice {
  /**
   * 删掉这些项目的视图现场（项目已从列表消失）。
   *
   * 调用方必须先证明「项目真的没了」而不是「列表还没加载」—— 判据见
   * `app/bootstrap/projectUiScopePrune.ts`（`projects === []` 时必须 no-op）。
   */
  dropProjects: (projectIds: readonly string[]) => void;
}

/** 容器全量形状（`create<UiStateStore>()` 的泛型）。 */
export type UiStateStore = UiContainerState & LayoutSlice & ZoneSlice & BottomSlice & ScopeSlice;

/**
 * `dockStore` facade 的类型：只有偏好 + zone 动作。
 *
 * 收窄的意义：`useDockStore((s) => s.zones)` **编译不过**（`zones` 不在这个类型里），
 * 于是「合并成一个容器」不会让 43 个消费点顺势读遍全局状态；读单项目现场必须走
 * `selectDockLayoutState` 投影（红线 17）。
 */
export type DockSlice = LayoutSlice & ZoneSlice;

/** `bottomPanelStore` facade 的类型：只有底部动作 + 投影所需的上下文两字段。 */
export type BottomPanelSlice = Pick<UiContainerState, 'byProject' | 'initialContext'> & BottomSlice;
