import { syncSessionSurfaces } from '@/features/live-sessions/api/liveSessionsApi';
import { useEditorStore } from '@/shared/store/editorStore';
import {
  selectSessionSurfaceEntries,
  selectSessionSurfaceKey,
} from '@/shared/store/editorTabSelectors';
import { useLiveSessionsStore } from '@/shared/store/liveSessionsStore';
import { reportFrontendError } from '@/shared/utils/errorReporting';

/**
 * 「这条会话当前是否只由 dock 承载」的**写回者**。
 *
 * 布局（`editorStore`）是这条事实的唯一内存来源，但它不持久化 —— 跨重启的答案只能来自
 * 后端条目上的一列（`SessionView.dockedOnly`）。于是这里做单向写回：
 *
 * ```text
 * 布局（tab 在中心还是 dock）
 *   → selectSessionSurfaceEntries（纯函数，只算「有 tab 承载」的会话）
 *   → invoke('sync_live_session_surfaces')
 *   → 后端内存置位 + 写穿（真变化才 bump）→ 新快照 → 左侧判据
 * ```
 *
 * # 三条不变量
 *
 * 1. **空载荷绝不发**：启动期一个 tab 都没有，发「全部 false」等于把库里的标记擦掉。
 *    没有 tab 的会话也不在载荷里 ⇒ 后端保持上次的值（这是「关闭中心 tab 后仍是恢复入口」、
 *    「关闭 dock tab 不落回左侧」两条行为的全部机制）。
 * 2. **载荷没变不发**：`selectSessionSurfaceKey` 去抖。每次文件编辑都会让 `editorStore`
 *    通知一次，绝大多数通知不改变任何会话的承载关系。
 * 3. **不做本地记账**：这里没有「后端当前是什么标记」的副本（红线 17）。载荷是「我认为的
 *    事实」，判等只看**自己上一份载荷**是否相同；写失败清掉它，让下一次变化重发。
 *
 * # 为什么订阅两个 store
 *
 * - `editorStore`：承载关系的主触发（拖 tab / 关 tab / 新建 tab）；
 * - `liveSessionsStore`：补「tab 先有 sessionId、条目后注册」的时序 —— 后端对未注册的
 *   id 是 no-op，那条标记要等会话注册后的下一次写回才落地。快照里尚未出现的会话被记为
 *   「未知」，它们全部出现时强制重发一次。
 *
 * 不记「哪条被后端拒了」：`sessions` 是后端自己的读接口，判据是「这条 id 在快照里有没有」。
 */
export function installSessionSurfaceSync(): () => void {
  /** 上一次**已发出**的载荷快照；`null` = 还没有成功发出过（或上次失败）。 */
  let lastKey: string | null = null;
  /** 上次发载荷时，是否有会话还没进注册表快照（详见文件头的时序说明）。 */
  let sentWhileUnregistered = false;
  let disposed = false;

  const flush = (): void => {
    if (disposed) return;
    const editor = useEditorStore.getState();
    const entries = selectSessionSurfaceEntries(editor);
    // 没有任何 tab 承载会话 ⇒ 不写。(启动期 / 全部关闭：两种都得保持库里的值。)
    // 同时清掉去抖 key：关闭全部 tab 之后，同一份载荷再次出现时应该重新发一次
    // （否则库里的值若被其它路径改过，这次就补不回来了）。
    if (entries.length === 0) {
      lastKey = null;
      sentWhileUnregistered = false;
      return;
    }

    const key = selectSessionSurfaceKey(editor);
    const known = new Set(useLiveSessionsStore.getState().sessions.map((s) => s.sessionId));
    const unregistered = entries.some((entry) => !known.has(entry.sessionId));
    // 载荷没变、且上次也没有「尚未注册」的会话 ⇒ 这次通知与 surface 无关。
    if (key === lastKey && !(sentWhileUnregistered && !unregistered)) return;

    lastKey = key;
    sentWhileUnregistered = unregistered;
    void syncSessionSurfaces(entries).catch((error: unknown) => {
      // 失败只降级：标记不落盘 ⇒ 下一次变化重发；最坏退化成「重启后多一行」。
      lastKey = null;
      reportFrontendError('live-sessions.surfaceSync', error);
    });
  };

  const disposers = [useEditorStore.subscribe(flush), useLiveSessionsStore.subscribe(flush)];

  return () => {
    disposed = true;
    for (const dispose of disposers) dispose();
  };
}
