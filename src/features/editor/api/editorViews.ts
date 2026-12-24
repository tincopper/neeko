import type { EditorView } from '@codemirror/view';

import { useProjectStore } from '@/shared/store/projectStore';
import { fileRefFromLspUri, fileRefFromTabPath, tabIdentityOf } from '@/shared/utils/fileRef';
import type { ProjectId } from '@/shared/utils/workspaceRef';

/**
 * 已打开编辑器页的注册表：`FileRef` 身份 → `EditorView`。
 *
 * 存在的理由：`workspace/applyEdit` / codeAction 要按 **LSP document uri** 找到目标
 * 编辑器，而视图原本只活在各自 hook 的 `editorViewRef` 里，跨面板（Problems 面板发起
 * 的修复）拿不到。
 *
 * 身份一律走 `FileRef`（红线 12）：登记侧用
 * `tabIdentityOf(fileRefFromTabPath(projectRoot, filePath))`，解析侧用
 * `fileRefFromLspUri(uri)` 得到同一个身份 —— 不自造字符串归一、不做 `endsWith`
 * 之类的别名匹配。
 *
 * 项目根取**现成的项目对象**（`useProjectStore`），不在本模块做任何路径推导。
 *
 * 同文件多 tab 共用同一身份：卸载引用计数（与 `aiActionRegistry` 同构），先卸载的
 * tab 不得摘掉存活页的视图。
 */

const views = new Map<string, { view: EditorView; count: number }>();

/**
 * 视图创建完成通知（生命周期事件，不是资源态镜像；红线 17）。
 *
 * 只由 `useEditorViewSnapshot.handleCreateEditor` 在视图就绪后发出 ——
 * `registerEditorView` 在 Rename 重绑时也会被调用，挂在那里会误触发。
 * 消费者（注释译文缓存恢复等）按「这是不是我的当前视图」自行过滤。
 */
type EditorViewListener = (view: EditorView) => void;

const viewCreatedListeners = new Set<EditorViewListener>();

export function subscribeEditorViewCreated(listener: EditorViewListener): () => void {
  viewCreatedListeners.add(listener);
  return () => {
    viewCreatedListeners.delete(listener);
  };
}

export function notifyEditorViewCreated(view: EditorView): void {
  for (const listener of [...viewCreatedListeners]) listener(view);
}

/** 项目根路径取自项目对象；取不到返回 null（此时不登记，宁缺勿错）。 */
function projectRootOf(projectId: ProjectId): string | null {
  return useProjectStore.getState().projects.find((p) => p.id === projectId)?.path ?? null;
}

/** tab → 编辑器身份（登记侧）。取不到项目根返回 null。 */
export function editorIdentityOfTab(projectId: ProjectId, filePath: string): string | null {
  const root = projectRootOf(projectId);
  if (!root) return null;
  return tabIdentityOf(fileRefFromTabPath(root, filePath));
}

export function registerEditorView(identity: string, view: EditorView): void {
  const cur = views.get(identity);
  if (cur) views.set(identity, { view, count: cur.count + 1 });
  else views.set(identity, { view, count: 1 });
}

export function unregisterEditorView(identity: string): void {
  const cur = views.get(identity);
  if (!cur) return;
  if (cur.count <= 1) views.delete(identity);
  else views.set(identity, { view: cur.view, count: cur.count - 1 });
}

/**
 * CM 未公开 `destroyed`（d.ts 标 private），运行时字段存在：整对象收窄到含该字段的形状。
 * 语义由 CM 源码（EditorView.destroyed = false 起始、destroy() 置 true）背书。
 *
 * 测量后微任务 / 异步回调在视图销毁后必须放弃写入 —— 单一判据只在此处实现。
 */
export function isViewDestroyed(view: EditorView): boolean {
  const withDestroyed = view as unknown as { readonly destroyed: boolean };
  return withDestroyed.destroyed;
}

export function getEditorView(identity: string): EditorView | null {
  return views.get(identity)?.view ?? null;
}

/**
 * LSP document uri → 已打开的编辑器页；未打开（或 uri 不是文件形态）返回 null。
 *
 * 调用方负责"拿不到就跳过"：M3 只对已打开的页应用编辑，不引入写盘路径。
 */
export function resolveEditorViewFromUri(uri: string): EditorView | null {
  const ref = fileRefFromLspUri(uri);
  if (!ref) return null;
  return getEditorView(tabIdentityOf(ref));
}
