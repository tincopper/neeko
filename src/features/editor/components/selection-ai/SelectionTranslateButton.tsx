import { Languages } from 'lucide-react';
import React from 'react';

interface SelectionTranslateButtonProps {
  onClick: () => void;
  disabled?: boolean;
}

/**
 * 翻译入口的 hover 提示与无障碍标签（实现与测试共用一份）。
 *
 * 阈值导出为模块级常量（同 `COPIED_FEEDBACK_MS` 纪律）：此前该文案在实现里写一遍、
 * 在 3 个测试文件里另写 7 遍，改文案必然漏改断言，而漏改只表现为测试悄悄失配。
 */
export const SELECTION_TRANSLATE_LABEL = 'Translate comments in selection';

/**
 * 选区注释翻译入口按钮（胶囊与面板共用，图标按钮 + 英文 hover 提示）。
 * 门控由容器决定（不满足条件时不渲染），本组件只管外观与点击。
 */
const SelectionTranslateButton: React.FC<SelectionTranslateButtonProps> = ({
  onClick,
  disabled = false,
}) => (
  <button
    className="flex items-center justify-center p-1 rounded text-text-primary hover:bg-bg-hover transition disabled:opacity-50"
    onClick={onClick}
    disabled={disabled}
    title={SELECTION_TRANSLATE_LABEL}
    aria-label={SELECTION_TRANSLATE_LABEL}
  >
    <Languages size={14} className="text-accent-blue" />
  </button>
);

export default React.memo(SelectionTranslateButton);
