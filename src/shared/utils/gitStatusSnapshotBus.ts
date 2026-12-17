/**
 * `git-status-snapshot` 单监听总线（T6 R3：4 个监听者 → 1 次 IPC/克隆/解析）。
 *
 * 背景：macOS 上每个 Tauri 事件、每个 `listen` 各触发一次 `evaluateJavaScript` +
 * 结构化克隆/JSON 序列化（见 `shared/utils/drainLoop.ts` 顶部说明）。完整 git-status
 * 快照上限 1000 条（约 100–200KB），此前 4 个消费点各自 `listen`：每次 git status
 * 变更 = 4 次 eval + 4 次完整快照克隆/解析 + 4 个 setState。
 *
 * 本模块是唯一监听者：首个订阅者注册一次 `listen`，payload fan-out 给所有 handler；
 * 最后一个退订时 unlisten。只做事件分发，不保存状态副本（不违反红线 17）。
 */
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { GIT_STATUS_SNAPSHOT_EVENT } from '@/shared/events';
import type { GitStatusSnapshot } from '@/shared/types';

export type GitStatusSnapshotHandler = (snapshot: GitStatusSnapshot) => void;

const handlers = new Set<GitStatusSnapshotHandler>();
let unlisten: UnlistenFn | null = null;
let starting: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** `listen` 失败后延迟重试一次：瞬时失败不应让已订阅方永远收不到事件。 */
function scheduleRetry(): void {
  if (retryTimer || handlers.size === 0) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (handlers.size > 0) ensureListener();
  }, 1000);
}

function ensureListener(): void {
  if (unlisten || starting) return;
  starting = listen<GitStatusSnapshot>(GIT_STATUS_SNAPSHOT_EVENT, (event) => {
    const payload = event.payload;
    for (const handler of [...handlers]) {
      try {
        handler(payload);
      } catch (err) {
        // 单个消费方抛错只隔离自己，不得中断其余 handler 的分发。
        console.error('[git-status-snapshot] handler failed:', err);
      }
    }
  })
    .then((un) => {
      starting = null;
      // 注册在途期间全部退订：解析后立刻摘掉唯一监听。
      if (handlers.size === 0) {
        un();
        return;
      }
      unlisten = un;
    })
    .catch((err) => {
      starting = null;
      console.error('[git-status-snapshot] listen failed:', err);
      scheduleRetry();
    });
}

/** 订阅 git-status 快照；返回幂等退订函数（最后一个退订者负责 unlisten）。 */
export function subscribeGitStatusSnapshot(handler: GitStatusSnapshotHandler): () => void {
  handlers.add(handler);
  ensureListener();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    handlers.delete(handler);
    if (handlers.size === 0 && unlisten) {
      const un = unlisten;
      unlisten = null;
      un();
    }
  };
}

/** 仅测试使用。 */
export function __resetGitStatusSnapshotBusForTest(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  handlers.clear();
  if (unlisten) {
    const un = unlisten;
    unlisten = null;
    try {
      un();
    } catch {
      /* ignore */
    }
  }
  starting = null;
}
