import React, { useCallback, useEffect, useRef, useState } from 'react';

import { isEditableKeyboardTarget } from '@/shared/hooks/useKeyboardShortcuts';

import type { AiDispatchTarget } from '../selection-ai/dispatchTarget';

import { COPIED_FEEDBACK_MS } from './selection-ai/CopyActionButton';
import SelectionAiPanel from './selection-ai/SelectionAiPanel';
import SelectionAiTrigger from './selection-ai/SelectionAiTrigger';
import type { SelectionAiQuickAction, SelectionAiResult } from './selection-ai/types';
import { useClampedAnchorPosition } from './selection-ai/useClampedAnchorPosition';

export { COPIED_FEEDBACK_MS };

/**
 * 胶囊出现的等待时长（导出常量纪律同 `COPIED_FEEDBACK_MS`：实现与测试共用一份阈值）。
 * 选中一个字就立刻弹胶囊会打断连续拖选——等选区停稳 300ms 才出现；
 * 选区还在变（锚点变化）则重新计时。已显示后跟随锚点移动不再延迟；
 * ⌘K 开面板是明确意图，不走这条延迟。
 */
export const SELECTION_TOOLBAR_SHOW_DELAY_MS = 300;

/** 胶囊量测完成前的尺寸估算（不可见首帧用；实测后以真实尺寸夹紧）。 */
const CAPSULE_FALLBACK_SIZE = { width: 220, height: 36 };

export interface SelectionToolbarProps {
  visible: boolean;
  top: number;
  left: number;
  /**
   * 碰撞检测边界容器（编辑器主体区）：胶囊与面板都夹紧在此矩形内，
   * 不得压上状态栏/相邻面板。缺省整个窗口视口。
   */
  containerRef?: React.RefObject<HTMLElement | null>;
  /** 选区位置标签（`path:start-end`）。 */
  selectionLabel: string;
  /** 展开态由宿主持有（点击胶囊与 ⌘K 是同一状态的两个入口）。 */
  panelOpen: boolean;
  targets: AiDispatchTarget[];
  defaultTarget: AiDispatchTarget;
  defaultAutoSend: boolean;
  labelOf: (target: AiDispatchTarget) => string;
  onOpenPanel: () => void;
  /** Esc 第一级：收起回胶囊（选区保留）。 */
  onCollapsePanel: () => void;
  onClose: () => void;
  /** 收起 / 关闭后把焦点还给编辑器（设计 §6；视图层注入，宿主不持有 EditorView）。 */
  onRequestEditorFocus?: () => void;
  onCopySelection: () => void;
  onAsk: (
    target: AiDispatchTarget,
    question: string,
    autoSend: boolean,
  ) => Promise<SelectionAiResult>;
  onQuickAction: (
    action: SelectionAiQuickAction,
    target: AiDispatchTarget,
    autoSend: boolean,
  ) => Promise<SelectionAiResult>;
  /** 选区注释翻译（共享控制器；门控由视图层算好）。 */
  onTranslateSelection: () => Promise<SelectionAiResult>;
  canTranslateSelection: boolean;
}

/**
 * 选区 AI 的容器：**胶囊 ⇄ 面板**。
 *
 * 两态共用宿主持有的 `panelOpen`（⌘K 与点击是同一事实）。Esc 的两级语义也在这里
 * 统一：面板开 → 收起回胶囊；胶囊态 → 关闭（清选区）。
 *
 * 文档级 Esc 监听是必要的 —— 收起后焦点回到编辑器，第二级 Esc 不再经过面板 DOM。
 * 面板自己的 `onKeyDown` 会先 `preventDefault()`，本监听据 `defaultPrevented` 让路，
 * 不会一次按键降两级。
 *
 * 胶囊不随选区出现立即渲染：等选区停稳 `SELECTION_TOOLBAR_SHOW_DELAY_MS`
 * （锚点变化重置计时），避免选中单个字/拖选途中就弹出阻挡视线。
 */
