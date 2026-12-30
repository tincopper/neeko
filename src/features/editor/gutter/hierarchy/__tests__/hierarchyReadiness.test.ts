// @vitest-environment node
/**
 * 层级 lens 的两个就绪判据（design §2 / 2.2 门控）。
 *
 * 这些用例钉的是**判据本身**（不是 UI）：一旦有人另写一份「就绪」谓词，状态栏、
 * 面板与 gutter 就会各说各话 —— 而症状只是「图标偶尔不出现」，很难归因。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LspSessionState } from '@/features/lsp/store/lspStore';

const mocks = vi.hoisted(() => ({
  sessions: {} as Record<string, Record<string, LspSessionState>>,
  progressTokens: {} as Record<string, Record<string, string[]>>,
  listeners: [] as Array<() => void>,
  probe: vi.fn(async () => true),
}));

vi.mock('@/features/lsp/store/lspStore', () => ({
  useLspStore: Object.assign(
    (selector: (s: unknown) => unknown) =>
      selector({ sessions: mocks.sessions, progressTokens: mocks.progressTokens }),
    {
      getState: () => ({ sessions: mocks.sessions, progressTokens: mocks.progressTokens }),
      subscribe: (listener: () => void) => {
        mocks.listeners.push(listener);
        return () => {
          mocks.listeners = mocks.listeners.filter((l) => l !== listener);
        };
      },
    },
  ),
}));

vi.mock('@/features/lsp/api/lspApi', () => ({
  lspServerCapabilities: (...args: [string, string]) => mocks.probe(...args),
}));

import {
  __resetImplementationProbeForTests,
  probeImplementationSupport,
  readLspQuiescent,
  subscribeLspQuiescent,
} from '../hierarchyReadiness';

function session(status: LspSessionState['status']): LspSessionState {
  return { languageId: 'rust', serverName: 'rust-analyzer', status };
}

describe('readLspQuiescent — 会话就绪且无进行中 progress token', () => {
  it('ready 且无 token → true', () => {
    mocks.sessions = { '/p': { rust: session('ready') } };
    mocks.progressTokens = {};
    expect(readLspQuiescent('/p', 'rust')).toBe(true);
  });

  it('indexing → false（RA 首次推断 95–98s 期间零请求）', () => {
    mocks.sessions = { '/p': { rust: session('indexing') } };
    expect(readLspQuiescent('/p', 'rust')).toBe(false);
  });

  it('status 已 ready 但仍有 open token → false（jdtls 短任务 end 覆盖不了长导入）', () => {
    mocks.sessions = { '/p': { java: session('ready') } };
    mocks.progressTokens = { '/p': { java: ['t1'] } };
    expect(readLspQuiescent('/p', 'java')).toBe(false);
  });

  it('无会话 / 缺参数 → false（不抛错）', () => {
    mocks.sessions = {};
    mocks.progressTokens = {};
    expect(readLspQuiescent('/p', 'rust')).toBe(false);
    expect(readLspQuiescent(null, 'rust')).toBe(false);
    expect(readLspQuiescent('/p', null)).toBe(false);
  });
});

describe('subscribeLspQuiescent — 只在 false → true 的边沿通知', () => {
  it('变静默时通知一次；持续静默不重复通知', () => {
    mocks.sessions = { '/p': { rust: session('indexing') } };
    mocks.progressTokens = {};
    mocks.listeners = [];
    const onQuiescent = vi.fn();
    const unsubscribe = subscribeLspQuiescent('/p', 'rust', onQuiescent);

    mocks.sessions = { '/p': { rust: session('ready') } };
    for (const l of mocks.listeners) l();
    expect(onQuiescent).toHaveBeenCalledTimes(1);

    // 仍然静默：不重复通知（每次 progress report 都通知会白烧定时器）。
    for (const l of mocks.listeners) l();
    expect(onQuiescent).toHaveBeenCalledTimes(1);

    // 再次 busy → 再静默：新的一次边沿。
    mocks.sessions = { '/p': { rust: session('indexing') } };
    for (const l of mocks.listeners) l();
    mocks.sessions = { '/p': { rust: session('ready') } };
    for (const l of mocks.listeners) l();
    expect(onQuiescent).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(mocks.listeners).toHaveLength(0);
  });

  it('缺参数 → 空订阅（不抛错、不注册监听）', () => {
    mocks.listeners = [];
    const unsubscribe = subscribeLspQuiescent(null, 'rust', vi.fn());
    expect(mocks.listeners).toHaveLength(0);
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe('probeImplementationSupport — 布尔投影，失败即不可用', () => {
  beforeEach(() => {
    __resetImplementationProbeForTests();
    mocks.probe.mockReset();
    mocks.probe.mockResolvedValue({ implementation: true, typeHierarchy: false });
  });

  it('implementation: true → true', async () => {
    mocks.probe.mockResolvedValueOnce({ implementation: true, typeHierarchy: false });
    await expect(probeImplementationSupport('/p', 'go')).resolves.toBe(true);
  });

  it('implementation: false → false', async () => {
    mocks.probe.mockResolvedValueOnce({ implementation: false, typeHierarchy: true });
    await expect(probeImplementationSupport('/p', 'lua')).resolves.toBe(false);
  });

  it('传输层失败 → false（宁可零图标，也不在不支持的语言上发请求）', async () => {
    mocks.probe.mockRejectedValueOnce(new Error('ipc down'));
    await expect(probeImplementationSupport('/p', 'lua')).resolves.toBe(false);
  });
});

describe('probeImplementationSupport — 同键记忆（每个 file tab 不重复探）', () => {
  beforeEach(() => {
    __resetImplementationProbeForTests();
    mocks.probe.mockReset();
    mocks.probe.mockResolvedValue({ implementation: true, typeHierarchy: false });
  });

  it('同键共享 promise：两次并发调用只发一次 IPC', async () => {
    const [a, b] = await Promise.all([
      probeImplementationSupport('/p', 'go', 'ready'),
      probeImplementationSupport('/p', 'go', 'ready'),
    ]);
    expect([a, b]).toEqual([true, true]);
    expect(mocks.probe).toHaveBeenCalledTimes(1);
  });

  it('会话状态变化 = 新键（自动重探，不需要失效钩子）', async () => {
    await probeImplementationSupport('/p', 'go', 'indexing');
    await probeImplementationSupport('/p', 'go', 'ready');
    expect(mocks.probe).toHaveBeenCalledTimes(2);
  });

  it('失败不缓存：下一次仍要能重探', async () => {
    mocks.probe.mockRejectedValueOnce(new Error('ipc down'));
    await expect(probeImplementationSupport('/p', 'go', 'ready')).resolves.toBe(false);
    await expect(probeImplementationSupport('/p', 'go', 'ready')).resolves.toBe(true);
    expect(mocks.probe).toHaveBeenCalledTimes(2);
  });

  it('容量上限 32（FIFO）：最早的键被挤掉后重探', async () => {
    for (let i = 0; i < 33; i += 1) {
      await probeImplementationSupport(`/p${i}`, 'go', 'ready');
    }
    expect(mocks.probe).toHaveBeenCalledTimes(33);

    // 未被挤掉的最近一条仍命中；最旧的一条重探。
    await probeImplementationSupport('/p32', 'go', 'ready');
    expect(mocks.probe).toHaveBeenCalledTimes(33);
    await probeImplementationSupport('/p0', 'go', 'ready');
    expect(mocks.probe).toHaveBeenCalledTimes(34);
  });
});
