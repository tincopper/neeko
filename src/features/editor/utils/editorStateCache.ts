/**
 * 跨 tab 切换的 `EditorState` 缓存（T4：非活动 tab 不常驻 EditorView）。
 *
 * 为什么需要它：FileViewer 只挂载活动 tab 的 `EditorView` 后，视图卸载/重建会丢
 * `EditorState`（undo/redo 历史、折叠等）。文档与选区/滚动已有 store 快照与
 * `editorViewState` 覆盖；这里只补 **EditorState 的 JSON 序列化**（含 `historyField`），
 * 让重挂时经 `@uiw/react-codemirror` 的 `initialState` 用**当前新扩展** + 序列化历史字段
 * 重建 state（不携带旧闭包）。
 *
 * 生命周期：
 * - 卸载时（`useEditorViewSnapshot` cleanup）`saveEditorState`；
 * - 挂载时 `peekEditorState`（非破坏读：StrictMode 双渲染/双挂载幂等）；
 * - 关闭 tab 时 `pruneEditorStateCache` 清理不再存在的 key（避免 Map 泄漏）。
 */
import { historyField } from '@codemirror/commands';
import type { EditorState } from '@codemirror/state';

export type EditorStateJson = ReturnType<EditorState['toJSON']>;

export interface CachedEditorState {
  json: EditorStateJson;
  /**
   * 保存时的 `contentRevision`：重挂时若 store 的 revision 已变（外部 reload / LSP 写入），
   * 缓存文档已过期 → 弃用缓存，走 store 快照重建。
   */
  contentRevision: number;
}

/**
 * `EditorState.toJSON` / `fromJSON` 共用的字段映射（键名必须一致）。
 * 目前只持久化 history（undo/redo 栈）；其它字段按当前扩展初始化。
 */
export const EDITOR_STATE_FIELDS = { history: historyField };

const cache = new Map<string, CachedEditorState>();

export function editorStateCacheKey(tabKey: string, tabId: string): string {
  return `${tabKey} ${tabId}`;
}

export function saveEditorState(
  tabKey: string,
  tabId: string,
  state: EditorState,
  contentRevision = 0,
): void {
  try {
    cache.set(editorStateCacheKey(tabKey, tabId), {
      json: state.toJSON(EDITOR_STATE_FIELDS),
      contentRevision,
    });
  } catch {
    // 序列化失败（异常字段）不应影响卸载流程；重挂走普通初始状态。
  }
}

/** 非破坏读取：同一缓存可被 StrictMode 的重复渲染/挂载安全读取。 */
export function peekEditorState(tabKey: string, tabId: string): CachedEditorState | undefined {
  return cache.get(editorStateCacheKey(tabKey, tabId));
}

export function clearEditorState(tabKey: string, tabId: string): void {
  cache.delete(editorStateCacheKey(tabKey, tabId));
}

/** 只保留 `keepKeys` 中的缓存（关闭 tab / 切换项目后清理孤儿条目）。 */
export function pruneEditorStateCache(keepKeys: ReadonlySet<string>): void {
  for (const key of [...cache.keys()]) {
    if (!keepKeys.has(key)) cache.delete(key);
  }
}

/** 仅测试使用。 */
export function __resetEditorStateCacheForTest(): void {
  cache.clear();
}
