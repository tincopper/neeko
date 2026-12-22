import React, { lazy, Suspense, useCallback } from 'react';

import { centerGeometryOf } from '@/app/components/centerGeometry';
import ProjectView from '@/app/components/ProjectView';
import { useWorkspaceContentState } from '@/app/hooks/useWorkspaceContentState';
import { SettingsView } from '@/features/settings';
import type { TasksLayoutProps } from '@/features/work-items/types';
import { ISLAND_SPLIT_GROUP_CLASS } from '@/layout/islands';
import { cn } from '@/lib/utils';
import { VisibilityScope } from '@/shared/contexts';
import { usePersistedSplit } from '@/shared/hooks/usePersistedSplit';
import { useTasksMaximizedPreference } from '@/shared/hooks/useTasksMaximizedPreference';
import { useAppViewStore } from '@/shared/store/appViewStore';
import { Island } from '@/ui/Island';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/ui/Resizable';

const LazyLibraryPanel = lazy(() => import('@/app/dock/wrappers/LibraryPanelWrapper'));
const LazyTasksPanel = lazy(() => import('@/app/dock/wrappers/TasksPanelWrapper'));

/** 中心内容统一的外层容器类。自带底色：任何空帧都不露出 WebView 暗底。 */
const CENTER_WRAPPER_CLASS = 'flex-1 flex flex-col overflow-hidden bg-bg-primary';

const SPLIT_ID = 'neeko-center-split';
const PROJECT_PANEL_ID = 'center-project';
const TASKS_PANEL_ID = 'center-tasks';
/**
 * 分栏格是**条件挂载**（`tasksInSplit` 才在场），但 `panelIds` 恒声明两格 ——
 * `useDefaultLayout` 按当前在场 id 集合分槽存布局，恒声明才能让「打开 tasks」
 * 不重置工作区宽度、关掉再开恢复上次拖好的比例。
 */
const CENTER_PANEL_IDS = [PROJECT_PANEL_ID, TASKS_PANEL_ID];
const DEFAULT_CENTER_SPLIT: Record<string, number> = {
  [PROJECT_PANEL_ID]: 62,
  [TASKS_PANEL_ID]: 38,
};
/** 低于它编辑器/终端挤成一竖条（px 语义，v4 数字 = 像素）。 */
const PROJECT_MIN_PX = 420;
/** 低于它看板列挤成半列。 */
const TASKS_MIN_PX = 380;

interface TasksCenterProps extends TasksLayoutProps {
  className: string;
}

/**
 * 看板在中心区的**唯一挂载定义**：分栏右格与「独占中心」两处共用同一份子树。
 *
 * 为什么要两处挂载点：`ProjectView` 必须**常驻**（TerminalInsert / file-drop 注册不能丢），
 * 所以「让位」只能把整条分栏 `hidden` 而不是摘掉它；而看板若也跟着藏，就没有「全宽」可占。
 */
const TasksCenter: React.FC<TasksCenterProps> = ({
  className,
  maximized = false,
  canMaximize = false,
  onToggleMaximize,
}) => (
  // 挂载 ≠ 可见：子树内 useWorkItems / useGithubPrs 的 mount 拉取按这个声明门控。
  // 两处挂载点都恒为可见，声明在这里让契约只有一处。
  <VisibilityScope visible>
    <div className={cn('flex min-h-0 flex-col', className)}>
      <Suspense fallback={null}>
        <LazyTasksPanel
          maximized={maximized}
          canMaximize={canMaximize}
          onToggleMaximize={onToggleMaximize}
        />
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
  // 判据唯一来源；本文件不重算布尔组合。
  const { hasRealContent } = useWorkspaceContentState();
  // 铺满偏好：全局机器级 UI 偏好（跨项目 / 跨会话保持），唯一写入点在本组件。
  const { maximized: tasksMaximized, setMaximized: setTasksMaximized } =
    useTasksMaximizedPreference();
  // 几何四态矩阵的唯一实现：`tasksOwnsCenter` 与 `tasksInSplit` 必须互斥，
  // 否则铺满时会有两份 Tasks 子树同时订阅数据 / 快捷键。
  const { tasksOwnsCenter, tasksInSplit, canMaximizeTasks } = centerGeometryOf({
    tasksActive,
    hasRealContent,
    tasksMaximized,
  });

  const handleToggleTasksMaximize = useCallback(() => {
    setTasksMaximized(!tasksMaximized);
  }, [tasksMaximized, setTasksMaximized]);

  if (appView === 'settings') {
    return (
      <div className={CENTER_WRAPPER_CLASS}>
        <SettingsView />
      </div>
    );
  }

  return (
    <div className={CENTER_WRAPPER_CLASS}>
      {/* 让位用 `hidden`（DOM 保持）：library 独占、或 tasks 铺满/工作区无内容时整条隐藏。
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
          {tasksInSplit ? (
            <>
              <ResizableHandle id="center-project-tasks-handle" />
              <ResizablePanel id={TASKS_PANEL_ID} minSize={TASKS_MIN_PX} className="min-w-0">
                <TasksCenter
                  className="h-full"
                  maximized={tasksMaximized}
                  canMaximize={canMaximizeTasks}
                  onToggleMaximize={handleToggleTasksMaximize}
                />
              </ResizablePanel>
            </>
          ) : null}
        </ResizablePanelGroup>
      </div>

      {/* tasks 独占：裸挂，禁止再套岛屿（几何只有一个所有者）；lazy chunk 与分栏右格
          是同一模块，两条路径首次都走同一份 chunk 缓存。 */}
      {tasksOwnsCenter ? (
        <TasksCenter
          className="flex-1"
          maximized={tasksMaximized}
          canMaximize={canMaximizeTasks}
          onToggleMaximize={handleToggleTasksMaximize}
        />
      ) : null}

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
