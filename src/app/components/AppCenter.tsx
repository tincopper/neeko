import React, { lazy, Suspense } from 'react';

import ProjectView from '@/app/components/ProjectView';
import { useWorkspaceContentState } from '@/app/hooks/useWorkspaceContentState';
import { SettingsView } from '@/features/settings';
import { ISLAND_SPLIT_GROUP_CLASS } from '@/layout/islands';
import { cn } from '@/lib/utils';
import { VisibilityScope } from '@/shared/contexts';
import { usePersistedSplit } from '@/shared/hooks/usePersistedSplit';
import { useAppViewStore } from '@/shared/store/appViewStore';
import { Island } from '@/ui/Island';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/ui/Resizable';

/** Lazy LibraryPanelWrapper — same chunk-splitting as the dock registry. */
const LazyLibraryPanel = lazy(() => import('@/app/dock/wrappers/LibraryPanelWrapper'));

/** Lazy TasksPanelWrapper —— 同一分块策略：不打开工作项就不加载那个域的代码。 */
const LazyTasksPanel = lazy(() => import('@/app/dock/wrappers/TasksPanelWrapper'));

/** 中心内容统一的外层容器类。自带底色：任何空帧都不露出 WebView 暗底。 */
const CENTER_WRAPPER_CLASS = 'flex-1 flex flex-col overflow-hidden bg-bg-primary';

/**
 * 中心分栏（2026-11-22）：**工作区 │ 看板并存**。
 *
 * 点 dock 的 Tasks 不再把 ProjectView 整个换掉——Tasks 面板按**激活项目**展示工作项，
 * 盖掉工作区等于断了「我在看哪个项目」的上下文（panelMeta tasks 声明行的意图，由
 * `DOCK_VIEW_META` 不声明 `centerTakeover` 兑现：打开 tasks 不动左栏）。
 * library 仍是中心独占视图：打开时整条分栏让位（`hidden` 在包装 div 上，ProjectView
 * 的 DOM 节点保持不变）。
 *
 * # 分栏格是**条件挂载**（tasksActive 才在场），但 `panelIds` 恒声明两格
 *
 * 这是 `useDefaultLayout` 对「条件渲染面板」的既定用法（`WorkItemsSplitView` 文档化先例，
 * 已收敛到 `usePersistedSplit`）：它按当前在场 id 集合分槽存布局，所以「打开 tasks」不会把
 * 工作区的宽度重置一次；关掉 tasks 即卸载右格（不占几何），重开恢复上次拖好的比例。
 *
 * # 工作区无内容 ⇒ 看板**独占中心**（声明式几何，不是命令式折叠）
 *
 * 工作区只有引导页/欢迎页这种填充态时，整个分栏让位（`hidden`），Tasks 以全宽容器顶上——
 * 与 Library 让位的结构完全同构。判据唯一来源：`useWorkspaceContentState().hasRealContent`
 * （凭据页与编辑器/终端 tab = 真内容；引导页/欢迎页 = 填充态）。**决策不在本文件重算**：
 * 这里只问「有没有真内容」，不拼 `needsRemoteAuth || centerHasTabs`。
 *
 * 曾经用「左格命令式 collapse」（v4 Panel collapsible + panelRef）实现这一效果，
 * 被否决两次：①条件格与 Group 同帧挂载时组处于 `defaultLayoutDeferred`，当帧命令会被
 * 首个 ResizeObserver 的**等分**结算覆盖（实测分栏停在 50/50）；②「当帧 + 双 rAF 各发
 * 一次」虽能让折叠站住，但折叠态仍是「0% 格 + 残留 handle + gap」的几何，观感与全宽
 * 有别。声明式让位没有这两类问题：hidden 是 CSS 事实，没有任何结算可以覆盖它；
 * ProjectView 在 hidden 分栏里保持挂载，TerminalInsert / file-drop 注册不丢。
 */
const SPLIT_ID = 'neeko-center-split';
const PROJECT_PANEL_ID = 'center-project';
const TASKS_PANEL_ID = 'center-tasks';
/** `usePersistedSplit` 对「条件渲染面板」的既定用法：panelIds 恒声明两格（见上）。 */
const CENTER_PANEL_IDS = [PROJECT_PANEL_ID, TASKS_PANEL_ID];
const DEFAULT_CENTER_SPLIT: Record<string, number> = {
  [PROJECT_PANEL_ID]: 62,
  [TASKS_PANEL_ID]: 38,
};
/** 低于它编辑器/终端挤成一竖条（px 语义，v4 数字 = 像素）。 */
const PROJECT_MIN_PX = 420;
/** 低于它看板列挤成半列。 */
const TASKS_MIN_PX = 380;

