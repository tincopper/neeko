import { useConnectionProjectContext } from '@/shared/contexts/ConnectionProjectContext';
import { useConnectionStore } from '@/shared/store/connectionStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { hasCenterTabs } from '@/shared/store/editorTabSelectors';
import { useProjectStore } from '@/shared/store/projectStore';
import { useActiveWorkspaceKey } from '@/shared/store/workspaceStore';
import { needsRemoteAuthOf } from '@/shared/utils/remoteProject';
import { tabSpaceKeyOf } from '@/shared/utils/tabIdentity';

/**
 * 中心区 tabKey（工作区 │ 看板分栏判据的输入）。
 *
 * 推导与 ProjectView 同源（worktree 有独立 tab 空间）；**判据本体**在
 * `editorTabSelectors.hasCenterTabs`（唯一实现点）。此前 tabKey 推导只住在
 * ProjectView 里，AppCenter 要同一份事实时抽到这里 —— 两处消费、一处推导。
 */
export function useCenterTabKey(): string {
  const activeProject = useProjectStore((s) => s.activeProject);
  const activeWorkspaceKey = useActiveWorkspaceKey(activeProject?.id ?? null);
  return activeProject?.id
    ? (activeWorkspaceKey ?? tabSpaceKeyOf({ kind: 'app' }))
    : tabSpaceKeyOf({ kind: 'app' });
}

/**
 * 中心区的**四态**（`ProjectView` 的路由就是它的 render 分支）。
 *
 * 单列成一个联合类型而不是「几个布尔给消费方自己拼」：布尔组合有 2^3 种取值，
 * 其中多数不可达，而每加一档就要所有消费方回来重算一遍 —— 那是把状态机的知识
 * 复制到每个消费点（典型后果：新增第五态后，分栏几何与路由静默分叉）。
 */
export type CenterState = 'credentials' | 'editor' | 'guide' | 'welcome';

export interface WorkspaceContentState {
  /** 中心区当前是哪一态 —— 路由（ProjectView）与几何（AppCenter）共读这一个值。 */
  centerState: CenterState;
  /**
   * 中心区是否承载**真内容**（凭据页 / 编辑器终端）。
   * `guide`（引导页）与 `welcome`（欢迎页）是**填充态**：它们不占几何，看板可独占中心。
   */
  hasRealContent: boolean;
}

/** 真内容 = 有待办或有工作面的两态；填充态不占中心几何。 */
const REAL_CONTENT_STATES: ReadonlySet<CenterState> = new Set<CenterState>([
  'credentials',
  'editor',
]);

/**
 * 四态判定的**纯函数**（优先级 = 表示从上到下写死的那个顺序）：
 * 凭据页 → 编辑器 → 引导页 → 欢迎页。
 *
 * 抽成纯函数是为了能直测 2×2×2 的全部组合（含不可达组合的稳定行为），
 * 而不必为每种组合搭一套 store。
 */
export function centerStateOf(input: {
  needsRemoteAuth: boolean;
  centerHasTabs: boolean;
  activeProject: boolean;
}): CenterState {
  if (input.needsRemoteAuth) return 'credentials';
  if (input.centerHasTabs) return 'editor';
  if (input.activeProject) return 'guide';
  return 'welcome';
}

/**
 * 中心区状态的**唯一判据源**：ProjectView 的四态路由与 AppCenter 的分栏几何都读它。
 *
 * 判据分叉的症状是「AppCenter 把工作区收起了、ProjectView 却在渲染内容」（或反向）。
 * 这里同时收敛两件事：**输入**（tabKey 推导、entries 订阅、凭据表）与**决策**
 * （`centerStateOf`）—— 只收敛输入是不够的，消费方仍会各自再拼一次布尔。
 *
 * 判据与可见性正交（`VisibilityScope` 另有契约，消费方不同）。
 */
export function useWorkspaceContentState(): WorkspaceContentState {
  // 严格消费（无 Provider 即抛）：本 hook 是中心区几何的输入，静默兜底会让
  // 「远程项目恒未鉴权」这类错误以「看板不独占」的形态无声发生。
  const { remoteAuthStore } = useConnectionProjectContext();
  // 订阅 entries（而非 getState 快照）：entry 增删要触发重算（凭据页出现/消失）。
  const remoteEntries = useConnectionStore((s) => s.remoteEntries);
  const activeProject = useProjectStore((s) => s.activeProject);
  const tabKey = useCenterTabKey();
  const centerHasTabs = useEditorStore((s) => hasCenterTabs(s, tabKey));

  const centerState = centerStateOf({
    needsRemoteAuth: needsRemoteAuthOf(activeProject, remoteEntries, remoteAuthStore),
    centerHasTabs,
    activeProject: activeProject !== null,
  });

  return { centerState, hasRealContent: REAL_CONTENT_STATES.has(centerState) };
}
