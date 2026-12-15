/**
 * 同族预览容器（markdown / json / svg / html）的滚动快照共享 hook（任务 12-15 Step 3）：
 * - I1：有布局盒（viewport > 0 && content > 0）才允许写快照；
 * - I2：首次恢复完成前不写；
 * - I3：未测量时挂起（targetScrollTop === null），不得 clamp 成 0；
 * - 触发：挂载 / generation 变化 / active 变为 true。
 *
 * 变异验证结论（任务 12-15 Step 3）：
 * 去掉 `save` 的布局盒守卫 → 「无布局不写」用例必须红；去掉 `restoreRef !== 'done'` 守卫
 * → 「未恢复完成时 save no-op」用例必须红。
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { __resetForTest, getViewSnapshot, setViewSnapshot } from '@/shared/utils/editorViewState';

import { useScrollPortSnapshot, type ScrollPort } from '../useScrollPortSnapshot';

const KEY = 'p1';
const TAB_ID = 'tab-a';
const VARIANT = 'markdown' as const;

interface FakePortState {
  top: number;
  viewport: number;
  content: number;
}

function makePort(state: FakePortState): ScrollPort {
  return {
    read: () => state.top,
    viewport: () => state.viewport,
    content: () => state.content,
    write: (top) => {
      state.top = top;
    },
  };
}

interface HarnessProps {
  active: boolean;
  generation: unknown;
  port: ScrollPort | null;
}

function renderHarness(initial: HarnessProps) {
  return renderHook(
    (props: HarnessProps) =>
      useScrollPortSnapshot({
        tabKey: KEY,
        tabId: TAB_ID,
        variant: VARIANT,
        active: props.active,
        generation: props.generation,
        port: () => props.port,
      }),
    { initialProps: initial },
  );
}

beforeEach(() => {
  __resetForTest();
});

describe('useScrollPortSnapshot — 有布局才写 / 就绪屏障才恢复', () => {
  it('有布局盒 → 恢复 min(snap, max)', () => {
    setViewSnapshot(KEY, TAB_ID, VARIANT, { scrollTop: 600 });
    const state: FakePortState = { top: 0, viewport: 200, content: 1000 };

    renderHarness({ active: true, generation: 'v1', port: makePort(state) });

    expect(state.top).toBe(600);
  });

  it('内容比快照短 → 恢复时 clamp 到 max', () => {
    setViewSnapshot(KEY, TAB_ID, VARIANT, { scrollTop: 600 });
    const state: FakePortState = { top: 0, viewport: 200, content: 400 };

    renderHarness({ active: true, generation: 'v1', port: makePort(state) });

    expect(state.top).toBe(200);
  });

  it('无布局挂起：不改写快照；active 变 true + 布局就绪后补恢复', () => {
    setViewSnapshot(KEY, TAB_ID, VARIANT, { scrollTop: 600 });
    const state: FakePortState = { top: 0, viewport: 0, content: 1000 };

    const { result, rerender } = renderHarness({
      active: false,
      generation: 'v1',
      port: makePort(state),
    });
    expect(state.top).toBe(0);
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 600 });

    // 未恢复完成时 save() 同样 no-op（无布局）。
    act(() => {
      result.current.save();
    });
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 600 });

    // 布局就绪 + 变可见 → 挂起的恢复补跑。
    state.viewport = 200;
    rerender({ active: true, generation: 'v1', port: makePort(state) });
    expect(state.top).toBe(600);
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 600 });
  });

  it('save() 在无布局盒时 no-op（不把 0 写进快照）', () => {
    const state: FakePortState = { top: 0, viewport: 200, content: 1000 };
    const { result } = renderHarness({
      active: true,
      generation: 'v1',
      port: makePort(state),
    });

    // 无快照 → 立即 done，有布局时 save 正常写入。
    state.top = 250;
    act(() => {
      result.current.save();
    });
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 250 });

    // 模拟隐藏 / detach：布局归零，save 必须拒绝写入 0。
    state.viewport = 0;
    state.content = 0;
    state.top = 0;
    act(() => {
      result.current.save();
    });
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 250 });
  });

  it('save() 在恢复完成前 no-op：布局已就绪但未触发恢复时仍不写', () => {
    setViewSnapshot(KEY, TAB_ID, VARIANT, { scrollTop: 600 });
    const state: FakePortState = { top: 0, viewport: 0, content: 1000 };
    const { result, rerender } = renderHarness({
      active: false,
      generation: 'v1',
      port: makePort(state),
    });

    // 布局抬起来，但还没有触发（active 未变 / generation 未变）→ 仍 pending。
    state.viewport = 200;
    state.top = 123;
    act(() => {
      result.current.save();
    });
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 600 });

    // generation 变化触发恢复 → done（恢复值 600 覆盖当前 123）。
    rerender({ active: false, generation: 'v2', port: makePort(state) });
    expect(state.top).toBe(600);

    // 恢复完成后 save 正常写入。
    state.top = 321;
    act(() => {
      result.current.save();
    });
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 321 });
  });

  it('generation 变化 → 重新 clamp 应用（内容变短）', () => {
    setViewSnapshot(KEY, TAB_ID, VARIANT, { scrollTop: 600 });
    const state: FakePortState = { top: 0, viewport: 200, content: 2000 };
    const { rerender } = renderHarness({
      active: true,
      generation: 'content-v1',
      port: makePort(state),
    });
    expect(state.top).toBe(600);

    // 内容变短：max = 400 - 200 = 200。
    state.content = 400;
    rerender({ active: true, generation: 'content-v2', port: makePort(state) });

    expect(state.top).toBe(200);
  });

  it('port 未就绪（iframe 未 load）→ 挂起；端口就绪 + generation 变化后恢复', () => {
    setViewSnapshot(KEY, TAB_ID, VARIANT, { scrollTop: 600 });
    const state: FakePortState = { top: 0, viewport: 200, content: 1000 };

    const { rerender } = renderHarness({ active: true, generation: 0, port: null });
    expect(state.top).toBe(0);
    expect(getViewSnapshot(KEY, TAB_ID, VARIANT)).toEqual({ scrollTop: 600 });

    rerender({ active: true, generation: 1, port: makePort(state) });
    expect(state.top).toBe(600);
  });
});
