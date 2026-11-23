import * as ToggleGroupPrimitive from '@radix-ui/react-toggle-group';
import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * 互斥开关组（分段控件）的**唯一原语**。
 *
 * # 为什么是 Radio 语义而不是 `aria-pressed` 按钮
 *
 * `type="single"` 时 Radix 给子项 `role="radio"` + `aria-checked`：分段控件是
 * 「N 选 1」而不是「N 个独立开关」，`aria-pressed` 会让读屏把互斥关系读成可同时按下的
 * 一组按钮。顺带白拿 roving focus 与方向键导航（自己实现基本必漏）。
 *
 * # 两种视觉语言（`variant`）
 *
 * - `default`：描边槽 + 选中块染强调色（设置页在用）。
 * - `raised`：**无描边**（线条语言退场），槽底下沉一档、选中块浮起一档
 *   （`bg-bg-primary` 槽 / `bg-bg-secondary` 激活块）；五主题的表面阶梯都保证两档可分，
 *   所以不靠描边也能读出激活态。
 *
 * 加变体而不是在调用点重写一套按钮：形状、键盘、ARIA 是同一个原语的职责，
 * 换的只是皮。调用点若自己拼 4 个 className 常量，第三处出现时必然再抄一遍。
 */

export type ToggleGroupVariant = 'default' | 'raised';

const TRACK_CLASS: Record<ToggleGroupVariant, string> = {
  default: 'rounded-md border border-border bg-bg-tertiary overflow-hidden',
  raised: 'gap-0.5 rounded-md bg-bg-primary p-0.5',
};

const ITEM_CLASS: Record<ToggleGroupVariant, string> = {
  default:
    'border-r border-border last:border-r-0 py-1 px-3.5 text-[0.86em] text-text-secondary hover:bg-bg-hover hover:text-text-primary data-[state=on]:bg-accent-blue data-[state=on]:text-text-on-accent',
  raised:
    'rounded px-2.5 text-meta text-text-muted hover:text-text-secondary data-[state=on]:bg-bg-secondary data-[state=on]:text-text-primary',
};

const ToggleGroupVariantContext = React.createContext<ToggleGroupVariant>('default');

const ToggleGroup = React.forwardRef<
  React.ElementRef<typeof ToggleGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Root> & {
    variant?: ToggleGroupVariant;
  }
>(({ className, variant = 'default', ...props }, ref) => (
  <ToggleGroupVariantContext.Provider value={variant}>
    <ToggleGroupPrimitive.Root
      ref={ref}
      data-slot="toggle-group"
      className={cn('inline-flex', TRACK_CLASS[variant], className)}
      {...props}
    />
  </ToggleGroupVariantContext.Provider>
));
ToggleGroup.displayName = 'ToggleGroup';

const ToggleGroupItem = React.forwardRef<
  React.ElementRef<typeof ToggleGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Item>
>(({ className, ...props }, ref) => {
  // 变体从组上下文取：让调用点不必给每个 item 再传一遍（漏传 = 一组里两种皮）。
  const variant = React.useContext(ToggleGroupVariantContext);
  return (
    <ToggleGroupPrimitive.Item
      ref={ref}
      data-slot="toggle-group-item"
      className={cn(
        'bg-none border-none cursor-pointer transition-[background-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-accent-blue focus-visible:ring-offset-1',
        ITEM_CLASS[variant],
        className,
      )}
      {...props}
    />
  );
});
ToggleGroupItem.displayName = 'ToggleGroupItem';

export { ToggleGroup, ToggleGroupItem };
