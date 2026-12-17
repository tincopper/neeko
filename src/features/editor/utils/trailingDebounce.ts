/**
 * 尾随去抖（T3）：`git-changed` 在 build / agent 写文件期间高频爆发，合并为静默窗末一次拉取。
 * 与 `postEditScheduler` 的区别：那是「每次视图编辑停顿」（语法/LSP 派生），这是
 * 「外部事件停顿」（blame / file-diff 刷新）。
 */
export const GIT_REFRESH_DEBOUNCE_MS = 300;

export interface TrailingDebounce {
  /** 重新计时；窗口内多次调用只在最后一次之后触发一次。 */
  schedule(): void;
  /** 取消未触发的调用。 */
  cancel(): void;
  readonly pending: boolean;
}

export function createTrailingDebounce(delayMs: number, run: () => void): TrailingDebounce {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        run();
      }, delayMs);
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    get pending() {
      return timer !== null;
    },
  };
}
