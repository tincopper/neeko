import { Annotation, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ReactCodeMirrorProps } from '@uiw/react-codemirror';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  onEditorCompositionSettled,
  editorCompositionGate,
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  waitForEditorComposition,
} from '@/features/editor/api/editorComposition';
import { registerEditorFlush, unregisterEditorFlush } from '@/features/editor/api/editorFlush';
import {
  EDITOR_STATE_FIELDS,
  peekEditorState,
  saveEditorState,
} from '@/features/editor/utils/editorStateCache';
import { useEditorStore } from '@/shared/store/editorStore';

/** 外部写入（重新加载 / LSP / 保存基线刷新）打进视图的事务标记：不得回写、不得翻转脏。 */
export const EXTERNAL_DOC_CHANGE = Annotation.define<boolean>();

/** 输入空闲多久回写一次快照。太小 = 频繁整文档序列化；太大 = 切走前的窗口变长。 */
export const DOC_SYNC_IDLE_MS = 300;

interface Params {
  tabKey: string;
  tabId: string;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /** 视图挂载 / 重建代数（`FileEditor` 的 `editorViewEpoch`）。 */
  viewEpoch: number;
  /** 外部写入计数（`FileTabData.contentRevision`）。 */
  contentRevision?: number;
  /** 当前 store 快照（外部写入后应推入视图的文本）。 */
  snapshot: string;
  /** store 当前的脏标记。用于同步内部「首次翻脏」闩锁（保存清脏后必须能再次翻转）。 */
  isDirty: boolean;
}

/**
 * 非受控编辑器的文档同步（C2）：CodeMirror 独占活文档，store 只收**回写快照**。
 *
 * - 按键：不 `toString()`、不写内容，只在首次变脏时翻标记；
 * - 空闲 300ms / 卸载 / 保存前（`editorFlush` 注册表）：回写一次快照；
 * - 外部写入（`contentRevision` 变化）：把快照推入视图，并打 `EXTERNAL_DOC_CHANGE`
 *   注解 —— 这类事务不回写、不翻脏，避免「推入 → 回写 → 再推入」的回环。
 *
 * 返回值：`initialValue` 用于 CodeMirror 的首次挂载 `value`；视图存活期间不随快照变化
 * （避免受控回环/光标重置），仅当视图被卸载（预览模式）时跟上最新快照，供重建使用。
 * `docSyncExt` 是稳定身份的 updateListener。
 */