const SelectionToolbar: React.FC<SelectionToolbarProps> = ({
  visible,
  top,
  left,
  containerRef,
  selectionLabel,
  panelOpen,
  targets,
  defaultTarget,
  defaultAutoSend,
  labelOf,
  onOpenPanel,
  onCollapsePanel,
  onClose,
  onRequestEditorFocus,
  onCopySelection,
  onAsk,
  onQuickAction,
  onTranslateSelection,
  canTranslateSelection,
}) => {
  /** 当前渲染的根（胶囊或面板）：Esc 判据用它区分「焦点在工具条内」。 */
  const rootRef = useRef<HTMLDivElement | null>(null);

  /** 胶囊定位：与面板同一套碰撞检测（夹紧在边界容器内，不压状态栏）。 */
  const {
    measureRef: capsuleMeasureRef,
    mounted: capsuleMounted,
    pos: capsulePos,
  } = useClampedAnchorPosition({
    top,
    left,
    containerRef,
    fallbackSize: CAPSULE_FALLBACK_SIZE,
  });
  const setCapsuleRootRef = useCallback(
    (el: HTMLDivElement | null) => {
      rootRef.current = el;
      capsuleMeasureRef(el);
    },
    [capsuleMeasureRef],
  );

  /**
   * 胶囊「已停稳可显示」状态：只由延迟定时器置位（异步回调，不同步 setState）；
   * 选区消失（visible 落下）时在渲染期调整回落位——React 官方的「按 props 变化重置 state」模式。
   */
  const [capsuleShown, setCapsuleShown] = useState(false);
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) setCapsuleShown(false);
  }

  useEffect(() => {
    if (!visible || panelOpen || capsuleShown) return;
    const timer = setTimeout(() => setCapsuleShown(true), SELECTION_TOOLBAR_SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [visible, panelOpen, top, left, capsuleShown]);

  const collapse = useCallback(() => {
    onCollapsePanel();
    onRequestEditorFocus?.();
  }, [onCollapsePanel, onRequestEditorFocus]);

  const close = useCallback(() => {
    onClose();
    onRequestEditorFocus?.();
  }, [onClose, onRequestEditorFocus]);

  /**
   * Esc 是否属于本工具条 —— 判据是**焦点上下文**，不是「工具条是否可见」。
   *
   * 用户按 Esc 是在关闭「当前所处的层」：焦点在编辑器里（收起后第二级）或工具条内
   * （胶囊按钮 / 面板）时归我们；焦点在其它文本控件（Chat composer、搜索框、终端）
   * 时必须让路，否则一次 Esc 会顺带关掉选区工具条并抢走焦点。
   *
   * 复用 `isEditableKeyboardTarget`：它已把 CodeMirror 排除在「可编辑控件」之外，
   * 正好表达「编辑器 → 处理，其它输入 → 让路」，不另造第三份判据。
   */
  const shouldHandleEscape = useCallback((target: EventTarget | null): boolean => {
    if (rootRef.current && target instanceof Node && rootRef.current.contains(target)) {
      return true;
    }
    if (!(target instanceof HTMLElement)) return true; // document / body / 无焦点
    return !isEditableKeyboardTarget(target);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!shouldHandleEscape(e.target)) return;
      e.preventDefault();
      if (panelOpen) collapse();
      else close();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [visible, panelOpen, collapse, close, shouldHandleEscape]);

  if (!visible) return null;

  if (panelOpen) {
    return (
      // `contents`：只提供「工具条内」的 DOM 边界，不参与布局（面板仍是 fixed）。
      <div ref={rootRef} className="contents">
        <SelectionAiPanel
          top={top}
          left={left}
          containerRef={containerRef}
          selectionLabel={selectionLabel}
          targets={targets}
          defaultTarget={defaultTarget}
          defaultAutoSend={defaultAutoSend}
          labelOf={labelOf}
          onAsk={onAsk}
          onQuickAction={onQuickAction}
          onTranslateSelection={onTranslateSelection}
          canTranslateSelection={canTranslateSelection}
          onCollapse={collapse}
          onClose={close}
          onCopySelection={onCopySelection}
        />
      </div>
    );
  }

  // 延迟窗口内选区已存在但胶囊尚未停稳：不渲染（Esc 监听仍在，可提前取消选区）。
  if (!capsuleShown) return null;

  return (
    <div
      ref={setCapsuleRootRef}
      data-testid="selection-toolbar-capsule"
      className="fixed z-[9999]"
      style={{
        top: capsulePos.top,
        left: capsulePos.left,
        visibility: capsuleMounted ? 'visible' : 'hidden',
      }}
    >
      <SelectionAiTrigger
        onAsk={onOpenPanel}
        onCopySelection={onCopySelection}
        onClose={close}
        onTranslateSelection={onTranslateSelection}
        canTranslateSelection={canTranslateSelection}
      />
    </div>
  );
};

export default React.memo(SelectionToolbar);
