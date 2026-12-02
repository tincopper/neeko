// @vitest-environment node
import { listen } from '@tauri-apps/api/event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LSP_APPLY_EDIT_EVENT,
  LSP_DIAG_EVENT,
  LSP_PROFILE_EVENT,
  LSP_PROGRESS_EVENT,
  LSP_SESSION_EVENT,
} from '@/shared/events';

import { __resetLspEventStreamForTests, subscribeLspProjectEvent } from '../lspEventStream';

type Handler = (event: { payload: unknown }) => void;

let handlers: Map<string, Handler>;
let unlistenCalls: number;

/**
 * 事件名是**协议常量**，身份在载荷 `projectPath` 里（红线 5）。
 *
 * 本文件的用例钉住 hub 的四个不变量：
 * ① 每种事件全应用只 `listen` 一次（与订阅者/项目数量无关）；
 * ② 路径永远不进事件名 —— 含空格 / 点 / `\` / `$` / 中文的路径都不改变名字
 *    （Tauri 2 只接受 `[alnum - / : _]`，路径拼进名字会让订阅整体失败）；
 * ③ 过滤是**单一收口**：别的项目的载荷不进本项目的回调；
 * ④ 失败不 wedge：`listen` reject 后状态重置，下一次订阅会重试。
 */
beforeEach(() => {
  vi.clearAllMocks();
  unlistenCalls = 0;
  handlers = new Map();
  vi.mocked(listen).mockImplementation(((eventName: string, handler: Handler) => {
    handlers.set(eventName, handler);
    return Promise.resolve(() => {
      unlistenCalls += 1;
      handlers.delete(eventName);
    });
  }) as typeof listen);
});

afterEach(() => {
  __resetLspEventStreamForTests();
});

function emit(eventName: string, payload: unknown) {
  handlers.get(eventName)?.({ payload });
}

/** Tauri 2 的事件名字母表（`tauri-2.12.3/src/event/event_name.rs`）。 */
const TAURI_EVENT_NAME = /^[a-zA-Z0-9\-/:_]+$/;

