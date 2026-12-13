import type { Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

export type EditorCompositionWaitResult = 'settled' | 'destroyed';
type SettledCallback = () => void;

/**
 * 单个 `EditorView` 的 IME 组字生命周期（只存待处理标记与等待者，不存任何文本）。
 *
 * 事实源是 CodeMirror 的公开组合状态（`compositionStarted` / `composing`）与
 * `input.type.compose` 事务；本 gate 只补充「组字已 end、但最终 DOM 事务尚未应用」这段
 * 尾巴（`tail`），让消费方能在最终文档稳定后再回写/查询。
 */
interface CompositionGate {
  view: EditorView;
  /** 收到 compositionend，正在等待 CodeMirror 应用最终 DOM 事务。 */
  pendingEnd: boolean;
  /** 组件漏发 compositionend（Safari dead-key 等），但仍有 compose 收尾事务。 */
  tail: boolean;
  frame: number | null;
  /** 有等待者时的兜底轮询：漏发 end 也不能让保存永久挂起。 */
  poll: ReturnType<typeof setTimeout> | null;
  waiters: Set<(result: EditorCompositionWaitResult) => void>;
  callbacks: Set<SettledCallback>;
  destroyed: boolean;
  update(update: ViewUpdate): void;
  destroy(): void;
}

const gates = new WeakMap<EditorView, CompositionGate>();

/**
 * gate 尚未创建（扩展晚于订阅方装配 / reconfigure 间隙）时先挂起订阅者，
 * 插件创建时接管。不能让 `onEditorCompositionSettled` 静默丢回调。
 */
const pendingCallbacks = new WeakMap<EditorView, Set<SettledCallback>>();

/** 兜底轮询间隔：只在有人等待时运行，用于漏发 compositionend 的输入法。 */
const WAITER_POLL_MS = 250;

function isComposeTransaction(transaction: Transaction): boolean {
  return transaction.isUserEvent('input.type.compose');
}

function isCodeMirrorComposing(view: EditorView): boolean {
  return view.compositionStarted || view.composing;
}

function scheduleSettleCheck(gate: CompositionGate): void {
  if (gate.destroyed || gate.frame !== null) return;
  // CodeMirror 的内建 composition observer 在本插件 observer 之后运行：它可能先排一个
  // Promise flush（Android 走 `flushSoon()` 的 RAF）。这里从更晚的 microtask 起再排 RAF，
  // 保证最终 DOM 事务（`input.type.compose`）已经应用。
  Promise.resolve().then(() => {
    if (gate.destroyed || gate.frame !== null) return;
    gate.frame = requestAnimationFrame(() => {
      gate.frame = null;
      settleIfReady(gate);
    });
  });
}

function clearPoll(gate: CompositionGate): void {
  if (gate.poll !== null) {
    clearTimeout(gate.poll);
    gate.poll = null;
  }
}

/** 有等待者或组字收尾时，若 rAF 被隐藏窗口暂停，兜底轮询仍能完成 settle。 */
function ensureSettleProgress(gate: CompositionGate): void {
  if (gate.destroyed || gate.poll !== null) return;
  if (gate.waiters.size === 0 && !gate.pendingEnd && !gate.tail) return;
  gate.poll = setTimeout(() => {
    gate.poll = null;
    if (gate.destroyed) return;
    if (!isCodeMirrorComposing(gate.view)) {
      settleIfReady(gate);
      return;
    }
    ensureSettleProgress(gate);
  }, WAITER_POLL_MS);
}

function settleIfReady(gate: CompositionGate): void {
  if (gate.destroyed) return;
  const hasPendingEnd = gate.pendingEnd || gate.tail;
  const hasWaiters = gate.waiters.size > 0;
  // 无待处理边沿、无等待者：不得重复触发订阅者。
  if (!hasPendingEnd && !hasWaiters) return;
  // 公开状态仍为组字中（含重新开始的一段）：继续等，不得提前回写。
  if (isCodeMirrorComposing(gate.view)) {
    if (gate.pendingEnd) scheduleSettleCheck(gate);
    ensureSettleProgress(gate);
    return;
  }

  gate.pendingEnd = false;
  gate.tail = false;
  clearPoll(gate);
  const waiters = [...gate.waiters];
  gate.waiters.clear();
  for (const waiter of waiters) waiter('settled');
  // 订阅者是常驻的（每次 settle 都要知道），等待者是一次性的。
  for (const callback of [...gate.callbacks]) callback();
}

function handleCompositionStart(gate: CompositionGate): void {
  gate.pendingEnd = false;
  gate.tail = false;
}

function handleCompositionEnd(gate: CompositionGate): void {
  gate.pendingEnd = true;
  scheduleSettleCheck(gate);
  ensureSettleProgress(gate);
}

function handleUpdate(gate: CompositionGate, update: ViewUpdate): void {
  if (!update.transactions.some(isComposeTransaction)) return;
  if (gate.pendingEnd) {
    // 收尾事务晚于 compositionend 到达：等它应用后再 settle。
    scheduleSettleCheck(gate);
    return;
  }
  if (!isCodeMirrorComposing(gate.view)) {
    // 漏发 compositionend，但仍有带 compose 标记的事务：当作尾巴处理。
    gate.tail = true;
    scheduleSettleCheck(gate);
  }
}

function destroyGate(gate: CompositionGate): void {
  gate.destroyed = true;
  if (gate.frame !== null) cancelAnimationFrame(gate.frame);
  gate.frame = null;
  clearPoll(gate);
  const waiters = [...gate.waiters];
  gate.waiters.clear();
  for (const waiter of waiters) waiter('destroyed');
  gate.callbacks.clear();
  pendingCallbacks.delete(gate.view);
  gates.delete(gate.view);
}

const compositionPlugin = ViewPlugin.define<CompositionGate>(
  (view) => {
    const gate: CompositionGate = {
      view,
      pendingEnd: false,
      tail: false,
      frame: null,
      poll: null,
      waiters: new Set(),
      callbacks: new Set(),
      destroyed: false,
      update(update) {
        handleUpdate(this, update);
      },
      destroy() {
        destroyGate(this);
      },
    };
    gates.set(view, gate);
    const pending = pendingCallbacks.get(view);
    if (pending) {
      pendingCallbacks.delete(view);
      for (const callback of pending) gate.callbacks.add(callback);
    }
    return gate;
  },
  {
    // 插件 eventObservers 先于 CodeMirror 内建 composition observers 执行：
    // 这里只记录边沿，绝不同步读取 getter 或 dispatch。
    eventObservers: {
      compositionstart(_event, view) {
        const gate = gates.get(view);
        if (gate) handleCompositionStart(gate);
      },
      compositionend(_event, view) {
        const gate = gates.get(view);
        if (gate) handleCompositionEnd(gate);
      },
    },
  },
);

/** Per-EditorView composition lifecycle extension for file editors. */
export const editorCompositionGate = compositionPlugin;

/** 事务是否属于 IME 组字（含 compositionend 之后的应用尾巴）。 */
export function isEditorCompositionUpdate(update: ViewUpdate): boolean {
  return update.transactions.some(isComposeTransaction);
}

/** True only for the view that currently owns an active composition. */
export function isEditorCompositionActive(view: EditorView): boolean {
  if (isCodeMirrorComposing(view)) return true;
  const gate = gates.get(view);
  return Boolean(gate && !gate.destroyed && (gate.pendingEnd || gate.tail));
}

/**
 * Wait until CodeMirror has processed the composition end and its final DOM
 * transaction. A destroyed view resolves instead of leaving an operation hung;
 * a missed `compositionend` is drained by a bounded polling fallback.
 */
export function waitForEditorComposition(view: EditorView): Promise<EditorCompositionWaitResult> {
  const gate = gates.get(view);
  if (!gate || gate.destroyed || !isEditorCompositionActive(view)) {
    return Promise.resolve('settled');
  }

  return new Promise((resolve) => {
    gate.waiters.add(resolve);
    if (gate.pendingEnd) scheduleSettleCheck(gate);
    ensureSettleProgress(gate);
  });
}

/** Register a coalesced callback for the post-composition settle. */
export function onEditorCompositionSettled(
  view: EditorView,
  callback: SettledCallback,
): () => void {
  const gate = gates.get(view);
  if (gate && !gate.destroyed) {
    gate.callbacks.add(callback);
    return () => {
      gate.callbacks.delete(callback);
    };
  }

  const pending = pendingCallbacks.get(view) ?? new Set<SettledCallback>();
  pendingCallbacks.set(view, pending);
  pending.add(callback);
  return () => {
    pending.delete(callback);
    if (pending.size === 0) pendingCallbacks.delete(view);
  };
}
