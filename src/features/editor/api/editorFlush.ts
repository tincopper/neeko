import type { EditorCompositionWaitResult } from './editorComposition';

/**
 * 编辑器「回写」注册表（C2）。
 *
 * 非受控编辑器把活文档留在 CodeMirror 里，store 只持有回写快照。因此任何在编辑器之外
 * 读内容的动作（保存全部脏文件、运行前置保存、关闭确认）必须先让所有已挂载视图把内容
 * 回写一次，否则读到的是最多一个防抖周期前的旧快照。
 *
 * 与 `editorViews` 分开：那边按 `FileRef` 身份索引（LSP 跨面板找同一个文件），这里按
 * **视图实例**索引 —— 分屏同时打开同一文件有两个视图，两者都必须回写，按身份索引会
 * 漏掉其中一个。
 */
type Flush = () => void;
type WaitForComposition = () => Promise<EditorCompositionWaitResult>;
type IsCompositionActive = () => boolean;

interface EditorFlushRegistration {
  flush: Flush;
  waitForComposition: WaitForComposition;
  isCompositionActive: IsCompositionActive;
}

const flushers = new Map<object, EditorFlushRegistration>();

/** 以视图实例为 owner 登记；重复登记覆盖（StrictMode 双挂载幂等）。 */
export function registerEditorFlush(
  owner: object,
  flush: Flush,
  waitForComposition: WaitForComposition = () => Promise.resolve('settled'),
  isCompositionActive: IsCompositionActive = () => false,
): void {
  flushers.set(owner, { flush, waitForComposition, isCompositionActive });
}

export function unregisterEditorFlush(owner: object): void {
  flushers.delete(owner);
}

/** 回写单个视图；owner 未登记则无操作。 */
export function flushEditor(owner: object): void {
  flushers.get(owner)?.flush();
}

/** 等待目标视图结束组字后回写；非组字路径仍在当前调用栈同步完成。 */
export async function flushEditorAsync(owner: object): Promise<void> {
  const registration = flushers.get(owner);
  if (!registration) return;
  registration.flush();
  if (!registration.isCompositionActive()) return;
  await registration.waitForComposition();
  if (flushers.get(owner) !== registration) return;
  registration.flush();
}

/**
 * 回写后执行 `after`：组字中先等最终提交（不在执行前把临时文本当快照）。
 *
 * 「是否组字」只问注册表（`isCompositionActive`，与回写同一份事实源）——
 * 消费方不得再拿裸 `EditorView` 判一次。
 */
export function flushEditorThen(owner: object, after: () => void): void {
  const registration = flushers.get(owner);
  if (!registration) {
    after();
    return;
  }
  registration.flush();
  if (!registration.isCompositionActive()) {
    after();
    return;
  }
  void registration.waitForComposition().then(() => {
    if (flushers.get(owner) !== registration) return;
    registration.flush();
    after();
  });
}

/** 回写全部已挂载视图（保存前 / 关闭确认前的唯一入口）。 */
export function flushAllEditors(): void {
  // 迭代副本：flush 可能触发卸载（保存后关 tab）从而修改 Map。
  for (const registration of [...flushers.values()]) registration.flush();
}

/** 是否有登记视图处于组字期；供保持非组字调用同步语义的入口使用。 */
export function hasActiveEditorComposition(): boolean {
  return [...flushers.values()].some((registration) => registration.isCompositionActive());
}

/** 等待全部已登记视图 settle，再回写一次每个仍存活的视图。 */
export async function flushAllEditorsAsync(): Promise<void> {
  const registrations = [...flushers.entries()];
  const composing = registrations.filter(([, registration]) => {
    registration.flush();
    return registration.isCompositionActive();
  });
  if (composing.length === 0) return;

  await Promise.all(composing.map(([, registration]) => registration.waitForComposition()));
  for (const [owner, registration] of composing) {
    if (flushers.get(owner) === registration) registration.flush();
  }
}
