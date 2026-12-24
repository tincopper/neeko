import { useCallback, useState } from 'react';

/**
 * 列表键盘导航所需的事件最小子集（`React.KeyboardEvent` 结构上满足，测试可用普通对象驱动）。
 */
export interface ListNavKeyEvent {
  key: string;
  shiftKey?: boolean;
  preventDefault: () => void;
}

export interface ListHighlightNavigation {
  /** 当前高亮下标。 */
  index: number;
  /** 直接选中某项（鼠标悬停）。 */
  selectIndex: (index: number) => void;
  /** 重置为第一项（打开选择器 / 查询词变化）。 */
  reset: () => void;
  /** ↑↓ 移动高亮（回绕），Enter 交 `onConfirm`；两者都 `preventDefault`（输入框里不移动光标）。 */
  handleNavKeyDown: (e: ListNavKeyEvent, onConfirm: (e: ListNavKeyEvent) => void) => void;
}

/**
 * 选择器列表的「高亮 + 键盘导航」—— 状态栏 Prompts 下拉与 Insert Prompt 对话框共用。
 *
 * 两处必须同语义（同一套回绕与 Enter 确认）：同一份列表在两个入口行为不同，是这类选择器最
 * 容易被忽略的漂移源。
 */
export function useListHighlightNavigation(length: number): ListHighlightNavigation {
  const [index, setIndex] = useState(0);

  const selectIndex = useCallback((next: number) => setIndex(next), []);
  const reset = useCallback(() => setIndex(0), []);
  const moveBy = useCallback(
    (delta: number) => setIndex((prev) => (prev + delta + length) % Math.max(length, 1)),
    [length],
  );
  const handleNavKeyDown = useCallback(
    (e: ListNavKeyEvent, onConfirm: (e: ListNavKeyEvent) => void) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveBy(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveBy(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        onConfirm(e);
      }
    },
    [moveBy],
  );

  return { index, selectIndex, reset, handleNavKeyDown };
}