/**
 * 看板在中心区的**唯一挂载定义**：分栏右格与「独占中心」两处共用同一份子树。
 *
 * 为什么要两处挂载点而不是一处：ProjectView 必须**常驻**（TerminalInsert / file-drop
 * 注册不能丢），所以「让位」只能是把整条分栏藏起来，而不是把 ProjectView 从树上摘掉；
 * 而看板若也跟着藏，就没有「全宽」可占。两个挂载点是这条约束的直接后果。
 *
 * 代价（已收敛到可接受）：工作区从填充态变成真内容（如看板里 Run 出终端 tab）时
 * `hasRealContent` 翻转，面板会从全宽容器**搬到**右格 —— 一次重挂。重挂的可观测损失
 * 只剩搜索词（`view` 偏好走 localStorage，选中项在 `workItemsStore.selectedIdByProject`
 * 的槽位里活过重挂）。比命令式折叠的「0% 格 + 残留 handle」可接受。
 */
const TasksCenter: React.FC<{ className: string }> = ({ className }) => (
  // 挂载 ≠ 可见（VisibilityScope 第一性原理）：子树内 useWorkItems / useGithubPrs 的
  // mount 拉取按这个声明门控。两处挂载点都恒为可见，声明在这里让契约只有一处。
  <VisibilityScope visible>
    <div className={cn('flex min-h-0 flex-col', className)}>
      <Suspense fallback={null}>
        <LazyTasksPanel />
      </Suspense>
    </div>
  </VisibilityScope>
);
TasksCenter.displayName = 'TasksCenter';

function AppCenter() {
  const appView = useAppViewStore((s) => s.appView);
  const libraryActive = appView === 'library';
  const tasksActive = appView === 'tasks';
  const layout = usePersistedSplit(SPLIT_ID, CENTER_PANEL_IDS);
  // 工作区有没有**真内容**（判据唯一来源；本文件不重算布尔组合）。
  const { hasRealContent } = useWorkspaceContentState();
  // 看板独占中心：tasks 打开 ∧ 工作区只剩填充态（引导页/欢迎页）。
  const tasksOwnsCenter = tasksActive && !hasRealContent;

  if (appView === 'settings') {
    return (
      <div className={CENTER_WRAPPER_CLASS}>
        <SettingsView />
      </div>
    );
  }

  return (
    <div className={CENTER_WRAPPER_CLASS}>
      {/* 工作区 │ 看板 分栏。两种让位都走 hidden（DOM 保持）：library 独占时整条让位；
          tasks 独占（工作区无真内容）时同样整条让位、Tasks 全宽容器顶上（下方）。
          ⚠️ `hidden` 必须加在这层**普通包装 div** 上，不能加在 Group 上 —— v4 的 Group
          自带 inline `display: flex`（行内样式优先级高于任何 class），写在 Group 上
          `.hidden` 永远不生效（实测症状：让位后引导页与看板上下各占一半）。 */}
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          (libraryActive || tasksOwnsCenter) && 'hidden',
        )}
      >
        <ResizablePanelGroup
          orientation="horizontal"
          id={SPLIT_ID}
          className={cn('min-h-0 flex-1', ISLAND_SPLIT_GROUP_CLASS)}
          defaultLayout={layout.defaultLayout ?? DEFAULT_CENTER_SPLIT}
          onLayoutChanged={layout.onLayoutChanged}
        >
          <ResizablePanel id={PROJECT_PANEL_ID} minSize={PROJECT_MIN_PX} className="min-w-0">
            <Island className="h-full flex-1">
              <ProjectView />
            </Island>
          </ResizablePanel>
          {tasksActive && hasRealContent ? (
            <>
              <ResizableHandle id="center-project-tasks-handle" />
              <ResizablePanel id={TASKS_PANEL_ID} minSize={TASKS_MIN_PX} className="min-w-0">
                <TasksCenter className="h-full" />
              </ResizablePanel>
            </>
          ) : null}
        </ResizablePanelGroup>
      </div>

      {/* tasks 独占：看板以全宽容器顶上（工作区无真内容 ⇒ 分栏整条 hidden）。
          裸挂，禁止再套岛屿（几何只有一个所有者）；lazy chunk 与分栏右格是同一模块，
          两条路径首次都走同一份 chunk 缓存。 */}
      {tasksOwnsCenter ? <TasksCenter className="flex-1" /> : null}

      {/* Library 自带双岛 + 海面：裸挂（仅 hidden 切换的透明包装），禁止再套岛屿。
          启动即在隐藏态挂载 ⇒ chunk 提前解析完，点击只改 display，不产生首帧空绘制。 */}
      <VisibilityScope visible={libraryActive}>
        <div
          className={cn('flex-1 flex flex-col min-h-0 overflow-hidden', !libraryActive && 'hidden')}
        >
          <Suspense fallback={null}>
            <LazyLibraryPanel />
          </Suspense>
        </div>
      </VisibilityScope>
    </div>
  );
}

export default React.memo(AppCenter);
