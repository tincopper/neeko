/**
 * 统一「编辑停顿」调度器（T3）：per-view 一个定时器 + 按任务登记 / 优先级执行。
 *
 * ## 为什么收口
 *
 * 编辑停顿后的派生请求此前是 3 条各自持有 `setTimeout` 的链：
 * - `debouncedRefresh`（300ms：run codelens / blocked lines 重解析）；
 * - `hierarchyLoader`（400ms：`documentSymbol` + 视口内逐行 `implementation`）；
 * - `@codemirror/lsp-client` 的 `autoSync`（500ms：`client.sync()` → `didChange`）。
 *
 * 一次编辑会醒 3 次、顺序不定，且每条链各自重复「最新一次赢 / 组字延后 / view 销毁兜底」。
 * 现在统一经本调度器：
 * - **一个 view 一个定时器**（`POST_EDIT_WINDOW_MS`，重复 `schedule` 重置 → 停顿后才跑）；
 * - `schedule(id)` 只标记该任务 → 窗口到点时**只跑被标记的任务**，按 `priority` 升序；
 * - 任务回调各自负责 latest-wins / 组字延后（语义各链自持，不在这里重新发明）。
 */
import type { EditorView } from '@codemirror/view';

/** 统一「编辑停顿」窗口（ms）。 */
export const POST_EDIT_WINDOW_MS = 300;

export interface PostEditTask {
  /** 稳定 id（同 id 重复登记替换）。 */
  id: string;
  /** 数值小先跑：LSP 同步(10) → 语法派生(20) → hierarchy 查询(30)。 */
  priority: number;
  /** 默认停顿窗口（ms）；缺省 = `POST_EDIT_WINDOW_MS`。可按任务给更长窗口（更懒）。 */
  delayMs?: number;
  run: () => void;
}

export interface PostEditScheduler {
  /** 登记任务；返回注销函数（幂等，只摘自己那一份）。 */
  register(task: PostEditTask): () => void;
  /**
   * 把任务排进下一个停顿窗口（重置该任务窗口计时 = 停顿后执行一次）。
   * `delayMs` 覆盖本次窗口（缺省 = 任务的 `delayMs` ?? `POST_EDIT_WINDOW_MS`）。
   */
  schedule(id: string, delayMs?: number): void;
  /** 撤销该任务的排期标记（不影响已排期的其他任务；组字开始时用）。 */
  unschedule(id: string): void;
  /** 清掉未触发的窗口（卸载时调用）。 */
  cancel(): void;
  readonly pending: boolean;
}

class ViewPostEditScheduler implements PostEditScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly tasks = new Map<string, PostEditTask>();
  /** id → 到期时刻（ms，`Date.now()` 基准）。每个任务独立窗口，共用同一个定时器。 */
  private readonly queued = new Map<string, number>();

  register(task: PostEditTask): () => void {
    this.tasks.set(task.id, task);
    return () => {
      if (this.tasks.get(task.id) === task) this.tasks.delete(task.id);
      this.queued.delete(task.id);
    };
  }

  schedule(id: string, delayMs?: number): void {
    const task = this.tasks.get(id);
    if (!task) return;
    const delay = delayMs ?? task.delayMs ?? POST_EDIT_WINDOW_MS;
    this.queued.set(id, Date.now() + delay);
    this.armTimer();
  }

  unschedule(id: string): void {
    this.queued.delete(id);
    if (this.queued.size === 0 && this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.queued.clear();
  }

  get pending(): boolean {
    return this.timer !== null;
  }

  /** 按最早的到期时刻武装唯一一个定时器。 */
  private armTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.queued.size === 0) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const deadline of this.queued.values()) {
      if (deadline < earliest) earliest = deadline;
    }
    const wait = Math.max(0, earliest - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushDue();
    }, wait);
  }

  private flushDue(): void {
    const now = Date.now();
    const due = [...this.queued.entries()]
      .filter(([, deadline]) => deadline <= now)
      .map(([id]) => id)
      .map((id) => this.tasks.get(id))
      .filter((t): t is PostEditTask => t !== undefined)
      .sort((a, b) => a.priority - b.priority);
    for (const task of due) this.queued.delete(task.id);
    // 先清空到期项再跑：任务内部再次 schedule 会重新武装下一个窗口，不被这次 flush 吞掉。
    for (const task of due) {
      try {
        task.run();
      } catch {
        // 单个任务失败不连累同批其他任务（各自有 latest-wins / 销毁兜底）。
      }
    }
    // 还有未到期任务 → 武装到下一个最早到期时刻。
    if (this.queued.size > 0) this.armTimer();
  }
}

const schedulers = new WeakMap<EditorView, PostEditScheduler>();

/** 取该 view 的调度器（per-view 单例；view 销毁后随 WeakMap 回收）。 */
export function postEditSchedulerFor(view: EditorView): PostEditScheduler {
  let scheduler = schedulers.get(view);
  if (!scheduler) {
    scheduler = new ViewPostEditScheduler();
    schedulers.set(view, scheduler);
  }
  return scheduler;
}
