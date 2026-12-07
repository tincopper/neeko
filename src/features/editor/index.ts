// Components
export { default as CloseConfirmDialog } from './components/CloseConfirmDialog';
export { default as TerminalCloseConfirmDialog } from './components/TerminalCloseConfirmDialog';
export { default as SessionDeleteConfirmDialog } from './components/SessionDeleteConfirmDialog';
export { default as FileViewer } from './components/FileViewer';
export { default as HtmlPreview } from './components/HtmlPreview';
export { default as InlineHtmlPreview } from './components/InlineHtmlPreview';
export { default as EditorGroupLayout } from './components/EditorGroupLayout';
export { default as EditorGroupPane } from './components/EditorGroupPane';
export { default as TabBar } from './components/TabBar';
export { default as TabItem } from './components/TabItem';

// Hooks
export { useFileView } from './hooks/useFileView';
export { useFileTabRefresh } from './hooks/useFileTabRefresh';
export { useTabManagement } from './hooks/useTabManagement';
export { useEditorGroupLayout } from './hooks/useEditorGroupLayout';
export type { EditorGroupLayoutResult } from './hooks/useEditorGroupLayout';
export { useSplitLayout, clampRatio, countPanes, updateSplitRatio } from '@/shared/hooks';

// 断点的 CM 层（fields / effects / 行号点击）**不是公开能力**：全仓无 feature 外消费者，
// 且门面规范（`src/AGENTS.md` 第 4 条）明确禁止把内部工具函数纳入 re-export。
// 需要时按路径直导（`hooks/useBreakpointGutter`）。
export { resolveDebugHighlightLine } from './stopMatch';
export { useCurrentLineHighlight } from './hooks/useCurrentLineHighlight';
export { useDebugStopReveal } from './hooks/useDebugStopReveal';

// Navigation history (IDEA-like Back / Forward)

// Types
export type {
  TabKind,
  TerminalTabData,
  FileTabData,
  DiffTabData,
  HtmlPreviewTabData,
  TabData,
  Tab,
  ProjectTabs,
  EditorGroupId,
  EditorGroupState,
  EditorSplitLayout,
  PaneId,
  PaneDirection,
  SplitPathStep,
  PaneNode,
  SplitState,
} from './types';
export { createDefaultEditorLayout, findGroupIdForTab, oppositeGroup } from './types';

// Context
export { EditorProvider, useEditorContext } from '@/shared/contexts';
export type { EditorContextValue } from '@/shared/contexts';
export { FileActionsProvider, useFileActionsContext } from './FileActionsContext';
export type { FileActionsContextValue } from './FileActionsContext';
export { prepareWorkspaceForRun, saveDirtyFilesForWorkspace } from './store/saveDirtyFiles';
export type { SaveDirtyFilesResult } from './store/saveDirtyFiles';
