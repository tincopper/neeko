import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { CloseIcon } from '@/shared/components/icons';
import { Switch, Textarea } from '@/ui';

import type { AiDispatchTarget } from '../../selection-ai/dispatchTarget';

import CopyActionButton from './CopyActionButton';
import DispatchTargetPicker from './DispatchTargetPicker';
import SelectionTranslateButton from './SelectionTranslateButton';
import ToolbarDivider from './ToolbarDivider';
import type { SelectionAiQuickAction, SelectionAiResult } from './types';
import { useBusyAction } from './useBusyAction';
import { useClampedAnchorPosition } from './useClampedAnchorPosition';

/** textarea 自动增高的上限（约 6 行）。 */
const MAX_TEXTAREA_HEIGHT = 144;

/**
 * 量测完成前的尺寸估算（宽与下方 `w-[420px]` 同步）：仅供首帧夹紧，
 * 量测完成前不可见，与 git log 右键菜单量测前按 itemCount 估算同一角色。
 */
const PANEL_FALLBACK_SIZE = { width: 420, height: 320 };

export interface SelectionAiPanelProps {
  top: number;
  left: number;
  /**
   * 碰撞检测边界容器（编辑器主体区）：面板夹紧在此矩形内，不得压上状态栏/相邻面板。
   * 缺省整个窗口视口。
   */
  containerRef?: React.RefObject<HTMLElement | null>;
  /** 选区位置标签（`path:start-end`，由调用方派生）。 */
  selectionLabel: string;
  targets: AiDispatchTarget[];
  defaultTarget: AiDispatchTarget;
  defaultAutoSend: boolean;
  labelOf: (target: AiDispatchTarget) => string;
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
  onTranslateSelection: () => Promise<SelectionAiResult>;
  canTranslateSelection: boolean;
  /** Esc 第一级：收起回胶囊（保留选区）。 */
  onCollapse: () => void;
  /** ✕ / 关闭：清掉选区。 */
  onClose: () => void;
  onCopySelection: () => void;
}

function isChatTarget(target: AiDispatchTarget): boolean {
  return target.kind === 'chat-tab' || target.kind === 'new-chat';
}

const QUICK_ACTION_LABELS: Record<SelectionAiQuickAction, string> = {
  explain: 'Explain',
  review: 'Review',
  fix: 'Fix',
};

/**
 * 选中 AI 的展开面板（设计 §6）。
 *
 * 只做交互与本地草稿状态：目标/Agent/模型草稿在这里，**消息构造与派发归宿主**；
 * 失败时宿主返回 `{ ok: false, error }`，面板保留并把错误内联展示（R9）。
 *
 * 定位与 git log 右键菜单（`ContextMenu`）同源，并经 `useClampedAnchorPosition`
 * 夹紧在边界容器（编辑器主体区）内：底部/右侧溢出只移动溢出量，不翻到锚点上方，
 * 不压状态栏与相邻面板；量测完成前隐藏避免跳动；高于边界时限高 + 内部滚动。
 * 面板高度随输入增高、错误条出现、目标切换变化、容器尺寸变化与窗口 resize，
 * 都由 hook 重测后重新夹紧。
 */