describe('lspEventStream hub', () => {
  it('one_ipc_listener_per_event_regardless_of_subscribers', () => {
    const events = [LSP_DIAG_EVENT, LSP_PROGRESS_EVENT, LSP_SESSION_EVENT, LSP_APPLY_EDIT_EVENT];
    for (const event of events) {
      for (const project of ['/p1', '/p2']) {
        // 同项目两个订阅者 + 两个项目 ⇒ 仍是每种事件一次 listen
        subscribeLspProjectEvent(event, project, () => {});
        subscribeLspProjectEvent(event, project, () => {});
      }
    }

    expect(listen).toHaveBeenCalledTimes(events.length);
    expect([...handlers.keys()].sort()).toEqual([...events].sort());
  });

  it('weird_paths_never_reach_the_event_name', () => {
    // 真机事故路径族：空格 / 点 / Windows 反斜杠 / WSL UNC / 中文 + 特殊符号。
    const weirdPaths = [
      '/Users/x/My Project',
      '/Users/x/neeko.v2',
      'C:\\Users\\x\\proj',
      '\\\\wsl$\\Ubuntu\\home\\x',
      '/x/项目 #1 (v2)',
    ];

    for (const projectPath of weirdPaths) {
      subscribeLspProjectEvent(LSP_DIAG_EVENT, projectPath, () => {});
    }

    // 五条路径只产生**一次** listen，且名字就是常量（路径一个字符都没进去）。
    expect(listen).toHaveBeenCalledTimes(1);
    for (const [eventName] of vi.mocked(listen).mock.calls) {
      expect(eventName).toBe(LSP_DIAG_EVENT);
      expect(TAURI_EVENT_NAME.test(eventName)).toBe(true);
      for (const projectPath of weirdPaths) {
        expect(eventName).not.toContain(projectPath);
      }
    }
  });

  it('events_for_another_project_are_dropped', () => {
    const forA = vi.fn();
    const forB = vi.fn();
    subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p/a', forA);
    subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p/b', forB);

    emit(LSP_DIAG_EVENT, { projectPath: '/p/a', uri: 'file:///a.go', diagnostics: [] });
    expect(forA).toHaveBeenCalledTimes(1);
    expect(forB).not.toHaveBeenCalled();

    emit(LSP_DIAG_EVENT, { projectPath: '/p/b', uri: 'file:///b.go', diagnostics: [] });
    expect(forA).toHaveBeenCalledTimes(1);
    expect(forB).toHaveBeenCalledTimes(1);
  });

  it('unlisten_releases_the_ipc_listener_when_last_subscriber_leaves', async () => {
    const first = subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', () => {});
    const second = subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', () => {});
    expect(listen).toHaveBeenCalledTimes(1);
    // 真实 Tauri 的注册是异步 IPC：等句柄落地后再断言注销对称性。
    await Promise.resolve();

    first();
    expect(unlistenCalls).toBe(0); // 还有订阅者 → IPC 监听保留

    second();
    expect(unlistenCalls).toBe(1); // 归零 → 注销

    // 归零后再次订阅必须重新建立监听（而不是复用已注销的句柄）。
    subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', () => {});
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it('a_failed_listen_does_not_wedge_future_subscriptions', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(listen).mockImplementationOnce(() => Promise.reject(new Error('ipc down')));

    const dead = vi.fn();
    const unDead = subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', dead);

    // 失败必须被吞掉（`.catch` 里报错 + 重置）—— 若漏了 catch，本文件会以
    // unhandled rejection 失败，这就是「不产生未处理 rejection」的判据。
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalled());

    // 状态已重置（不是 refCount>0 的假活态）：下一次订阅会重新 listen。
    const live = vi.fn();
    subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', live);
    expect(listen).toHaveBeenCalledTimes(2);

    emit(LSP_DIAG_EVENT, { projectPath: '/p', uri: 'file:///a.go', diagnostics: [] });
    expect(live).toHaveBeenCalledTimes(1);
    expect(dead).not.toHaveBeenCalled();

    // 被重置掉的旧订阅者注销必须是 no-op（不得把 refCount 减成负数）。
    expect(() => unDead()).not.toThrow();
    emit(LSP_DIAG_EVENT, { projectPath: '/p', uri: 'file:///a.go', diagnostics: [] });
    expect(live).toHaveBeenCalledTimes(2);

    errorSpy.mockRestore();
  });

  it('a_malformed_payload_is_dropped_without_throwing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cb = vi.fn();
    subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', cb);

    expect(() => emit(LSP_DIAG_EVENT, null)).not.toThrow();
    expect(() => emit(LSP_DIAG_EVENT, { uri: 'file:///a.go' })).not.toThrow();
    expect(() => emit(LSP_DIAG_EVENT, { projectPath: 42 })).not.toThrow();

    expect(cb).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  /// 告警预算：坏载荷刷屏要压住，但不同批次的坏形态仍要能露面
  /// （「只 warn 第一次」会把该事件之后的真实新故障永久静音）。
  it('malformed_warnings_are_bounded_per_event', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    subscribeLspProjectEvent(LSP_DIAG_EVENT, '/p', () => {});

    for (let i = 0; i < 6; i += 1) emit(LSP_DIAG_EVENT, { uri: 'file:///a.go' });

    expect(warnSpy.mock.calls.length).toBe(3);
    warnSpy.mockRestore();
  });

  it('profile 事件同样按 projectPath 过滤（store 已无自己的比较）', () => {
    const cb = vi.fn();
    subscribeLspProjectEvent(LSP_PROFILE_EVENT, '/p', cb);

    emit(LSP_PROFILE_EVENT, { projectPath: '/other', primary: null, candidates: [] });
    expect(cb).not.toHaveBeenCalled();

    emit(LSP_PROFILE_EVENT, { projectPath: '/p', primary: null, candidates: [] });
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
