import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearRememberedInsertFocus, insertIntoActiveInput } from '../activeInput';
import { handBackInsertFocus, useInsertOpenerFocus } from '../insertOpenerFocus';
import { registerInsertPort, unregisterInsertPort } from '../insertPorts';

/**
 * 选择器「打开前焦点」的捕获与交还（`insertOpenerFocus`）。
 *
 * 契约：登记单次消费；交还时**必须**登记（哪怕元素是 null），否则仲裁会读实时焦点、把选择器
 * 自己的搜索框当成目标输入框。
 */

const SESSION = 'session-a';

const mounted: HTMLElement[] = [];

function mount<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  document.body.appendChild(el);
  mounted.push(el);
  return el;
}

afterEach(() => {
  clearRememberedInsertFocus();
  unregisterInsertPort('terminal:opener');
  for (const el of mounted.splice(0)) el.remove();
  vi.restoreAllMocks();
});

describe('useInsertOpenerFocus', () => {
  it('记住打开前的焦点元素，且只消费一次', () => {
    const box = mount('textarea');
    box.focus();
    const { result } = renderHook(() => useInsertOpenerFocus());

    act(() => result.current.rememberOpener());

    expect(result.current.consumeOpener()).toBe(box);
    expect(result.current.consumeOpener()).toBeNull();
  });

  it('body 不算焦点元素（它是所有端口的祖先）', () => {
    (document.activeElement as HTMLElement | null)?.blur();
    const { result } = renderHook(() => useInsertOpenerFocus());

    act(() => result.current.rememberOpener());

    expect(result.current.consumeOpener()).toBeNull();
  });
});

describe('handBackInsertFocus', () => {
  it('把焦点还给元素并登记给仲裁：实时焦点（搜索框）不参与', () => {
    const root = mount('div');
    const box = mount('textarea');
    root.appendChild(box);
    const calls: string[] = [];
    registerInsertPort({
      id: 'terminal:opener',
      kind: 'terminal',
      sessionKey: SESSION,
      el: root,
      isActive: () => false,
      insert: (text) => {
        calls.push(text);
        return true;
      },
    });

    const search = mount('input');
    search.focus();
    handBackInsertFocus(box);

    expect(document.activeElement).toBe(box);
    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(calls).toEqual(['hello']);
    expect(search.value).toBe('');
  });

  it('元素已脱离文档：执行 onMissing 并登记 null（回落激活端口，不读实时焦点）', () => {
    const gone = document.createElement('textarea');
    const onMissing = vi.fn();
    const search = mount('input');
    search.focus();

    handBackInsertFocus(gone, onMissing);

    expect(onMissing).toHaveBeenCalledTimes(1);
    // 登记的是 null ⇒ 实时焦点（搜索框）被跳过，没有端口接住 ⇒ false
    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(false);
    expect(search.value).toBe('');
  });
});