const SelectionAiPanel: React.FC<SelectionAiPanelProps> = ({
  top,
  left,
  containerRef: boundsContainerRef,
  selectionLabel,
  targets,
  defaultTarget,
  defaultAutoSend,
  labelOf,
  onAsk,
  onQuickAction,
  onTranslateSelection,
  canTranslateSelection,
  onCollapse,
  onClose,
  onCopySelection,
}) => {
  const [question, setQuestion] = useState('');
  const [target, setTarget] = useState<AiDispatchTarget>(defaultTarget);
  const [autoSend, setAutoSend] = useState(defaultAutoSend);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** 防重入 / 卸载守卫 / 失败兜底：与胶囊共用同一实现，失败落点在这里是内联错误条。 */
  const { busy, run } = useBusyAction();

  const {
    measureRef,
    mounted: panelMounted,
    pos,
    bounds,
  } = useClampedAnchorPosition({
    top,
    left,
    containerRef: boundsContainerRef,
    fallbackSize: PANEL_FALLBACK_SIZE,
  });

  // 打开即聚焦输入框（R2）；卸载守卫在 useBusyAction 内。
  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  // 自动增高：先复位再按 scrollHeight 撑开，最多 6 行。
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`;
  }, [question]);

  const handleTargetChange = useCallback((next: AiDispatchTarget) => {
    setTarget(next);
    setError(null);
  }, []);

  /** 提问与快捷动作的差别只在「带不带问题」；失败一律落内联错误条。 */
  const submitQuestion = useCallback(() => {
    const text = question.trim();
    if (text === '') return;
    return run(() => onAsk(target, text, autoSend), setError, '发送失败');
  }, [run, onAsk, target, question, autoSend]);

  const runQuickAction = useCallback(
    (action: SelectionAiQuickAction) =>
      run(() => onQuickAction(action, target, autoSend), setError, '发送失败'),
    [run, onQuickAction, target, autoSend],
  );

  const runTranslateSelection = useCallback(
    () => run(onTranslateSelection, setError, '翻译失败'),
    [run, onTranslateSelection],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCollapse();
      return;
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitQuestion();
    }
  };

  const canSend = question.trim().length > 0 && !busy;

  return (
    <div
      ref={measureRef}
      className="fixed z-[9999] w-[420px] rounded-lg bg-bg-tertiary border border-border shadow-xl"
      style={{
        top: pos.top,
        left: pos.left,
        // 量测完成前先隐藏（同 ContextMenu）：避免按估算尺寸先画再跳动。
        visibility: panelMounted ? 'visible' : 'hidden',
        // 高于边界（容器/窗口）时改为内部滚动而非溢出底边压住状态栏
        maxHeight: bounds ? `${Math.max(0, bounds.height - 8)}px` : 'calc(100vh - 8px)',
        overflowY: 'auto',
      }}
      role="dialog"
      aria-label="Ask AI"
    >
      <div className="flex items-center justify-between px-3 pt-2 pb-1">
        <span className="text-[0.72em] text-text-muted font-mono truncate" title={selectionLabel}>
          {selectionLabel}
        </span>
        <button
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition"
          onClick={onClose}
          title="Close"
          aria-label="Close"
        >
          <CloseIcon size={14} />
        </button>
      </div>

      <div className="flex items-center gap-1 px-2 pb-1.5">
        {(['explain', 'review', 'fix'] as const).map((action) => (
          <button
            key={action}
            className="px-2 py-1 rounded text-xs text-text-primary hover:bg-bg-hover font-medium transition disabled:opacity-50"
            onClick={() => void runQuickAction(action)}
            disabled={busy}
          >
            {QUICK_ACTION_LABELS[action]}
          </button>
        ))}
        <ToolbarDivider />
        {canTranslateSelection && (
          <>
            <SelectionTranslateButton onClick={runTranslateSelection} disabled={busy} />
            <ToolbarDivider />
          </>
        )}
        <CopyActionButton onCopySelection={onCopySelection} />
      </div>

      <div className="px-2 pb-2">
        <Textarea
          ref={textareaRef}
          aria-label="Question"
          placeholder="Ask about the selected code…"
          className="min-h-[56px] max-h-[144px] resize-none text-xs py-1.5"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>

      {error !== null && (
        <div
          className="mx-2 mb-2 px-2 py-1 rounded bg-accent-red/10 border border-accent-red/30 text-[0.72em] text-accent-red"
          role="alert"
        >
          {error}
        </div>
      )}

      <div className="flex flex-col gap-2 px-2 pb-2 border-t border-border pt-2">
        <DispatchTargetPicker
          targets={targets}
          value={target}
          onChange={handleTargetChange}
          labelOf={labelOf}
        />
        <div className="flex items-center justify-between gap-2">
          {isChatTarget(target) ? (
            <div className="flex items-center gap-1.5 text-[0.72em] text-text-muted">
              <Switch
                aria-label="Auto send"
                checked={autoSend}
                onCheckedChange={setAutoSend}
                className="scale-75 origin-left"
              />
              <span>Auto send</span>
            </div>
          ) : (
            <span />
          )}
          <button
            className="px-2.5 py-1 rounded bg-accent-blue text-text-on-accent text-xs font-medium hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed"
            onClick={() => void submitQuestion()}
            disabled={!canSend}
            aria-label="Send"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
};

export default React.memo(SelectionAiPanel);
