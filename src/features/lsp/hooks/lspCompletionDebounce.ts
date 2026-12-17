/**
 * 自动补全源的去抖状态（T3 打字路径）：从 `lspCompletionInfoRenderer` 抽出 —— 该文件
 * 触达 300 行红线，且这段逻辑与「info 面板渲染」无共同变更原因。
 */
/**
 * 自动补全（打字触发）去抖窗口（ms）：停手后才是真正发出 `textDocument/completion`。
 *
 * CM autocomplete 每敲一个字符就调一次 source；上游 `serverCompletionSource` 内部
 * 先 `client.sync()` 再发请求 —— 逐键就是「每键 1 次 didChange + 1 次 completion」
 * 加上完整响应解析/选项映射（打字时 CPU 升高的主要来源之一）。去抖后连续打字只发
 * 最后一次；被取代的旧调用以 null 收尾（CM 忽略 stale 结果）。explicit（Ctrl+Space）
 * 不走去抖。
 */
export const COMPLETION_DEBOUNCE_MS = 120;

interface PendingCompletion {
  timer: ReturnType<typeof setTimeout> | null;
  /** 以 null 收尾挂起的 promise（被新调用取代）。 */
  cancel: (() => void) | null;
}

/** per-view 挂起去抖（view 销毁后随 WeakMap 回收）。 */
const pendingCompletionByView = new WeakMap<object, PendingCompletion>();

export function cancelCompletionDebounce(view: object): void {
  const pending = pendingCompletionByView.get(view);
  if (!pending) return;
  if (pending.timer !== null) {
    clearTimeout(pending.timer);
    pending.timer = null;
  }
  if (pending.cancel) {
    const cancel = pending.cancel;
    pending.cancel = null;
    cancel();
  }
  pendingCompletionByView.delete(view);
}

/* eslint-disable @typescript-eslint/no-explicit-any -- 与上游 CompletionResult 形状一致 */
export function debounceCompletion(view: object, run: () => Promise<any>): Promise<any> {
  const prev = pendingCompletionByView.get(view);
  if (prev) {
    if (prev.timer !== null) clearTimeout(prev.timer);
    if (prev.cancel) {
      const cancel = prev.cancel;
      prev.cancel = null;
      cancel();
    }
  }
  return new Promise((resolve) => {
    const entry: PendingCompletion = {
      timer: null,
      cancel: () => resolve(null),
    };
    entry.timer = setTimeout(() => {
      entry.timer = null;
      pendingCompletionByView.delete(view);
      void run().then(resolve, () => resolve(null));
    }, COMPLETION_DEBOUNCE_MS);
    pendingCompletionByView.set(view, entry);
  });
}
/* eslint-enable @typescript-eslint/no-explicit-any */
