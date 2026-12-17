/**
 * rAF 合帧节流器（T7 A7）：高频 mousemove 只记最新值，每帧最多执行一次。
 * latest-wins；`flush()` 立即落最终值（松手时保证 UI 与持久化同值）；`cancel()` 丢弃待执行。
 */
export interface RafThrottle<T> {
  schedule(value: T): void;
  flush(): void;
  cancel(): void;
}

export function createRafThrottle<T>(fn: (value: T) => void): RafThrottle<T> {
  let cancelScheduled: (() => void) | null = null;
  let has = false;
  let latest!: T;

  const run = (): void => {
    if (!has) return;
    has = false;
    fn(latest);
  };
  const clearScheduled = (): void => {
    if (cancelScheduled) {
      cancelScheduled();
      cancelScheduled = null;
    }
  };

  return {
    schedule(value: T) {
      latest = value;
      has = true;
      if (cancelScheduled) return;
      let fired = false;
      const tick = (): void => {
        fired = true;
        cancelScheduled = null;
        run();
      };
      if (typeof requestAnimationFrame === 'function') {
        const id = requestAnimationFrame(tick);
        cancelScheduled = () => cancelAnimationFrame(id);
      } else {
        const id = setTimeout(tick, 16);
        cancelScheduled = () => clearTimeout(id);
      }
      if (fired) cancelScheduled = null;
    },
    flush() {
      clearScheduled();
      run();
    },
    cancel() {
      clearScheduled();
      has = false;
    },
  };
}
