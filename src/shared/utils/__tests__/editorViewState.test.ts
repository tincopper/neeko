// @vitest-environment node
/**
 * 变异验证结论（任务 12-15 Step 1）：
 * 去掉 `targetScrollTop` 的 `if (!hasLayoutBox(...)) return null;` 后，
 * 「视口未测量（0）→ null」与「内容未测量（0）→ null」两条断言变红（2 failed）；
 * 还原后全绿。证明「未测量 = 挂起返回 null、不得 clamp 成 0」被钉住。
 */
import { describe, it, expect, beforeEach } from 'vitest';

import {
  getViewSnapshot,
  setViewSnapshot,
  clearViewSnapshot,
  clearAllForTabKey,
  hasLayoutBox,
  targetScrollTop,
  __resetForTest,
} from '../editorViewState';

beforeEach(() => {
  __resetForTest();
});

describe('editorViewState', () => {
  it('set 后能 get 到同一份快照', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 120 });
    expect(getViewSnapshot('proj1', 'tab1', 'editor')).toEqual({ scrollTop: 120 });
  });

  it('不同 variant 互相隔离', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 100 });
    setViewSnapshot('proj1', 'tab1', 'markdown', { scrollTop: 200 });
    setViewSnapshot('proj1', 'tab1', 'html', { scrollTop: 300 });
    expect(getViewSnapshot('proj1', 'tab1', 'editor')?.scrollTop).toBe(100);
    expect(getViewSnapshot('proj1', 'tab1', 'markdown')?.scrollTop).toBe(200);
    expect(getViewSnapshot('proj1', 'tab1', 'html')?.scrollTop).toBe(300);
  });

  it('不同 tabKey 互相隔离', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 100 });
    setViewSnapshot('proj2', 'tab1', 'editor', { scrollTop: 200 });
    expect(getViewSnapshot('proj1', 'tab1', 'editor')?.scrollTop).toBe(100);
    expect(getViewSnapshot('proj2', 'tab1', 'editor')?.scrollTop).toBe(200);
  });

  it('editor variant 可以保存 selection', () => {
    const sel = { ranges: [{ anchor: 5, head: 10 }], main: 0 };
    setViewSnapshot('proj1', 'tab1', 'editor', {
      scrollTop: 50,
      selection: sel,
    });
    expect(getViewSnapshot('proj1', 'tab1', 'editor')?.selection).toEqual(sel);
  });

  it('get 不存在的 key 返回 undefined', () => {
    expect(getViewSnapshot('nope', 'nope', 'editor')).toBeUndefined();
  });

  it('clearViewSnapshot 仅清除指定 variant', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 100 });
    setViewSnapshot('proj1', 'tab1', 'markdown', { scrollTop: 200 });
    clearViewSnapshot('proj1', 'tab1', 'editor');
    expect(getViewSnapshot('proj1', 'tab1', 'editor')).toBeUndefined();
    expect(getViewSnapshot('proj1', 'tab1', 'markdown')?.scrollTop).toBe(200);
  });

  it('clearViewSnapshot 不指定 variant 时清除该 tab 所有 variant', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 100 });
    setViewSnapshot('proj1', 'tab1', 'markdown', { scrollTop: 200 });
    setViewSnapshot('proj1', 'tab1', 'html', { scrollTop: 300 });
    setViewSnapshot('proj1', 'tab2', 'editor', { scrollTop: 999 });
    clearViewSnapshot('proj1', 'tab1');
    expect(getViewSnapshot('proj1', 'tab1', 'editor')).toBeUndefined();
    expect(getViewSnapshot('proj1', 'tab1', 'markdown')).toBeUndefined();
    expect(getViewSnapshot('proj1', 'tab1', 'html')).toBeUndefined();
    // 不影响别的 tab
    expect(getViewSnapshot('proj1', 'tab2', 'editor')?.scrollTop).toBe(999);
  });

  it('clearAllForTabKey 清除整个 tabKey 下所有快照', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 100 });
    setViewSnapshot('proj1', 'tab2', 'markdown', { scrollTop: 200 });
    setViewSnapshot('proj2', 'tab1', 'editor', { scrollTop: 300 });
    clearAllForTabKey('proj1');
    expect(getViewSnapshot('proj1', 'tab1', 'editor')).toBeUndefined();
    expect(getViewSnapshot('proj1', 'tab2', 'markdown')).toBeUndefined();
    expect(getViewSnapshot('proj2', 'tab1', 'editor')?.scrollTop).toBe(300);
  });

  it('set 同一个 key 会覆盖旧快照', () => {
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 100 });
    setViewSnapshot('proj1', 'tab1', 'editor', { scrollTop: 999 });
    expect(getViewSnapshot('proj1', 'tab1', 'editor')?.scrollTop).toBe(999);
  });
});

describe('hasLayoutBox — 「有布局盒才是事实」的唯一判据', () => {
  it('视口高为 0（隐藏 / 未测量）→ false', () => {
    expect(hasLayoutBox(0, 100)).toBe(false);
  });

  it('内容高为 0（未测量）→ false', () => {
    expect(hasLayoutBox(100, 0)).toBe(false);
  });

  it('视口与内容都 > 0 → true', () => {
    expect(hasLayoutBox(100, 200)).toBe(true);
  });
});

describe('targetScrollTop — 未测量返回 null（挂起），不 clamp 成 0', () => {
  it('视口未测量（0）→ null，不是 0', () => {
    expect(targetScrollTop(300, 0, 1000)).toBeNull();
  });

  it('内容未测量（0）→ null', () => {
    expect(targetScrollTop(300, 100, 0)).toBeNull();
  });

  it('在范围内 → 原值', () => {
    expect(targetScrollTop(300, 100, 1000)).toBe(300);
  });

  it('超出最大滚动 → clamp 到 content - viewport', () => {
    expect(targetScrollTop(9999, 100, 1000)).toBe(900);
  });

  it('内容比视口短：max = 0 是真实值（正常 clamp，不是未测量）', () => {
    expect(targetScrollTop(0, 500, 200)).toBe(0);
  });

  it('负数 snapTop → 0', () => {
    expect(targetScrollTop(-50, 100, 1000)).toBe(0);
  });
});
