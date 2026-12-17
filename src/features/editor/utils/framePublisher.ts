/**
 * rAF 合帧器（T3）：一帧最多执行一次 flush，可取消 / 可同步兜底。
 *
 * 为什么需要：CodeMirror 在同一帧内可以产生多条事务（选区 + 几何 + 文档 + 派生 effect）。
 * 逐事务做布局读（`scrollTop` / `coordsAtPos`）+ 全局 store 写 + React setState 会把
 * 每帧的主线程预算按事务数放大；合帧后一帧只发布一次最终状态。
 */
export interface FramePublisher {
  /** 请求下一帧 flush（已排队则免重复）。 */
  schedule(): void;
  /** 取消已排队的 flush。 */
  cancel(): void;
  /** 立即同步执行挂起的 flush（卸载兜底）；返回是否执行。 */
  flushNow(): boolean;
}

export function createFramePublisher(flush: () => void): FramePublisher {
  let frameId: number | null = null;

  const run = () => {
    frameId = null;
    flush();
  };

  return {
    schedule() {
      if (frameId !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        frameId = requestAnimationFrame(run);
      } else {
        frameId = setTimeout(run, 16) as unknown as number;
      }
    },
    cancel() {
      if (frameId === null) return;
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      else clearTimeout(frameId);
      frameId = null;
    },
    flushNow() {
      if (frameId === null) return false;
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      else clearTimeout(frameId);
      frameId = null;
      flush();
      return true;
    },
  };
}
