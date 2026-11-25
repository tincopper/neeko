import React, { Suspense } from 'react';

import { selectBottomPanelOwner, useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useProjectStore } from '@/shared/store/projectStore';

import { fixedPanelRegistry, type PanelPlacement } from './registry';

interface PanelHostProps {
  placement: PanelPlacement;
}

/**
 * 按 placement 渲染固定面板宿主 —— 底部固定面板的**唯一渲染闸门**。
 *
 * 底部是**单槽**：只渲染 `bottomPanelStore` 里当前项目占用的那一个面板。于是「两个底部面板
 * 同时可见」在结构上不可表达（不需要「打开 A 时顺手关 B」的补偿调用），未占用的面板**根本
 * 不 mount**（比各面板自己 `if (!open) return null` 更强：连懒加载与订阅都不发生）。
 *
 * 按项目记忆来自槽位的键：切项目 = 换键读取，上一个项目的占用不会被继承。
 *
 * placement 字段为将来 dock 统一面板体系（面板跨区移动、单一 registry）预留归位语义；
 * 非 bottom 的 placement 不做槽位过滤（当前无此类固定面板）。Suspense fallback 为 null ——
 * 面板隐藏态本就不占位，lazy 加载瞬间无闪烁。
 */
function PanelHost({ placement }: PanelHostProps) {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const owner = useBottomPanelStore((s) => selectBottomPanelOwner(s, activeProjectId));
  const panels = fixedPanelRegistry.filter(
    (p) => p.placement === placement && (placement !== 'bottom' || p.id === owner),
  );
  if (panels.length === 0) return null;
  return (
    <Suspense fallback={null}>
      {panels.map(({ id, Component }) => (
        <Component key={id} />
      ))}
    </Suspense>
  );
}

export default React.memo(PanelHost);
