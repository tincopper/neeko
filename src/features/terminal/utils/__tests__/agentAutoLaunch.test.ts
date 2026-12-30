// @vitest-environment node
/**
 * 「agent TUI 就绪」判定 —— 投递正文的时机。
 *
 * 事故形态：启动命令 `pi\r` 发出后立刻投递，pi 还在加载扩展（输出持续数秒），
 * bracketed paste 落进 shell，用户看到 `^[[200~…` 裸序列且消息丢失。
 * 就绪不可能由固定延时判断（CLI 加载时长无上界），只能用「启动命令之后出现新输出、
 * 且随后静默」这一可观测事实近似。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AGENT_READY_QUIET_MS,
  AGENT_READY_TIMEOUT_MS,
  waitForAgentReady,
} from '../agentAutoLaunch';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

/** 跟踪一个 promise 是否已落定。 */
function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T } = { settled: false };
  void p.then((v) => {
    state.settled = true;
    state.value = v;
  });
  return state;
}

describe('waitForAgentReady', () => {
  it('启动后一直没有新输出 → 等到超时（调用方据此兜底投递），不会提前返回', async () => {
    const state = track(waitForAgentReady(() => 0, 0, { timeoutMs: 2000, pollMs: 100 }));

    await vi.advanceTimersByTimeAsync(1000);
    expect(state.settled).toBe(false); // 未到超时、也没有输出

    await vi.advanceTimersByTimeAsync(1100);
    expect(state.settled).toBe(true);
    expect(state.value).toBe(false);
  });

  it('启动后出现新输出，再静默 quiet 窗口 → 就绪', async () => {
    let lastOutputAt = 0;
    const state = track(waitForAgentReady(() => lastOutputAt, 0, { quietMs: 500, pollMs: 100 }));

    // 启动瞬间还没有输出。
    await vi.advanceTimersByTimeAsync(300);
    expect(state.settled).toBe(false);

    // TUI 开始打印 banner（晚于启动命令时刻）。
    lastOutputAt = Date.now();
    await vi.advanceTimersByTimeAsync(AGENT_READY_QUIET_MS - 100);
    expect(state.settled).toBe(false); // 静默窗口未满

    await vi.advanceTimersByTimeAsync(200);
    expect(state.settled).toBe(true);
    expect(state.value).toBe(true);
  });

  it('输出持续不断（仍在加载）→ 不判定就绪，直到停止输出', async () => {
    let lastOutputAt = 0;
    const state = track(waitForAgentReady(() => lastOutputAt, 0, { quietMs: 500, pollMs: 100 }));

    // 每 100ms 都有输出：静默窗口永远不满。
    for (let i = 0; i < 20; i += 1) {
      lastOutputAt = Date.now();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(state.settled).toBe(false);

    // 输出停止，静默窗口满足 → 就绪。
    await vi.advanceTimersByTimeAsync(AGENT_READY_QUIET_MS + 200);
    expect(state.value).toBe(true);
  });

  it('超时上限对持续输出也生效（防止永久等待）', async () => {
    const state = track(
      waitForAgentReady(() => Date.now(), 0, {
        quietMs: 500,
        pollMs: 100,
        timeoutMs: AGENT_READY_TIMEOUT_MS,
      }),
    );

    await vi.advanceTimersByTimeAsync(AGENT_READY_TIMEOUT_MS + 200);
    expect(state.settled).toBe(true);
    expect(state.value).toBe(false);
  });
});
