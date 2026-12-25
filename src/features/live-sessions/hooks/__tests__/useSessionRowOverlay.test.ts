import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useSessionRowOverlay } from '../useSessionRowOverlay';

describe('useSessionRowOverlay', () => {
  it('showActions 只由菜单开合驱动', () => {
    const { result } = renderHook(() => useSessionRowOverlay());

    expect(result.current.showActions).toBe(false);

    act(() => result.current.setMenuOpen(true));
    expect(result.current.showActions).toBe(true);

    act(() => result.current.setMenuOpen(false));
    expect(result.current.showActions).toBe(false);
  });
});
