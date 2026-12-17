/**
 * 统一「编辑停顿」调度器（T3）：单 view 一个定时器 + 按任务登记/优先级执行。
 *
 * 之前 3 条派生链各自持有 setTimeout（300ms / 400ms / 500ms）：一次编辑会醒来 3 次，
 * 且各链无优先级概念。这里把它们收进一个 per-view 调度器：同一停顿窗口内只醒一次，
 * 只跑被 `schedule(id)` 标记过的任务，按 priority 升序执行。
 */
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  POST_EDIT_WINDOW_MS,
  postEditSchedulerFor,
  type PostEditScheduler,
} from '../postEditScheduler';

const views: EditorView[] = [];

function makeView(): EditorView {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  const view = new EditorView({ state: EditorState.create({ doc: 'a' }), parent });
  views.push(view);
  return view;
}

function register(
  scheduler: PostEditScheduler,
  id: string,
  priority: number,
  calls: string[],
): () => void {
  return scheduler.register({
    id,
    priority,
    run: () => {
      calls.push(id);
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('postEditScheduler', () => {
  it('同一窗口内只醒一次，按 priority 升序执行已排期任务', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    register(scheduler, 'low', 30, calls);
    register(scheduler, 'high', 10, calls);
    register(scheduler, 'mid', 20, calls);

    scheduler.schedule('low');
    scheduler.schedule('high');
    scheduler.schedule('mid');

    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['high', 'mid', 'low']);
  });

  it('只跑被 schedule(id) 标记过的任务（未标记的任务不执行）', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    register(scheduler, 'a', 10, calls);
    register(scheduler, 'b', 20, calls);

    scheduler.schedule('b');
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual(['b']);
  });

  it('重复 schedule 重置窗口（停顿后只跑一次）', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    register(scheduler, 'a', 10, calls);

    scheduler.schedule('a');
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS - 50);
    scheduler.schedule('a');
    vi.advanceTimersByTime(100);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual(['a']);
  });

  it('unregister 后任务不再执行；pending 标记一并清除', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    const off = register(scheduler, 'a', 10, calls);

    scheduler.schedule('a');
    off();
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual([]);
  });

  it('unschedule 只撤销该任务（不影响同窗其他任务）', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    register(scheduler, 'a', 10, calls);
    register(scheduler, 'b', 20, calls);

    scheduler.schedule('a');
    scheduler.schedule('b');
    scheduler.unschedule('a');
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual(['b']);
  });

  it('cancel 清掉窗口（已排期任务不执行）', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    register(scheduler, 'a', 10, calls);

    scheduler.schedule('a');
    scheduler.cancel();
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual([]);
    expect(scheduler.pending).toBe(false);
  });

  it('任务抛错不影响同批其他任务', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    scheduler.register({
      id: 'boom',
      priority: 1,
      run: () => {
        throw new Error('boom');
      },
    });
    register(scheduler, 'ok', 2, calls);

    scheduler.schedule('boom');
    scheduler.schedule('ok');
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual(['ok']);
  });

  it('不同 view 的调度器互相隔离', () => {
    const viewA = makeView();
    const viewB = makeView();
    const calls: string[] = [];
    register(postEditSchedulerFor(viewA), 'a', 10, calls);
    register(postEditSchedulerFor(viewB), 'b', 10, calls);

    postEditSchedulerFor(viewA).schedule('a');
    vi.advanceTimersByTime(POST_EDIT_WINDOW_MS);
    expect(calls).toEqual(['a']);
  });

  it('按任务窗口（delayMs）分时触发：短窗先跑，长窗在其后到期再跑', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    scheduler.register({ id: 'long', priority: 10, delayMs: 1000, run: () => calls.push('long') });
    scheduler.register({ id: 'short', priority: 20, delayMs: 300, run: () => calls.push('short') });

    scheduler.schedule('long');
    scheduler.schedule('short');

    vi.advanceTimersByTime(300);
    expect(calls).toEqual(['short']);
    vi.advanceTimersByTime(699);
    expect(calls).toEqual(['short']);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(['short', 'long']);
  });

  it('schedule(id, delayMs) 可覆盖本次窗口；重复 schedule 只重置该任务', () => {
    const view = makeView();
    const scheduler = postEditSchedulerFor(view);
    const calls: string[] = [];
    register(scheduler, 'a', 10, calls);
    register(scheduler, 'b', 20, calls);

    scheduler.schedule('a', 1000);
    scheduler.schedule('b');
    vi.advanceTimersByTime(300);
    expect(calls).toEqual(['b']);

    // 重新以短窗排期 a → 300ms 后到期（旧的长窗被覆盖）
    scheduler.schedule('a', 300);
    vi.advanceTimersByTime(300);
    expect(calls).toEqual(['b', 'a']);
  });

  it('同一 view 重复获取返回同一实例', () => {
    const view = makeView();
    expect(postEditSchedulerFor(view)).toBe(postEditSchedulerFor(view));
  });
});
