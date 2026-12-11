import { RefreshCw } from 'lucide-react';
import React from 'react';

import { cn } from '@/lib/utils';

export type RefreshIconButtonSize = 'xs' | 'sm' | 'md';

export interface RefreshIconButtonProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'aria-label' | 'title' | 'disabled' | 'onClick' | 'children'
> {
  /** 是否正在刷新。由持有刷新动作的 hook / store 提供，不在此组件内维护。 */
  refreshing: boolean;
  /** 触发刷新动作。 */
  onRefresh: () => void;
  /** 图标按钮的可访问名称。 */
  label: string;
  /** 悬停提示；未提供时复用 label。 */
  title?: string;
  /** 与刷新状态无关的额外禁用原因。 */
  disabled?: boolean;
  /** 工具栏密度档位。 */
  size?: RefreshIconButtonSize;
  /** 可选的测试标识，挂在图标上以兼容现有图标断言。 */
  'data-testid'?: string;
}

const SIZE_CLASSES: Record<RefreshIconButtonSize, string> = {
  xs: 'size-5',
  sm: 'size-6',
  md: 'size-7',
};

const ICON_SIZES: Record<RefreshIconButtonSize, number> = {
  xs: 12,
  sm: 13,
  md: 14,
};

const BASE_CLASSES =
  'inline-flex shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors ' +
  'hover:bg-bg-hover hover:text-text-primary focus-visible:outline-none ' +
  'focus-visible:ring-2 focus-visible:ring-accent-blue disabled:pointer-events-none disabled:opacity-50';

/**
 * 图标式刷新按钮的统一呈现。
 *
 * `refreshing` 是受控状态：刷新动作的 owner 同时负责数据和在飞状态，按钮不维护影子副本。
 */
export const RefreshIconButton = React.memo(
  React.forwardRef<HTMLButtonElement, RefreshIconButtonProps>(function RefreshIconButton(
    {
      refreshing,
      label,
      title = label,
      disabled = false,
      size = 'sm',
      className,
      onRefresh,
      'data-testid': testId,
      ...buttonProps
    },
    ref,
  ) {
    return (
      <button
        {...buttonProps}
        ref={ref}
        type="button"
        onClick={onRefresh}
        aria-label={label}
        title={title}
        disabled={disabled || refreshing}
        className={cn(BASE_CLASSES, SIZE_CLASSES[size], className)}
      >
        <RefreshCw
          aria-hidden="true"
          data-testid={testId ?? 'refresh-icon'}
          size={ICON_SIZES[size]}
          className={cn(refreshing && 'animate-spin')}
        />
      </button>
    );
  }),
);

RefreshIconButton.displayName = 'RefreshIconButton';
