import { Languages } from 'lucide-react';
import React from 'react';

interface SelectionTranslateButtonProps {
  onClick: () => void;
  disabled?: boolean;
}

/**
 * 选区注释翻译入口按钮（胶囊与面板共用，同文案 / 图标 / 无障碍标签）。
 * 门控由容器决定（不满足条件时不渲染），本组件只管外观与点击。
 */
const SelectionTranslateButton: React.FC<SelectionTranslateButtonProps> = ({
  onClick,
  disabled = false,
}) => (
  <button
    className="flex items-center gap-1 px-2 py-1 rounded text-xs text-text-primary hover:bg-bg-hover font-medium transition disabled:opacity-50"
    onClick={onClick}
    disabled={disabled}
    title="翻译选区内注释"
    aria-label="翻译选区内注释"
  >
    <Languages size={13} className="text-accent-blue" />
    翻译
  </button>
);

export default React.memo(SelectionTranslateButton);
