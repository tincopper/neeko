/**
 * `useScopedState` 契约：键不匹配即派生为空，陈旧数据不可渲染。
 *
 * 这些用例是「切换项目不串数据」这条产品规则的**机器判据** —— 去掉键判定
 * （改成 effect 复位 / 直接返回 slot.value）必须变红。
 */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useScopedState } from '../useScopedState';

/** 稳定引用空值（真实调用方都是模块级常量）。 */
const EMPTY = new Map<string, string>();

describe('useScopedState', () => {
  it('键不匹配时派生为空值（首帧即空，不是等到 effect 之后）', () => {
    const { result } = renderHook(() => useScopedState('proj-a', EMPTY));
    const [value] = result.current;
    expect(value).toBe(EMPTY);
  });

  it('写入后同键读到新值，换键立刻读回空值', () => {
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useScopedState<Map<string, string>>(key, EMPTY),
      { initialProps: { key: 'proj-a' } },
    );

    act(() => {
      result.current[1]((prev) => new Map(prev).set('a', '1'));
    });
    expect(result.current[0].get('a')).toBe('1');

    // 换键：旧值不可渲染（同一帧就生效，没有「先渲染旧数据」的窗口）
    rerender({ key: 'proj-b' });
    expect(result.current[0]).toBe(EMPTY);

    // 换回原键：**未在别的键上写过**时旧值仍在（单槽未被覆盖）
    rerender({ key: 'proj-a' });
    expect(result.current[0].get('a')).toBe('1');
  });

  it('写入落在当前键的槽位：换键后写入覆盖旧槽，切回原键读空', () => {
    const { result, rerender } = renderHook(
      ({ key }: { key: string }) => useScopedState<Map<string, string>>(key, EMPTY),
      { initialProps: { key: 'proj-a' } },
    );

    act(() => {
      result.current[1]((prev) => new Map(prev).set('a', '1'));
    });
    rerender({ key: 'proj-b' });
    act(() => {
      result.current[1]((prev) => new Map(prev).set('b', '2'));
    });

    // proj-b 只有自己的键，没有 proj-a 的残留
    expect([...result.current[0].keys()]).toEqual(['b']);
    // 单槽契约：切回 proj-a 读空（不做跨键记忆，见 hook 文档「只保留一个槽」）
    rerender({ key: 'proj-a' });
    expect(result.current[0]).toBe(EMPTY);
  });

  it('update 返回原引用时不产生新 state（避免无意义通知）', () => {
    const { result } = renderHook(() => useScopedState<Map<string, string>>('proj-a', EMPTY));
    const before = result.current[0];
    act(() => {
      result.current[1]((prev) => prev);
    });
    expect(result.current[0]).toBe(before);
  });
});
