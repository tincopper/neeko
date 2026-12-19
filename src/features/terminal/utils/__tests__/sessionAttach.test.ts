// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { invoke } from '@/testing/tauriCore';

import { attachLiveSession, repaintLiveSession } from '../sessionAttach';

/**
 * **接回一条活着的 PTY 时必须逼 TUI 整屏重绘。**
 *
 * 分离态（后台运行）的 drain 只留尾部 —— 新建的 xterm 从输出流的中段开始解析，而 TUI 只做
 * 差量重绘，于是屏幕与它的模型错位（内容重叠、局部不更新）。旧实现在接回时只发一次同尺寸
 * `resize`：内核对同尺寸写入不发 SIGWINCH，TUI 不会重画，只有用户手动拖窗口才自愈。
 *
 * 不变式：
 * 1. 探活 → 关分离态 → repaint knock（后端：真实尺寸 → 多一行 → 还原）；knock 的第一跳就是
 *    真实尺寸，所以不再单独发一次 `resize`；
 * 2. 会话已结束：返回 `null`，不发 knock；
 * 3. knock 是尽力而为：失败不影响接回结果；
 * 4. 实机验证期的降级开关 `VITE_TERMINAL_REPAINT_KNOCK=0` 退回旧行为（普通 resize）。
 */

const invokeMock = vi.mocked(invoke);

/** 本用例关心的命令序列（按发生顺序）。 */
function calls(): Array<[string, Record<string, unknown>]> {
  return invokeMock.mock.calls
    .filter(
      ([cmd]) =>
        cmd === 'detach_terminal_session' ||
        cmd === 'repaint_terminal_session' ||
        cmd === 'resize_terminal',
    )
    .map(([cmd, args]) => [cmd as string, args as Record<string, unknown>]);
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation((cmd: string) =>
    Promise.resolve(cmd === 'detach_terminal_session' ? true : undefined),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('attachLiveSession — 接回时逼 TUI 整屏重绘', () => {
  it('探活 → 关分离态 → repaint knock（带真实尺寸），不再单独 resize', async () => {
    await expect(attachLiveSession('s1', 120, 40)).resolves.toBe('s1');

    expect(calls()).toEqual([
      ['detach_terminal_session', { sessionId: 's1', detached: false }],
      ['repaint_terminal_session', { sessionId: 's1', cols: 120, rows: 40 }],
    ]);
  });

  it('会话已结束：返回 null，不发 knock', async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === 'detach_terminal_session' ? false : undefined),
    );

    await expect(attachLiveSession('gone', 120, 40)).resolves.toBeNull();
    expect(calls()).toEqual([['detach_terminal_session', { sessionId: 'gone', detached: false }]]);
  });

  it('探活本身失败：按「已结束」处理，不抛', async () => {
    invokeMock.mockRejectedValue(new Error('ipc down'));

    await expect(attachLiveSession('s1', 120, 40)).resolves.toBeNull();
  });

  it('knock 失败不影响接回（尽力而为）', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'repaint_terminal_session') return Promise.reject(new Error('session vanished'));
      return Promise.resolve(cmd === 'detach_terminal_session' ? true : undefined);
    });

    await expect(attachLiveSession('s1', 120, 40)).resolves.toBe('s1');
  });

  it('降级开关 VITE_TERMINAL_REPAINT_KNOCK=0：退回普通 resize（旧行为）', async () => {
    vi.stubEnv('VITE_TERMINAL_REPAINT_KNOCK', '0');

    await expect(attachLiveSession('s1', 120, 40)).resolves.toBe('s1');

    expect(calls()).toEqual([
      ['detach_terminal_session', { sessionId: 's1', detached: false }],
      ['resize_terminal', { sessionId: 's1', cols: 120, rows: 40 }],
    ]);
  });
});

describe('repaintLiveSession — 给任何「换了新模拟器」的路径复用', () => {
  it('默认发 repaint knock，失败吞掉', async () => {
    await expect(repaintLiveSession('s1', 80, 24)).resolves.toBeUndefined();
    expect(invokeMock).toHaveBeenCalledWith('repaint_terminal_session', {
      sessionId: 's1',
      cols: 80,
      rows: 24,
    });

    invokeMock.mockRejectedValue(new Error('ipc down'));
    await expect(repaintLiveSession('s1', 80, 24)).resolves.toBeUndefined();
  });

  it('降级开关关闭时退回普通 resize', async () => {
    vi.stubEnv('VITE_TERMINAL_REPAINT_KNOCK', '0');

    await repaintLiveSession('s1', 80, 24);

    expect(invokeMock).not.toHaveBeenCalledWith('repaint_terminal_session', expect.anything());
    expect(invokeMock).toHaveBeenCalledWith('resize_terminal', {
      sessionId: 's1',
      cols: 80,
      rows: 24,
    });
  });
});
