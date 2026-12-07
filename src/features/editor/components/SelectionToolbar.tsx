import React, { useCallback, useEffect, useRef } from 'react';

import { isEditableKeyboardTarget } from '@/shared/hooks/useKeyboardShortcuts';

import type { AiDispatchTarget } from '../selection-ai/dispatchTarget';

import { COPIED_FEEDBACK_MS } from './selection-ai/CopyActionButton';
import SelectionAiPanel, {
  type SelectionAiQuickAction,
  type SelectionAiResult,
} from './selection-ai/SelectionAiPanel';
import SelectionAiTrigger from './selection-ai/SelectionAiTrigger';

export { COPIED_FEEDBACK_MS };

export interface SelectionToolbarProps {
  visible: boolean;
  top: number;
  left: number;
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
 */
const SelectionToolbar: React.FC<SelectionToolbarProps> = ({
  visible,
  top,
  left,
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
}) => {
  /** 当前渲染的根（胶囊或面板）：Esc 判据用它区分「焦点在工具条内」。 */
  const rootRef = useRef<HTMLDivElement>(null);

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
          selectionLabel={selectionLabel}
          targets={targets}
          defaultTarget={defaultTarget}
          defaultAutoSend={defaultAutoSend}
          labelOf={labelOf}
          onAsk={onAsk}
          onQuickAction={onQuickAction}
          onCollapse={collapse}
          onClose={close}
          onCopySelection={onCopySelection}
        />
      </div>
    );
  }

  return (
    <div ref={rootRef} className="fixed z-[9999]" style={{ top, left }}>
      <SelectionAiTrigger onAsk={onOpenPanel} onCopySelection={onCopySelection} onClose={close} />
    </div>
  );
};

export default React.memo(SelectionToolbar);
