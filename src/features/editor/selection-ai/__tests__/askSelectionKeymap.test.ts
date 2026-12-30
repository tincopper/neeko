// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { ASK_AI_KEY, askSelectionKeyBinding } from '../askSelectionKeymap';

describe('askSelectionKeyBinding', () => {
  it('绑定 Mod-k（macOS ⌘K / 其它 Ctrl+K）', () => {
    const binding = askSelectionKeyBinding({ current: () => true });
    expect(ASK_AI_KEY).toBe('Mod-k');
    expect(binding.key).toBe('Mod-k');
  });

  it('空选区不拦截：handler 返回 false → run 返回 false', () => {
    const binding = askSelectionKeyBinding({ current: () => false });

    expect(binding.run()).toBe(false);
  });

  it('有选区拦截：handler 返回 true → run 返回 true', () => {
    const handler = vi.fn(() => true);
    const binding = askSelectionKeyBinding({ current: handler });

    expect(binding.run()).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
