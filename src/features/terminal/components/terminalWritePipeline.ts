/**
 * 终端写入流水线（T6 抽出 / T8 串行切片让出）：
 * 64KB 切片入队，**同一时刻只向 xterm 下发一片**；每片 parse 回调后经宏任务
 * 让出一次再发下一片 —— 避免一次性把整块（最多 512KB）全部塞进 xterm 的解析队列，
 * 让输入/绘制事件在主线程中间得到调度；`pendingWrites` = 在途 + 队列中切片数，
 * 供多路复用 drain 的背压闸（>= MAX_IN_FLIGHT_WRITES 时不再请求该会话）。
 *
 * stall 哨兵：长时间无 parse 回调 → 上报（宿主只重建**模拟器**，PTY 不动 —— 会话不是坏的，
 * 坏的是渲染这一侧）。`dispose()` 清哨兵（流水线对象挂在 cache entry 上跨 tab 复用，不能
 * 置空/销毁队列数据）。
 */
import type { Terminal } from '@xterm/xterm';

/**
 * 一个 stall 观察窗口：在途的一片这么久还没回调，算「起疑」。
 *
 * 要**连续两个**窗口都没有回调才上报（见 [`TerminalWritePipelineOptions.onStalled`]）。
 */
export const TERMINAL_WRITE_STALL_MS = 12000;
/** 单次 `term.write` 切片上限（配合 `pendingWrites` 限制在途字节）。 */
export const MAX_WRITE_CHUNK_BYTES = 64 * 1024;

export interface TerminalWritePipeline {
  write: (chunk: ArrayBuffer) => void;
  pendingWrites: () => number;
  dispose(): void;
}

export interface TerminalWritePipelineOptions {
  term: Terminal;
  outputFilter?: (raw: Uint8Array) => Uint8Array | Uint8Array<ArrayBuffer>;
  onOutputActivity?: () => void;
  onDigested: () => void;
  /**
   * 在途的一片连续两个 [`TERMINAL_WRITE_STALL_MS`] 窗口都没有 parse 回调 —— 渲染这一侧
   * 卡死了。此时事件循环是转着的（是本流水线自己的定时器在报），所以不是「主线程刚睡醒」。
   *
   * 上报后若仍无回调，会按同样的节奏继续上报，直到流水线被替换或 `dispose()`。
   */
  onStalled: () => void;
}

export function createTerminalWritePipeline(
  options: TerminalWritePipelineOptions,
): TerminalWritePipeline {
  const { term, outputFilter, onOutputActivity, onDigested, onStalled } = options;
  const queue: Uint8Array[] = [];
  let inFlight = 0;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  /** 上一个窗口到期时在途片还没回调（起疑）。 */
  let stallSuspect = false;
  let pumpScheduled = false;

  const pendingCount = (): number => inFlight + queue.length;

  const clearStallWatch = (): void => {
    if (stallTimer !== undefined) {
      clearTimeout(stallTimer);
      stallTimer = undefined;
    }
    stallSuspect = false;
  };

  /**
   * 为什么是两个窗口：xterm 的 `write()` 先挂一个 0ms 定时器才开始解析，单片解析超过 12ms
   * 还会再切片。主线程长阻塞 / 系统睡眠之后，过期定时器按**到期时间**出队 —— 切片续体
   * 晚于 12s 哨兵到期，哨兵先跑。单窗口会把「刚睡醒」误判成卡死。
   * 第一个窗口到期只起疑并重臂；第二个窗口内事件循环一直在转却仍无回调，才是真卡住。
   */
  const armStallWatch = (): void => {
    if (pendingCount() <= 0) return;
    if (stallTimer !== undefined) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stallTimer = undefined;
      if (pendingCount() <= 0) return;
      if (!stallSuspect) {
        stallSuspect = true;
        armStallWatch();
        return;
      }
      stallSuspect = false;
      onStalled();
      // 宿主可能因为冷却闸放弃本轮：只要这片还卡着，就按同样节奏继续报。
      if (pendingCount() > 0) armStallWatch();
    }, TERMINAL_WRITE_STALL_MS);
  };

  const pump = (): void => {
    if (inFlight > 0) return;
    const next = queue.shift();
    if (!next) return;
    inFlight = 1;
    armStallWatch();
    try {
      term.write(next, () => {
        inFlight = 0;
        clearStallWatch();
        onDigested();
        if (queue.length > 0) schedulePump();
      });
    } catch {
      // 终端已 dispose（重建竞态）→ 静默释放计数，继续下一片
      inFlight = 0;
      clearStallWatch();
      if (queue.length > 0) schedulePump();
    }
  };

  function schedulePump(): void {
    if (pumpScheduled) return;
    pumpScheduled = true;
    // 让出宏任务：给输入/渲染事件优先级，再下发下一片。
    setTimeout(() => {
      pumpScheduled = false;
      pump();
    }, 0);
  }

  const write = (chunk: ArrayBuffer): void => {
    const raw = new Uint8Array(chunk);
    const bytes = outputFilter ? (outputFilter(raw) as Uint8Array) : raw;
    if (bytes.length > 0) onOutputActivity?.();
    for (let offset = 0; offset < bytes.length; offset += MAX_WRITE_CHUNK_BYTES) {
      queue.push(bytes.subarray(offset, Math.min(bytes.length, offset + MAX_WRITE_CHUNK_BYTES)));
    }
    if (inFlight === 0) pump();
  };

  return { write, pendingWrites: pendingCount, dispose: clearStallWatch };
}
