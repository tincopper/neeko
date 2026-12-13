import { closeSearchPanel, openSearchPanel, searchPanelOpen } from '@codemirror/search';
import type { EditorView } from '@codemirror/view';
import { useCallback, useMemo, type RefObject } from 'react';

import { useCopyToClipboard } from '@/shared/hooks/useCopyToClipboard';
import { useNotificationStore } from '@/shared/store/notificationStore';

import { flushEditorThen } from '../api/editorFlush';
import { useFileActionsContext } from '../FileActionsContext';
import type { PreviewMode } from '../types';

interface Params {
  /** CodeMirror 视图引用（页内搜索需要它开合查找面板）。 */
  editorViewRef: RefObject<EditorView | null>;
  /** 预览模式 setter：一并产出预览 / 译文切换回调（C2 回写 + C3 视图切换）。 */
  setPreviewMode: (mode: PreviewMode | ((m: PreviewMode) => PreviewMode)) => void;
}

/** FileEditor 的视图级交互回调：内部链接跳转 / 页内搜索 / 复制选中文本 / 预览切换。 */
export function useFileEditorCallbacks({ editorViewRef, setPreviewMode }: Params) {
  // Markdown / HTML preview 模式下点击内部链接时打开目标文件
  const { onFileSelect } = useFileActionsContext();
  const handleInternalLinkClick = useCallback(
    async (absPath: string) => {
      if (!onFileSelect) return;
      const ok = await onFileSelect(absPath);
      if (!ok) {
        useNotificationStore
          .getState()
          .addNotification({ type: 'error', title: 'Cannot Open File', message: absPath });
      }
    },
    [onFileSelect],
  );

  // 页内内容搜索：标题栏「搜索」按钮开合 CodeMirror 查找面板（Ctrl+F 由 searchKeymap 承担）
  const handleOpenSearch = useCallback(() => {
    const view = editorViewRef.current;
    if (!view) return;
    if (searchPanelOpen(view.state)) closeSearchPanel(view);
    else openSearchPanel(view);
  }, [editorViewRef]);

  // 复制选中文本：单一真值是当前 selection（不再为它另存一份文本 state ——
  // 那会与 selectionLines 构成同一事实的双表示）。
  // 剪贴板写入复用唯一入口 useCopyToClipboard（Tauri 插件优先免权限提示）。
  const copyToClipboard = useCopyToClipboard();
  const handleCopySelection = useCallback(() => {
    const view = editorViewRef.current;
    if (!view) return;
    const range = view.state.selection.main;
    if (range.empty) return;
    void copyToClipboard(view.state.sliceDoc(range.from, range.to));
  }, [editorViewRef, copyToClipboard]);

  const previewSwitch = usePreviewModeSwitch({ editorViewRef, setPreviewMode });

  return {
    handleInternalLinkClick,
    handleOpenSearch,
    handleCopySelection,
    ...previewSwitch,
  };
}

interface ViewCallbacksParams {
  onTogglePreview: () => void;
  onSetViewMode: (mode: PreviewMode) => void;
  onOpenInBrowser: () => void;
  onOpenInSystemBrowser: () => void;
  canOpenInBrowser: boolean;
  onOpenSearch: () => void;
  onInternalLinkClick: (absPath: string) => void;
}

/**
 * `FileEditorView` 的 `callbacks` prop（C1）。
 *
 * **必须 memo**：内联字面量会让 `FileEditorView` 的 `React.memo` 每次父级渲染都失效，
 * 编辑器视图随 toolbar / 保存状态等无关变化重渲。入参全部是稳定回调 → 引用稳定；
 * `canOpenInBrowser` 等影响渲染的原始值变化时才换引用。
 */
export function useFileEditorViewCallbacks({
  onTogglePreview,
  onSetViewMode,
  onOpenInBrowser,
  onOpenInSystemBrowser,
  canOpenInBrowser,
  onOpenSearch,
  onInternalLinkClick,
}: ViewCallbacksParams) {
  return useMemo(
    () => ({
      onTogglePreview,
      onSetViewMode,
      onOpenInBrowser,
      onOpenInSystemBrowser,
      canOpenInBrowser,
      onOpenSearch,
      onInternalLinkClick,
    }),
    [
      onTogglePreview,
      onSetViewMode,
      onOpenInBrowser,
      onOpenInSystemBrowser,
      canOpenInBrowser,
      onOpenSearch,
      onInternalLinkClick,
    ],
  );
}

interface PreviewSwitchParams {
  editorViewRef: RefObject<EditorView | null>;
  setPreviewMode: (mode: PreviewMode | ((m: PreviewMode) => PreviewMode)) => void;
}

/**
 * 预览 / 译文视图切换（C2）：预览与注释翻译消费 store **快照**，进入视图前先回写，
 * 避免看到最多一个防抖周期前的文本。回调身份稳定（`FileEditorView` 的 memo 依赖它）。
 */
export function usePreviewModeSwitch({ editorViewRef, setPreviewMode }: PreviewSwitchParams) {
  const afterFlush = useCallback(
    (change: () => void) => {
      const view = editorViewRef.current;
      if (!view) {
        change();
        return;
      }
      // 组字中只挂起；回写与「是否组字」都问同一个注册表（不拿裸视图再判一次）。
      flushEditorThen(view, change);
    },
    [editorViewRef],
  );

  const togglePreview = useCallback(() => {
    afterFlush(() => setPreviewMode((m) => (m === 'preview' ? 'source' : 'preview')));
  }, [afterFlush, setPreviewMode]);

  const setViewMode = useCallback(
    (mode: PreviewMode) => {
      afterFlush(() => setPreviewMode(mode));
    },
    [afterFlush, setPreviewMode],
  );

  return { togglePreview, setViewMode };
}
