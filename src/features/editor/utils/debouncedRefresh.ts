/**
 * 「输入停顿后重建文档派生结果」的通用扩展。
 *
 * 为什么需要：从语法树派生出的东西（可运行标记、注释行）成本随文档规模增长，而
 * CodeMirror 每个按键都会派发事务。逐事务全量重算是拿用户的手速换分析精度 ——
 * 停顿后再算一次即可。
 *
 * ## 统一停顿窗口（T3，2026-12-16）
 *
 * 不再自持 `setTimeout`：登记进 per-view 的 `postEditScheduler`（与 hierarchy 查询、
 * LSP didChange 同一个窗口 / 同一个定时器 / 按优先级）。「停顿」= 窗口内最后一次
 * 满足 `shouldSchedule` 的事务之后 `POST_EDIT_WINDOW_MS`。
 *
 * 抽取理由（DRY）：`gutter/runContribution.ts`（可运行标记）与
 * `gutter/breakpointLineNumberMarkers.ts`（注释行）曾各写一份
 * `updateListener + setTimeout + dispatch`；定时器生命周期（clear / view 已销毁）
 * 是最容易漏的地方，收成一处。
 *
 * IME 组字（2026-12-12）：组字中的文本是**未确认**的，全量重解析 / 收集派生结果没有
 * 稳定语义；组字期间只记 pending 并撤销排期，settle 后同样走一次统一窗口。
 */
import { syntaxTree } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import { POST_EDIT_WINDOW_MS, postEditSchedulerFor } from '@/shared/utils/postEditScheduler';

import {
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  onEditorCompositionSettled,
} from '../api/editorComposition';

/** 统一停顿窗口（= 调度器窗口；保留导出供既有测试引用）。 */
export const DEFAULT_REFRESH_DEBOUNCE_MS = POST_EDIT_WINDOW_MS;

/** 派生任务优先级（语法派生先于 hierarchy 查询 / LSP 同步）。 */
export const REFRESH_TASK_PRIORITY = 20;

let refreshTaskSeq = 0;

/** 事务是否推进了语法树（解析是异步的：解析进展本身也是重建的触发条件）。 */
export function syntaxTreeGrew(update: ViewUpdate): boolean {
  return syntaxTree(update.state).length !== syntaxTree(update.startState).length;
}

/**
 * 防抖：`shouldSchedule(update)` 为真时把任务排进统一停顿窗口（`postEditScheduler`）；
 * 窗口到点调用 `run(view)`。
 *
 * `run` 里通常 dispatch 一个刷新 effect（由 StateField 消费）。view 在到点前被
 * 销毁时 `dispatch` 会抛 —— 这里吞掉（与既有实现同语义：销毁后无事可做）。
 *
 * 组字期间不排期（记 pending 并撤销排期）；settle 后补排一次同样的窗口。
 */
export function debouncedRefresh(
  shouldSchedule: (update: ViewUpdate) => boolean,
  run: (view: EditorView) => void,
): Extension {
  // 任务 id 按扩展实例唯一：同一扩展（如模块级 blockedLinesRefresher）可在多个 view 上
  // 各自登记同一 id，互不覆盖。
  const taskId = `debounced-refresh:${++refreshTaskSeq}`;
  return ViewPlugin.fromClass(
    class {
      private readonly unregister: () => void;
      private readonly unsubscribeSettle: () => void;
      private pendingComposition = false;

      constructor(view: EditorView) {
        const scheduler = postEditSchedulerFor(view);
        this.unregister = scheduler.register({
          id: taskId,
          priority: REFRESH_TASK_PRIORITY,
          run: () => {
            try {
              run(view);
            } catch {
              // View destroyed between debounce scheduling and firing.
            }
          },
        });
        this.unsubscribeSettle = onEditorCompositionSettled(view, () => {
          if (!this.pendingComposition) return;
          this.pendingComposition = false;
          scheduler.schedule(taskId);
        });
      }

      update(update: ViewUpdate): void {
        if (!shouldSchedule(update)) return;
        const scheduler = postEditSchedulerFor(update.view);
        if (isEditorCompositionActive(update.view) || isEditorCompositionUpdate(update)) {
          // 组字：撤销尚未触发的重建（旧文本的派生结果已经不可信），等 settle。
          this.pendingComposition = true;
          scheduler.unschedule(taskId);
          return;
        }
        scheduler.schedule(taskId);
      }

      destroy(): void {
        this.unregister();
        this.unsubscribeSettle();
      }
    },
  );
}
