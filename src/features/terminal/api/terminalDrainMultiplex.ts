/**
 * 终端输出全局多路复用 long-poll（T8）。
 *
 * 旧实现：每个终端会话各一条 `terminal_drain_wait` 挂起 fetch —— N 个可见终端 =
 * N 个 pending IPC。本模块把所有终端的消费登记到一张表，全局**只保持 1 条**
 * `terminal_drain_wait_multi` 挂起请求；后端返回二进制帧（`[id_len][id][data_len|MAX][data]`，
 * 小端）再由这里分发给对应会话的 `write`。
 *
 * 背压/隐藏：任一 consumer 的 `pendingWrites() >= MAX_IN_FLIGHT_WRITES` 或 `paused`
 * （隐藏 tab）时不进入请求集合。唤醒的唯一理由是期望集合与在途请求集合
 * 不一致（注册/恢复/暂停/注销、或消化后重入集合）——已在集合内的会话消化
 * 不发 wake，避免每片 write 触发一次 IPC + 后端全量扫描。
 */
import {
  createPollingDrainScheduler,
  DRAIN_WAIT_TIMEOUT_MS,
  MAX_IN_FLIGHT_WRITES,
  type DrainSchedulerDeps,
  type DrainTransportScheduler,
} from '@/shared/utils/drainLoop';

import { drainTerminalWaitMulti, wakeTerminalDrainMultiplex } from './terminalApi';

const CLOSED_SENTINEL = 0xffffffff;
const decoder = new TextDecoder();

interface ConsumerEntry {
  id: string;
  deps: DrainSchedulerDeps;
  paused: boolean;
  disposed: boolean;
  closed: boolean;
}

const consumers = new Map<string, ConsumerEntry>();
let loopRunning = false;
let wakeInFlight = false;
let wakeRecheckPending = false;
let loopGeneration = 0;
/** 当前在途 `drainTerminalWaitMulti` 的请求集合快照（后端正等待的那批会话）。 */
let inFlightIds: string[] = [];

function isEligible(entry: ConsumerEntry): boolean {
  return (
    !entry.disposed &&
    !entry.closed &&
    !entry.paused &&
    entry.deps.pendingWrites() < MAX_IN_FLIGHT_WRITES
  );
}

function eligibleIds(): string[] {
  const ids: string[] = [];
  for (const entry of consumers.values()) {
    if (isEligible(entry)) ids.push(entry.id);
  }
  return ids;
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

function requestWake(): void {
  if (!loopRunning) {
    ensureLoop();
    return;
  }
  // 已在后端等待集合内 → 无需唤醒：其新数据会随当前挂起请求返回。
  if (sameIdSet(eligibleIds(), inFlightIds)) return;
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

function ensureLoop(): void {
  if (loopRunning) return;
  if (eligibleIds().length === 0) return;
  const generation = loopGeneration;
  void (async () => {
    loopRunning = true;
    let failed = false;
    try {
      while (generation === loopGeneration) {
        const ids = eligibleIds();
        if (ids.length === 0) break;
        inFlightIds = ids;
        let buffer: ArrayBuffer;
        try {
          buffer = await drainTerminalWaitMulti(ids, DRAIN_WAIT_TIMEOUT_MS);
        } catch (err) {
          console.debug('[Drain] multiplex long-poll stopped:', err);
          failed = true;
          break;
        }
        if (generation !== loopGeneration) break;
        if (buffer && buffer.byteLength > 0) parseFrames(buffer);
      }
    } finally {
      if (generation === loopGeneration) {
        loopRunning = false;
        inFlightIds = [];
        // 正常退出时若期间又出现可消费会话（race），立即重启；错误退出不自动重试。
        if (!failed && eligibleIds().length > 0) ensureLoop();
      }
    }
  })();
}

/**
 * 注册一个终端会话的 drain 消费（TerminalViewBase 创建会话时调用一次；跨 tab 复用同一句柄）。
 * 返回与 `DrainTransportScheduler` 同形的控制面（pause/resume/onWriteDigested/dispose）。
 */
export function registerTerminalDrainConsumer(
  sessionId: string,
  deps: DrainSchedulerDeps,
): DrainTransportScheduler {
  const entry: ConsumerEntry = {
    id: sessionId,
    deps,
    paused: false,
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
    pause() {
      entry.paused = true;
      requestWake();
    },
    resume() {
      if (entry.disposed) return;
      entry.paused = false;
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
): DrainTransportScheduler {
  if (import.meta.env.VITE_TERMINAL_DRAIN_POLL === '1') {
    return createPollingDrainScheduler(deps);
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
  inFlightIds = [];
}

/** 仅测试观测：当前登记的会话 id（不含 closed/disposed/paused）。 */
export function __eligibleTerminalDrainIdsForTest(): string[] {
  return eligibleIds();
}
