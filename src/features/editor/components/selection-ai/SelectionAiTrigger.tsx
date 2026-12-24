import { Sparkles } from 'lucide-react';
import React, { useCallback } from 'react';

import { CloseIcon } from '@/shared/components/icons';
import { notify } from '@/shared/store/notificationStore';

import CopyActionButton from './CopyActionButton';
import SelectionTranslateButton from './SelectionTranslateButton';
import ToolbarDivider from './ToolbarDivider';
import type { SelectionAiResult } from './types';
import { useBusyAction } from './useBusyAction';

/**
 * 当前平台的「Ask AI」快捷键文案。
 *
 * 判据只看 `navigator.platform`（WKWebView 在 macOS 上是 MacIntel，Windows 是 Win32）。
 * 导出以便确定性单测：组件默认值在 jsdom 里依赖运行平台，测试不应跟环境赌。
 */
export function platformShortcutLabel(
  platform: string = typeof navigator !== 'undefined' ? navigator.platform : '',
): string {
  return /mac|iphone|ipad/i.test(platform) ? '⌘K' : 'Ctrl K';
}

/** 胶囊的失败出口：统一走通知中心（面板走内联错误条，两者策略本就不同）。 */
const notifyError = (message: string): void => {
  notify(message, 'error');
};

interface SelectionAiTriggerProps {
  onAsk: () => void;
  onCopySelection: () => void;
  onClose: () => void;
  /** 选区注释翻译（共享控制器；失败经通知中心提示）。 */
  onTranslateSelection: () => Promise<SelectionAiResult>;
  /** 可编辑 / 非预览 / 语言支持注释翻译时才显示翻译入口。 */
  canTranslateSelection: boolean;
  /** 覆盖快捷键文案（测试 / 未来自定义键位）。 */
  shortcutLabel?: string;
}

/**
 * 紧凑胶囊：`✦ Ask AI  ⌘K │ 翻译 │ 复制 │ 关闭`。
 *
 * 只负责展示与入口回调；展开态由容器决定（点击「Ask AI」= 请求展开）。
 */
const SelectionAiTrigger: React.FC<SelectionAiTriggerProps> = ({
  onAsk,
  onCopySelection,
  onClose,
  onTranslateSelection,
  canTranslateSelection,
  shortcutLabel,
}) => {
  const { busy, run } = useBusyAction();
  const handleTranslate = useCallback(
    () => run(onTranslateSelection, notifyError, '翻译失败'),
    [run, onTranslateSelection],
  );

  return (
    <div
      className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-bg-tertiary border border-border shadow-lg whitespace-nowrap"
      role="toolbar"
      aria-label="Selection AI"
    >
      <button
        className="flex items-center gap-1 px-2 py-1 rounded text-xs text-text-primary hover:bg-bg-hover font-medium transition"
        onClick={onAsk}
        title="Ask AI about the selected code"
      >
        <Sparkles size={13} className="text-accent-blue" />
        Ask AI
        <span className="ml-0.5 px-1 rounded bg-bg-primary text-[0.72em] text-text-muted border border-border">
          {shortcutLabel ?? platformShortcutLabel()}
        </span>
      </button>
      {canTranslateSelection && (
        <>
          <ToolbarDivider />
          <SelectionTranslateButton onClick={handleTranslate} disabled={busy} />
        </>
      )}
      <ToolbarDivider />
      <CopyActionButton onCopySelection={onCopySelection} />
      <ToolbarDivider />
      <button
        className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition"
        onClick={onClose}
        title="Close"
        aria-label="Close"
      >
        <CloseIcon size={14} />
      </button>
    </div>
  );
};

export default React.memo(SelectionAiTrigger);
