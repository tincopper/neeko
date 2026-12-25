import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import type { SessionView } from '@/shared/types/liveSessions';

/**
 * 等待 live session 快照首次 hydrate。
 *
 * 重启恢复需要按会话 id 反查「这条 tab 上次对应哪条会话」，而快照由
 * `useLiveSessionsBridge` 异步拉取。等它是必要的（否则刚重启时所有会话 tab 都会被跳过），
 * 但**必须有界**：拉取失败 / IPC 卡死时不能让它拖住恢复流程。
 *
 * 超时后按「当前快照」继续 —— 可能为空，那时会话 tab 会被跳过，但文件 / 浏览器 / 布局
 * 仍然恢复。这是诚实降级：宁可少恢复几条，也不让整个页面恢复卡死。
 */
const LIVE_SESSIONS_WAIT_MS = 2_000;

export function waitForLiveSessions(): Promise<readonly SessionView[]> {
  const current = useLiveSessionsStore.getState();
  if (current.hydratedAt !== null) return Promise.resolve(current.sessions);

  // 两个句柄互相引用（hydrate 先到要摘定时器，超时先到要退订阅），
  // 用 const 容器承载，避免「先声明后赋值」的可变绑定。
  const handles: { timer?: ReturnType<typeof setTimeout>; off?: () => void } = {};
  let settled = false;

  return new Promise<readonly SessionView[]>((resolve) => {
    const finish = () => {
      if (settled) return;
      settled = true;
      if (handles.timer) clearTimeout(handles.timer);
      handles.off?.();
      resolve(useLiveSessionsStore.getState().sessions);
    };

    handles.timer = setTimeout(finish, LIVE_SESSIONS_WAIT_MS);
    handles.off = useLiveSessionsStore.subscribe((next) => {
      if (next.hydratedAt !== null) finish();
    });
  });
}
