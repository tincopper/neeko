// @vitest-environment node
/**
 * C2：保存前 / 关闭确认前必须能回写所有已挂载编辑器；
 * IME 组字期则等待最终组合事务，不落临时文本。
 *
 * 关键点：按**视图实例**而非文件身份登记 —— 分屏同一文件的两个视图都要回写。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  flushAllEditors,
  flushAllEditorsAsync,
  flushEditor,
  flushEditorAsync,
  hasActiveEditorComposition,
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

  it('flushEditorAsync：非组字视图像同步一样立即回写', async () => {
    const view = owner();
    const flush = vi.fn();
    registerEditorFlush(
      view,
      flush,
      () => Promise.resolve('settled'),
      () => false,
    );

    await flushEditorAsync(view);

    expect(flush).toHaveBeenCalledTimes(1);
  });

  it('flushEditorAsync：组字中先挂起，settle 后用最终文本再回写', async () => {
    const view = owner();
    let composing = true;
    let settle: () => void = () => {};
    const flush = vi.fn();
    registerEditorFlush(
      view,
      flush,
      () =>
        new Promise<'settled'>((resolve) => {
          settle = () => resolve('settled');
        }),
      () => composing,
    );

    const flushing = flushEditorAsync(view);
    // 第一次 flush 只登记 pending（真实实现里不序列化）。
    expect(flush).toHaveBeenCalledTimes(1);

    composing = false;
    settle();
    await flushing;

    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('flushAllEditorsAsync 只等待组字中的视图，且卸载后不再回写', async () => {
    const composingView = owner();
    const idleView = owner();
    const composingFlush = vi.fn();
    const idleFlush = vi.fn();
    let composing = true;
    let settle: () => void = () => {};
    registerEditorFlush(
      composingView,
      composingFlush,
      () =>
        new Promise<'settled'>((resolve) => {
          settle = () => resolve('settled');
        }),
      () => composing,
    );
    registerEditorFlush(
      idleView,
      idleFlush,
      () => Promise.resolve('settled'),
      () => false,
    );
    expect(hasActiveEditorComposition()).toBe(true);

    const flushing = flushAllEditorsAsync();
    expect(idleFlush).toHaveBeenCalledTimes(1);

    // 等待期间关掉该视图：不得把结果写回已卸载的 tab。
    unregisterEditorFlush(composingView);
    composing = false;
    settle();
    await flushing;

    expect(composingFlush).toHaveBeenCalledTimes(1);
    expect(hasActiveEditorComposition()).toBe(false);
  });
});
