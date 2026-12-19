/**
 * 终端输出全局多路复用 long-poll（T8）。
 *
 * 旧实现：每个终端会话各一条 `terminal_drain_wait` 挂起 fetch —— N 个可见终端 =
 * N 个 pending IPC。本模块把所有终端的消费登记到一张表，全局**只保持 1 条**
 * `terminal_drain_wait_multi` 挂起请求；后端返回二进制帧（`[id_len][id][data_len|MAX][data]`，
 * 小端）再由这里分发给对应会话的 `write`。
 *
 * 背压：consumer 的 `pendingWrites() >= MAX_IN_FLIGHT_WRITES` 时不进入请求集合。唤醒的唯一理由是
 * 期望集合与在途请求集合不一致（注册/可见性变更/背压解除/注销、或消化后重入集合）——已在集合内
 * 且标记未变的会话消化不发 wake，避免每片 write 触发一次 IPC + 后端全量扫描。
 *
 * 可见性（`hide` / `show`）**只调时延，不动字节完整性**：隐藏终端的会话仍留在请求集合里，只是
 * 带后台标记 —— 后端按时延预算批量放行（`drain.rs` 的 `BACKGROUND_FLUSH_*`）。这里没有「暂停
 * 消费」这回事：xterm 的屏幕是对完整字节流的 fold，agent TUI 只做差量重绘，丢一段字节屏幕就与
 * 它的模型永久错位（2026-12 切 tab 内容重叠事故，任务 `12-19-terminal-hidden-lossless-drain`）。
 */
import {
  createPollingDrainScheduler,
  DRAIN_WAIT_TIMEOUT_MS,
  MAX_IN_FLIGHT_WRITES,
  type DrainSchedulerDeps,
} from '@/shared/utils/drainLoop';

import { drainTerminalWaitMulti, wakeTerminalDrainMultiplex } from './terminalApi';

const CLOSED_SENTINEL = 0xffffffff;
const decoder = new TextDecoder();

/**
 * 拉取失败后的退避重试：起点与封顶（翻倍增长）。
 *
 * 这条循环是**全部终端**的唯一消费通道（T8）：一次失败就退出的话，要等到下一次无关唤醒
 * （用户切 tab、新开会话）才恢复 —— 期间所有终端一起「不实时」。退避重试没有热循环风险
 * （封顶 5s 一次），后端恢复即自愈。
 */
export const DRAIN_RETRY_MIN_MS = 250;
export const DRAIN_RETRY_MAX_MS = 5_000;

/**
 * 终端 drain 消费的控制面。
 *
 * `hide` / `show` 是**可见性**语义，不是「暂停」：隐藏只让后端按预算放行，字节一个不丢。
 */
export interface TerminalDrainControl {
  onWake(): void;
  onWriteDigested(): void;
  /** 终端不可见（tab 切走）：数据按时延预算批量放行。 */
  hide(): void;
  /** 终端重新可见（tab 切回）：恢复即时拉取，积压立即放行。 */
  show(): void;
  dispose(): void;
}

interface ConsumerEntry {
  id: string;
  deps: DrainSchedulerDeps;
  /** 隐藏（tab 开着但未显示）：仍可消费，只是请求里带后台标记。 */
  hidden: boolean;
  disposed: boolean;
  closed: boolean;
}

/** 一轮请求的完整形态：会话集合 + 其中的后台标记。两者任一变化都要让后端以新请求重启。 */
interface RequestSet {
  ids: string[];
  backgroundIds: string[];
}

const EMPTY_SET: RequestSet = { ids: [], backgroundIds: [] };

const consumers = new Map<string, ConsumerEntry>();
let loopRunning = false;
let wakeInFlight = false;
let wakeRecheckPending = false;
let loopGeneration = 0;
/** 当前在途 `drainTerminalWaitMulti` 的请求集合快照（后端正等待的那批会话及其标记）。 */
let inFlightSet: RequestSet = EMPTY_SET;

function isEligible(entry: ConsumerEntry): boolean {
  return !entry.disposed && !entry.closed && entry.deps.pendingWrites() < MAX_IN_FLIGHT_WRITES;
}

function eligibleIds(): string[] {
  const ids: string[] = [];
  for (const entry of consumers.values()) {
    if (isEligible(entry)) ids.push(entry.id);
  }
  return ids;
}

/**
 * 当前该发的请求集合。后台标记随请求走而不是存成第二份状态：请求集合是唯一事实源，
 * 不存在「标记与集合错位」的窗口。
 */
function requestSet(): RequestSet {
  const set: RequestSet = { ids: [], backgroundIds: [] };
  for (const entry of consumers.values()) {
    if (!isEligible(entry)) continue;
    set.ids.push(entry.id);
    if (entry.hidden) set.backgroundIds.push(entry.id);
  }
  return set;
}

