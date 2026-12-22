import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * 纯图标按钮（全仓唯一形态）。
 *
 * 判据：方形 + hover 换底 + accent 焦点环 + 禁用态。它曾经是 `TasksPanelHeader` /
 * `WorkItemDetail` 里逐字重复的长类串（同一面板内 4 份），差异只有**尺寸**与**文字色**
 * —— 尺寸进 `size`，颜色交给 `className` 覆盖（`cn` 是 tailwind-merge，后者胜）。
 *
 * # 图标必须是装饰，名称由按钮给
 *
 * 内部图标一律 `aria-hidden`，可访问名称由 `aria-label`（或 `title`）提供。
 * 本组件**不**替调用方决定名称 —— 同一个图标在不同上下文里的动作不同。
 *
 * # 尺寸档
 *
 * | 档 | 边长 | 用在哪 |
 * | --- | --- | --- |
 * | `sm` | 20px | 行内 / 侧栏导航 |
 * | `md` | 24px | 面板头部（与 `h-7` 的工具栏控件同排） |
 * | `lg` | 28px | 工具栏 / 详情头部（默认） |
 */
const SIZE_CLASS = {
  sm: 'size-5',
  md: 'size-6',
  lg: 'size-7',
} as const;

export type IconButtonSize = keyof typeof SIZE_CLASS;

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** 方形边长档；默认 `lg`。 */
  size?: IconButtonSize;
}

const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { size = 'lg', type = 'button', className, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors',
        'hover:bg-bg-hover hover:text-text-primary',
        'focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:outline-none',
        'disabled:pointer-events-none disabled:opacity-40',
        SIZE_CLASS[size],
        className,
      )}
      {...props}
    />
  );
});
IconButton.displayName = 'IconButton';

export { IconButton };
