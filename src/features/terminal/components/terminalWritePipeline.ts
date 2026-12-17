/**
 * 终端写入流水线（T6 抽出 / T8 串行切片让出）：
 * 64KB 切片入队，**同一时刻只向 xterm 下发一片**；每片 parse 回调后经宏任务
 * 让出一次再发下一片 —— 避免一次性把整块（最多 512KB）全部塞进 xterm 的解析队列，
 * 让输入/绘制事件在主线程中间得到调度；`pendingWrites` = 在途 + 队列中切片数，
 * 供多路复用 drain 的背压闸（>= MAX_IN_FLIGHT_WRITES 时不再请求该会话）。
 *
 * 同时保留 stall 哨兵：长时间无 parse 回调 → 重建终端自愈；`dispose()` 只清定时器
 * （流水线对象挂在 cache entry 上跨 tab 复用，不能置空/销毁队列数据）。
 */
import type { Terminal } from '@xterm/xterm';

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
  onStalled: () => void;
}

export function createTerminalWritePipeline(
  options: TerminalWritePipelineOptions,
): TerminalWritePipeline {
  const { term, outputFilter, onOutputActivity, onDigested, onStalled } = options;
  const queue: Uint8Array[] = [];
  let inFlight = 0;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let pumpScheduled = false;

  const pendingCount = (): number => inFlight + queue.length;

  const clearStallWatch = (): void => {
    if (stallTimer !== undefined) {
      clearTimeout(stallTimer);
      stallTimer = undefined;
    }
  };

  const armStallWatch = (): void => {
    if (pendingCount() <= 0) return;
    if (stallTimer !== undefined) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stallTimer = undefined;
      if (pendingCount() <= 0) return;
      onStalled();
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
