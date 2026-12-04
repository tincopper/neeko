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

const flushers = new Map<object, Flush>();

/** 以视图实例为 owner 登记；重复登记覆盖（StrictMode 双挂载幂等）。 */
export function registerEditorFlush(owner: object, flush: Flush): void {
  flushers.set(owner, flush);
}

export function unregisterEditorFlush(owner: object): void {
  flushers.delete(owner);
}

/** 回写单个视图；owner 未登记则无操作。 */
export function flushEditor(owner: object): void {
  flushers.get(owner)?.();
}

/** 回写全部已挂载视图（保存前 / 关闭确认前的唯一入口）。 */
export function flushAllEditors(): void {
  // 迭代副本：flush 可能触发卸载（保存后关 tab）从而修改 Map。
  for (const flush of [...flushers.values()]) flush();
}
