import { Check, Copy } from 'lucide-react';
import React from 'react';

import { useTransientFlag } from '@/shared/hooks/useTransientFlag';

/**
 * ✓ 反馈持续时长（ms）。
 *
 * 阈值导出为模块级常量（`component-guidelines.md`）：该时长同时约束实现与测试断言，
 * 散成字面量时改时长必然漏改一处，而漏改不会被任何测试抓到。
 */
export const COPIED_FEEDBACK_MS = 1500;

interface CopyActionButtonProps {
  /** 复制选中文本（剪贴板写入由宿主注入，组件零业务逻辑）。 */
  onCopySelection: () => void;
}

/**
 * 复制动作按钮 —— 胶囊与面板共用。
 *
 * 计时器与自动回落复用 `useTransientFlag`（复制 ✓ 反馈的唯一实现）——
 * 不在本地重写 state + setTimeout：那正是过去 4 份实现里 3 份漏掉卸载清理的成因。
 */
const CopyActionButton: React.FC<CopyActionButtonProps> = ({ onCopySelection }) => {
  const { flag: copied, flash } = useTransientFlag(COPIED_FEEDBACK_MS);

  const handleClick = () => {
    onCopySelection();
    flash();
  };

  return (
    <button
      className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition"
      onClick={handleClick}
      title={copied ? 'Copied' : 'Copy selection'}
      aria-label={copied ? 'Copied' : 'Copy'}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
};

export default React.memo(CopyActionButton);