export function useEditorDocSync({
  tabKey,
  tabId,
  editorViewRef,
  viewEpoch,
  contentRevision = 0,
  snapshot,
  isDirty,
}: Params): {
  initialValue: string;
  /** 跨 tab 切换重建视图时注入的序列化 EditorState（含 history）；无缓存为 undefined。 */
  initialState: ReactCodeMirrorProps['initialState'];
  docSyncExt: Extension;
} {
  // 「最新身份」经 ref 供稳定回调读取（遵守配置纯净：扩展不因 tab 数据重建）。
  // 渲染期只读不写（React Compiler 规则），同步放在 effect 中。
  //
  // 闩锁必须跟随 store：保存（commitSavedContent）清脏后若仍保持 true，下一次输入
  // 就不会再翻脏 —— 表现是「保存后继续打字没有圆点，Ctrl+S / 关闭确认都当它没改」。
  // 用「每次渲染都同步」而非 `[isDirty]`：store 值回到原值（true→false→true）时也要落下去。
  const dirtyRef = useRef(isDirty);
  const latestRef = useRef({ tabKey, tabId, editorViewRef, contentRevision });
  useEffect(() => {
    latestRef.current = { tabKey, tabId, editorViewRef, contentRevision };
    dirtyRef.current = isDirty;
  });

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => void>(() => {});
  const pendingSnapshotRef = useRef(false);
  const lastRevisionRef = useRef(contentRevision);

  // ── 回写：唯一调用 `doc.toString()` 的地方 ──
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    const flush = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (isEditorCompositionActive(view)) {
        pendingSnapshotRef.current = true;
        return;
      }
      const current = editorViewRef.current;
      if (!current) return;
      pendingSnapshotRef.current = false;
      useEditorStore.getState().syncEditorContent(tabKey, tabId, current.state.doc.toString());
    };
    const scheduleIdleFlush = () => {
      if (timerRef.current || isEditorCompositionActive(view)) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flushRef.current();
      }, DOC_SYNC_IDLE_MS);
    };
    const removeCompositionCallback = onEditorCompositionSettled(view, () => {
      if (pendingSnapshotRef.current) scheduleIdleFlush();
    });
    flushRef.current = flush;
    registerEditorFlush(
      view,
      flush,
      () => waitForEditorComposition(view),
      () => isEditorCompositionActive(view),
    );
    return () => {
      removeCompositionCallback();
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      // T4：卸载（切走 / 预览切换 / 关 tab）时缓存 EditorState（含 undo 历史）；
      // 关闭 tab 时由 FileViewer 的 prune 清理。`view.state` 在 destroy 后仍可读。
      saveEditorState(tabKey, tabId, view.state, latestRef.current.contentRevision);
      // React cleanup cannot await. A composing view is explicitly left unpersisted;
      // content-preserving transitions must await flushEditorAsync before unmounting.
      if (!isEditorCompositionActive(view)) {
        useEditorStore.getState().syncEditorContent(tabKey, tabId, view.state.doc.toString());
      }
      pendingSnapshotRef.current = false;
      unregisterEditorFlush(view);
    };
  }, [tabKey, tabId, editorViewRef, viewEpoch]);

  // ── 按键：脏翻转 + 防抖回写 ──
  // 回调里的 ref 只在 CodeMirror updateListener 执行期读取，渲染期不碰 —— 与
  // `useEditorViewSnapshot` 同一先例。规则不区分「闭包被创建」与「闭包被执行」。
  /* eslint-disable react-hooks/refs */
  const docSyncExt = useMemo(
    () => [
      editorCompositionGate,
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        if (update.transactions.some((tr) => tr.annotation(EXTERNAL_DOC_CHANGE))) return;

        if (!dirtyRef.current) {
          dirtyRef.current = true;
          const { tabKey: key, tabId: id } = latestRef.current;
          useEditorStore.getState().markEditorDirty(key, id);
        }
        pendingSnapshotRef.current = true;
        // 事务本身就是组字（含 compositionend 之后的收尾事务）时同样不得序列化：
        // 不能只信 gate 的边沿（补全/回写定时器可能早于 gate 的 observer 更新）。
        if (isEditorCompositionActive(update.view) || isEditorCompositionUpdate(update)) return;
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          flushRef.current();
        }, DOC_SYNC_IDLE_MS);
      }),
    ],
    [],
  );
  /* eslint-enable react-hooks/refs */

  // ── 外部写入：把快照推入视图（不回写、不翻脏） ──
  useEffect(() => {
    if (contentRevision === lastRevisionRef.current) return;
    lastRevisionRef.current = contentRevision;
    const view = editorViewRef.current;
    if (!view) return;
    if (view.state.doc.toString() === snapshot) return;
    dirtyRef.current = false;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: snapshot },
      annotations: EXTERNAL_DOC_CHANGE.of(true),
    });
  }, [contentRevision, snapshot, editorViewRef]);

  // 跨 tab 切换（T4：非活动 tab 卸载）后的重建：从缓存读回上次卸载时的 EditorState
  // （undo 历史）。`peek` 非破坏 → StrictMode 双渲染/双挂载安全；revision 变了
  // （外部 reload / LSP 写入过 store）则弃用缓存、以 store 快照为准。
  const [cachedEditorState] = useState(() => {
    const cached = peekEditorState(tabKey, tabId);
    return cached && cached.contentRevision === contentRevision ? cached : null;
  });
  const cachedDoc =
    cachedEditorState && typeof cachedEditorState.json.doc === 'string'
      ? cachedEditorState.json.doc
      : null;

  // 首次挂载的 value：视图存活期间不随快照变化（外部写入走上面的 dispatch）。
  // tab 切换由宿主的 `key={tab.id}` 重建组件保证，本 hook 不处理跨 tab 复用。
  // 有缓存 state 时初值必须等于缓存文档，否则 @uiw 的受控 value 同步会把缓存文档覆盖回去。
  const [initialValue, setInitialValue] = useState<string>(() => cachedDoc ?? snapshot);

  const initialState = useMemo<ReactCodeMirrorProps['initialState']>(
    () =>
      cachedEditorState ? { json: cachedEditorState.json, fields: EDITOR_STATE_FIELDS } : undefined,
    [cachedEditorState],
  );

  // 视图不在时（预览模式卸载 CodeMirror / 重建间隙）把初始文本跟上最新快照：
  // 否则重新挂载的 CodeMirror 会用**首次挂载时**的旧文本，并把它回写覆盖 store。
  // 视图存活时不动它 —— 受控 value 的重新同步会清掉光标（这正是 C2 要消除的）。
  //
  // 无依赖数组（每次渲染检查）：预览切换只改 `previewMode`，快照可能没变，若只监听
  // `snapshot` 就会漏掉「视图已卸载」这件事。提交后新旧视图的状态已确定：
  // 重建时新视图已连接 → 跳过；卸载后 → 补上最新快照。
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 必须每次渲染检查「视图是否还在」：
  // 预览切换只改 previewMode，snapshot 可能不变，依赖数组会漏掉卸载。写入前有相等守卫，不会自激。
  const seenViewRef = useRef(false);
  useEffect(() => {
    const view = editorViewRef.current;
    if (view) seenViewRef.current = true;
    if (view?.dom.isConnected) return;
    // 首次挂载前（编辑器尚未创建、ref 仍为 null）且存在 T4 缓存初值：
    // 不得用 store 快照覆盖恢复的文档；一旦见过视图，后续 ref 置空视为「视图卸载」。
    if (!view && !seenViewRef.current && cachedEditorState) return;
    setInitialValue((prev) => (prev === snapshot ? prev : snapshot));
  });

  return { initialValue, initialState, docSyncExt };
}
