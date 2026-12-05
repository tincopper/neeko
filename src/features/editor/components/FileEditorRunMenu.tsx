import React from 'react';

import ContextMenu, { type ContextMenuItem } from '@/shared/components/ContextMenu';

/** 菜单锚点（Run/Debug 浮层位置，来自 gutter 图标的屏幕坐标）。 */
export interface FileEditorRunMenuAnchor {
  x: number;
  y: number;
}

interface Props {
  /** `null` = 不渲染（无锚点 = 没有待展示的菜单）。 */
  menu: FileEditorRunMenuAnchor | null;
  items: ContextMenuItem[];
  onClose: () => void;
}

/**
 * Run/Debug 下拉菜单（用例行与 main 入口共用）。
 *
 * 抽出的理由：它只依赖「锚点 + 菜单项 + 关闭回调」三个纯数据，与编辑器状态机无关；
 * 留在 `FileEditor` 里会让组装层多背一个渲染分支（并推高组件行数红线）。
 */
function FileEditorRunMenu({ menu, items, onClose }: Props) {
  if (!menu) return null;
  return <ContextMenu position={{ x: menu.x, y: menu.y }} items={items} onClose={onClose} />;
}

// 三个 props 在调用点都是稳定引用（state 对象 / useMemo 的 items / useCallback 的 onClose），
// 因此 memo 生效：`FileEditor` 每次渲染不再连带跑一遍本组件（见 component-guidelines「组件一律 memo」）。
export default React.memo(FileEditorRunMenu);
