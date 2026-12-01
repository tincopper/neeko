import { useEffect, useRef } from 'react';

import { lspListSessions } from '@/features/lsp/api/lspApi';
import { useLspStore, type LspSessionState } from '@/features/lsp/store/lspStore';
import { useProjectStore } from '@/shared/store/projectStore';

/**
 * 常驻数据桥（render null）：订阅 LSP 会话事件 + 拉取初始态 + soft-warm profile。
 * 原 StatusBar effect 原样迁移。禁止搬进互斥 item——item 按组 unmount 会丢 listener。
 *
 * **订阅是同步的**（`lspEventStream` 持有应用级监听，按 `payload.projectPath` 分流），
 * 所以这里不再需要 `await listen(...)` 的 `.then` 判活舞蹈，也没有「先订阅后拉取」
 * 的往返窗口：拿到 `unlisten` 即可拉初始态，卸载时同步释放。
 */
export function LspSubscriptionBridge() {
  const activeProjectPath = useProjectStore((s) => s.activeProject?.path);
  const subscribedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activeProjectPath || subscribedRef.current === activeProjectPath) return;
    subscribedRef.current = activeProjectPath;

    const store = useLspStore.getState();
    /**
     * 拉取是异步的，卸载/切项目后可能迟到 —— 只挡住**这一次 effect 实例**的迟到写入。
     * 这是 effect 生命周期（只有本 effect 知道），不是领域状态的影子副本。
     */
    let disposed = false;

    // 同步订阅：返回的 unlisten 立即可用，不存在 in-flight 句柄。
    const unlisten = store.subscribeToProject(activeProjectPath);

    // Detect profile + soft-warm primary (no server spawn)
    void store.onProjectActivated(activeProjectPath);

    // 订阅已就绪 → 拉取已运行会话的初始态（不丢窗口，因为监听早已建立）。
    lspListSessions()
      .then((sessions) => {
        if (disposed) return;
        for (const s of sessions) {
          if (s.project_path === activeProjectPath) {
            store.setSessionState(activeProjectPath, s.language_id, {
              serverName: s.server_name,
              status: s.status as LspSessionState['status'],
              statusMessage: s.status_message,
              progressPct: s.progress_pct,
            });
          }
        }
      })
      .catch((err: unknown) => {
        // 初始态拉取失败不是致命错误（事件通道仍会把后续状态推过来）；
        // 吞掉是为了不产生 unhandled rejection。
        console.warn('[LSP] failed to load initial sessions:', err);
      });

    return () => {
      disposed = true;
      subscribedRef.current = null;
      unlisten();
    };
  }, [activeProjectPath]);

  return null;
}
