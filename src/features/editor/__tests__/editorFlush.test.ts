/**
 * C2：保存前 / 关闭确认前必须能回写所有已挂载编辑器。
 *
 * 关键点：按**视图实例**而非文件身份登记 —— 分屏同一文件的两个视图都要回写。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  flushAllEditors,
  flushEditor,
  registerEditorFlush,
  unregisterEditorFlush,
} from '@/features/editor/api/editorFlush';

const owners: object[] = [];

function owner(): object {
  const o = {};
  owners.push(o);
  return o;
}

afterEach(() => {
  for (const o of owners.splice(0)) unregisterEditorFlush(o);
});

describe('editorFlush（C2）', () => {
  it('flushAllEditors 回写每个登记实例（同文件两个视图都回写）', () => {
    const viewA = owner();
    const viewB = owner();
    const flushA = vi.fn();
    const flushB = vi.fn();
    registerEditorFlush(viewA, flushA);
    registerEditorFlush(viewB, flushB);

    flushAllEditors();

    expect(flushA).toHaveBeenCalledTimes(1);
    expect(flushB).toHaveBeenCalledTimes(1);
  });

  it('unregister 后不再回写', () => {
    const view = owner();
    const flush = vi.fn();
    registerEditorFlush(view, flush);
    unregisterEditorFlush(view);

    flushAllEditors();

    expect(flush).not.toHaveBeenCalled();
  });

  it('flushEditor 只回写指定实例', () => {
    const viewA = owner();
    const viewB = owner();
    const flushA = vi.fn();
    const flushB = vi.fn();
    registerEditorFlush(viewA, flushA);
    registerEditorFlush(viewB, flushB);

    flushEditor(viewA);

    expect(flushA).toHaveBeenCalledTimes(1);
    expect(flushB).not.toHaveBeenCalled();
  });

  it('回写过程中卸载其它视图不破坏遍历（迭代副本）', () => {
    const viewA = owner();
    const viewB = owner();
    const flushB = vi.fn();
    registerEditorFlush(viewA, () => unregisterEditorFlush(viewB));
    registerEditorFlush(viewB, flushB);

    expect(() => flushAllEditors()).not.toThrow();
    expect(flushB).toHaveBeenCalledTimes(1);
  });
});
