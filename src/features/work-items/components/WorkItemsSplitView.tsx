import React from 'react';

import { ISLAND_SPLIT_GROUP_CLASS } from '@/layout/islands';
import { usePersistedSplit } from '@/shared/hooks/usePersistedSplit';
import { Island } from '@/ui/Island';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/ui/Resizable';

/**
 * Tasks 的「看板 + 浮动详情」布局（design §4.2b）：Board 与 List 共用这一条契约。
 *
 * 主内容始终铺满底层，详情通过透明 overlay 浮在右侧，形成参考 UI 中的悬浮卡片：
 * 看板列不会因为详情打开而被压窄，详情关闭时也不会重排或重建主内容。overlay 左侧
 * 设为穿透，只有详情卡片和拖拽手柄接收指针事件。
 *
 * 详情宽度仍由 `react-resizable-panels` 管理并持久化。分栏的左侧面板是透明占位，只负责
 * 给右侧浮动卡片提供可拖拽的宽度比例；真实的看板内容在它下面独立渲染。
 *
 * `usePersistedSplit` 继续拥有布局存储，避免把视图比例写入 `workItemsStore`。条件面板仍然
 * 恒声明两个 `panelIds`，保证打开详情不会重置已保存的宽度。
 *
 * # 为什么名字里还留着 `SplitView`
 *
 * 它仍然是**这座分栏的唯一拥有者** —— 持久化的宽度、拖拽手柄、两个 `panelIds` 都在这里。
 * 只是分栏不再把主内容切窄，而是给浮动卡片供一个比例。换名字会让 8 个文件里的引用与
 * `usePersistedSplit` 的文档先例一起漂移，而名字里的 `Split` 描述的仍然是真的。
 *
 * # 三种画法的代价（写下来，免得反复推倒）
 *
 * | 画法 | 主内容 | 详情 | 代价 |
 * | --- | --- | --- | --- |
 * | `absolute inset-0` 覆盖 | 被整层替换，回来时列全重建 | 占满 | 丢掉滚动位置与选择上下文 |
 * | 普通分栏里的第二座岛 | 被压窄 38%，窄窗口下看板挤成半列 | 固定面板 | 两个面板抢宽度 |
 * | **透明 overlay + 浮动卡片**（当前） | 始终满宽、不重建 | 浮在右边缘 | **详情会遮住看板右缘，且拖手柄时左侧没有视觉反馈** |
 *
 * 第三种是选定的：它把「看全局」与「看详情」从互斥变成共存，代价只是遮挡，而遮挡随卡片
 * 宽度变化、用户自己可以拖。
 */
interface WorkItemsSplitViewProps {
  /** 主内容（Board 的列 / List 的列表区）。 */
  main: React.ReactNode;
  /** 详情内容；`null` = 没有选中项。 */
  detail: React.ReactNode | null;
}

const MAIN_PANEL_ID = 'work-items-main';
const DETAIL_PANEL_ID = 'work-items-detail';
const PANEL_IDS = [MAIN_PANEL_ID, DETAIL_PANEL_ID];
const SPLIT_ID = 'neeko-work-items-split';
const DEFAULT_SPLIT: Record<string, number> = { [MAIN_PANEL_ID]: 62, [DETAIL_PANEL_ID]: 38 };
const PANEL_MIN_PX = 220;

const WorkItemsSplitView: React.FC<WorkItemsSplitViewProps> = React.memo(({ main, detail }) => {
  const layout = usePersistedSplit(SPLIT_ID, PANEL_IDS);

  return (
    <div className="relative min-h-0 flex-1">
      <div className="h-full min-h-0">{main}</div>

      {detail === null ? null : (
        <div
          data-testid="work-items-detail-floating"
          className="pointer-events-none absolute inset-0 z-20 p-1.5"
        >
          <ResizablePanelGroup
            orientation="horizontal"
            id={SPLIT_ID}
            className={`pointer-events-none h-full w-full ${ISLAND_SPLIT_GROUP_CLASS}`}
            defaultLayout={layout.defaultLayout ?? DEFAULT_SPLIT}
            onLayoutChanged={layout.onLayoutChanged}
          >
            {/* 透明占位只负责让右侧浮动详情继承可拖动宽度，左侧指针穿透到看板。 */}
            <ResizablePanel
              id={MAIN_PANEL_ID}
              minSize={PANEL_MIN_PX}
              className="pointer-events-none min-w-0"
            />
            <ResizableHandle id="work-items-detail-handle" className="pointer-events-auto" />
            <ResizablePanel
              id={DETAIL_PANEL_ID}
              minSize={PANEL_MIN_PX}
              className="pointer-events-auto min-w-0"
            >
              {/* 浮动详情卡片：独立边界、圆角和阴影，内容继续由详情组件自己滚动。 */}
              <Island
                data-testid="work-items-detail-island"
                className="h-full rounded-xl shadow-xl"
              >
                {detail}
              </Island>
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
      )}
    </div>
  );
});
WorkItemsSplitView.displayName = 'WorkItemsSplitView';

export default WorkItemsSplitView;