function parseFrames(buffer: ArrayBuffer): void {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let offset = 0;
  while (offset + 4 <= bytes.byteLength) {
    const idLen = view.getUint32(offset, true);
    offset += 4;
    if (offset + idLen + 4 > bytes.byteLength) break;
    const id = decoder.decode(bytes.subarray(offset, offset + idLen));
    offset += idLen;
    const dataLen = view.getUint32(offset, true);
    offset += 4;
    if (dataLen === CLOSED_SENTINEL) {
      const entry = consumers.get(id);
      if (entry) entry.closed = true;
      continue;
    }
    if (offset + dataLen > bytes.byteLength) break;
    const slice = bytes.slice(offset, offset + dataLen);
    offset += dataLen;
    const entry = consumers.get(id);
    if (entry && !entry.disposed) {
      entry.deps.write(slice.buffer as ArrayBuffer);
    }
  }
}

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function sameRequestSet(a: RequestSet, b: RequestSet): boolean {
  return sameIdSet(a.ids, b.ids) && sameIdSet(a.backgroundIds, b.backgroundIds);
}

function requestWake(): void {
  if (!loopRunning) {
    ensureLoop();
    return;
  }
  // 已在后端等待集合内且标记未变 → 无需唤醒：其新数据会随当前挂起请求返回。
  if (sameRequestSet(requestSet(), inFlightSet)) return;
  if (wakeInFlight) {
    // 在途 wake 完成时复检一次，不吞掉这期间的集合变化。
    wakeRecheckPending = true;
    return;
  }
  wakeInFlight = true;
  void wakeTerminalDrainMultiplex()
    .catch(() => undefined)
    .finally(() => {
      wakeInFlight = false;
      if (wakeRecheckPending) {
        wakeRecheckPending = false;
        requestWake();
      }
    });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function ensureLoop(): void {
  if (loopRunning) return;
  if (eligibleIds().length === 0) return;
  const generation = loopGeneration;
  void (async () => {
    loopRunning = true;
    let backoffMs = DRAIN_RETRY_MIN_MS;
    try {
      while (generation === loopGeneration) {
        const set = requestSet();
        if (set.ids.length === 0) break;
        inFlightSet = set;
        let buffer: ArrayBuffer;
        try {
          buffer = await drainTerminalWaitMulti(set.ids, set.backgroundIds, DRAIN_WAIT_TIMEOUT_MS);
        } catch (err) {
          console.debug('[Drain] multiplex long-poll failed, retrying:', err);
          await sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, DRAIN_RETRY_MAX_MS);
          continue;
        }
        backoffMs = DRAIN_RETRY_MIN_MS;
        if (generation !== loopGeneration) break;
        if (buffer && buffer.byteLength > 0) parseFrames(buffer);
      }
    } finally {
      if (generation === loopGeneration) {
        loopRunning = false;
        inFlightSet = EMPTY_SET;
        // 正常退出时若期间又出现可消费会话（race），立即重启。
        if (eligibleIds().length > 0) ensureLoop();
      }
    }
  })();
}

/**
 * 注册一个终端会话的 drain 消费（TerminalViewBase 创建会话时调用一次；跨 tab 复用同一句柄）。
 */
export function registerTerminalDrainConsumer(
  sessionId: string,
  deps: DrainSchedulerDeps,
): TerminalDrainControl {
  const entry: ConsumerEntry = {
    id: sessionId,
    deps,
    hidden: false,
    disposed: false,
    closed: false,
  };
  const prev = consumers.get(sessionId);
  if (prev) prev.disposed = true;
  consumers.set(sessionId, entry);
  requestWake();
  return {
    onWake() {
      requestWake();
    },
    onWriteDigested() {
      if (isEligible(entry)) requestWake();
    },
    hide() {
      if (entry.disposed || entry.hidden) return;
      entry.hidden = true;
      requestWake();
    },
    show() {
      if (entry.disposed || !entry.hidden) return;
      entry.hidden = false;
      requestWake();
    },
    dispose() {
      entry.disposed = true;
      if (consumers.get(sessionId) === entry) consumers.delete(sessionId);
      requestWake();
    },
  };
}

/**
 * 终端 drain 传输统一入口（T8）：默认全局多路复用 long-poll（1 条 pending IPC）；
 * `VITE_TERMINAL_DRAIN_POLL=1` 时回退每会话 100ms 轮询（旧行为）。
 */
export function createTerminalDrainTransportScheduler(
  deps: DrainSchedulerDeps,
): TerminalDrainControl {
  if (import.meta.env.VITE_TERMINAL_DRAIN_POLL === '1') {
    const polling = createPollingDrainScheduler(deps);
    // 轮询回退本身就是定频（100ms tick）且无损的：可见性无事可调。
    return { ...polling, hide() {}, show() {} };
  }
  return registerTerminalDrainConsumer(deps.sessionId, deps);
}

/** 仅测试使用：重置全局多路复用状态。 */
export function __resetTerminalDrainMultiplexForTest(): void {
  for (const entry of consumers.values()) entry.disposed = true;
  consumers.clear();
  loopGeneration += 1;
  loopRunning = false;
  wakeInFlight = false;
  wakeRecheckPending = false;
  inFlightSet = EMPTY_SET;
}

/** 仅测试观测：当前登记的会话 id（不含 closed/disposed）。 */
export function __eligibleTerminalDrainIdsForTest(): string[] {
  return eligibleIds();
}
