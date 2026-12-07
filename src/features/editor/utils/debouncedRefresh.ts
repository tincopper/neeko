/**
 * 「输入停顿后重建文档派生结果」的通用扩展。
 *
 * 为什么需要：从语法树派生出的东西（可运行标记、注释行）成本随文档规模增长，而
 * CodeMirror 每个按键都会派发事务。逐事务全量重算是拿用户的手速换分析精度 ——
 * 停顿后再算一次即可。
 *
 * 抽取理由（DRY）：`gutter/runContribution.ts`（可运行标记）与本模块的第二个消费者
 * （`gutter/breakpointLineNumberMarkers.ts` 的注释行）曾各写一份
 * `updateListener + setTimeout + dispatch`；定时器生命周期（clear / view 已销毁）
 * 是最容易漏的地方，收成一处。
 */
import { syntaxTree } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';

/** 默认重建间隔（ms）。与「人手停顿」的量级对齐，不追求按键级实时。 */
export const DEFAULT_REFRESH_DEBOUNCE_MS = 300;

/** 事务是否推进了语法树（解析是异步的：解析进展本身也是重建的触发条件）。 */
export function syntaxTreeGrew(update: ViewUpdate): boolean {
  return syntaxTree(update.state).length !== syntaxTree(update.startState).length;
}

/**
 * 防抖：`shouldSchedule(update)` 为真时重置计时器，到点调用 `run(view)`。
 *
 * `run` 里通常 dispatch 一个刷新 effect（由 StateField 消费）。view 在计时器到点前被
 * 销毁时 `dispatch` 会抛 —— 这里吞掉（与既有实现同语义：销毁后无事可做）。
 */
export function debouncedRefresh(
  shouldSchedule: (update: ViewUpdate) => boolean,
  run: (view: EditorView) => void,
  debounceMs: number = DEFAULT_REFRESH_DEBOUNCE_MS,
): Extension {
  let timer: number | undefined;
  return EditorView.updateListener.of((update) => {
    if (!shouldSchedule(update)) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      try {
        run(update.view);
      } catch {
        // View destroyed between debounce scheduling and firing.
      }
    }, debounceMs);
  });
}
