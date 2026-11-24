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

// 运行渲染能力（断点 gutter / 当前行高亮）—— CodeMirror 渲染扩展，属 editor 概念（§10.2）
export {
  setBreakpointsEffect,
  setHoverLineEffect,
  toggleBreakpointAt,
  setBreakpointHoverLine,
  clearBreakpointHoverLine,
  useBreakpointGutter,
} from './hooks/useBreakpointGutter';
export {
  breakpointContribution,
  breakpointContributionExtensions,
} from './gutter/breakpointContribution';
export { resolveDebugHighlightLine } from './stopMatch';
export { applyDebugCurrentLine } from './hooks/useBreakpointGutter';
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
