import type { Editor } from '@tiptap/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  insertIntoComposer,
  registerComposerEditor,
  unregisterComposerEditor,
} from '../editorRegistry';

const TAB_KEY = 'p1';
const TAB_ID = 'chat-1';

describe('editorRegistry.insertIntoComposer', () => {
  let frameCallbacks: FrameRequestCallback[];
  let editor: Editor;
  let focus: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    frameCallbacks = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });

    focus = vi.fn();
    const chain = {
      focus: vi.fn().mockReturnThis(),
      insertContent: vi.fn().mockReturnThis(),
      run: vi.fn(),
    };
    editor = {
      isDestroyed: false,
      chain: vi.fn(() => chain),
      commands: { focus },
    } as unknown as Editor;
    registerComposerEditor(TAB_KEY, TAB_ID, editor);
  });

  afterEach(() => {
    unregisterComposerEditor(TAB_KEY, TAB_ID, editor);
    vi.unstubAllGlobals();
  });

  it('focuses the inserted composer on the next frame after external insertion', () => {
    expect(insertIntoComposer(TAB_KEY, TAB_ID, 'review this')).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    expect(frameCallbacks).toHaveLength(1);

    frameCallbacks[0](0);

    expect(focus).toHaveBeenCalledWith('end');
  });
});
