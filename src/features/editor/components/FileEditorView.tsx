import type { EditorView } from '@codemirror/view';
import CodeMirror, { type ReactCodeMirrorProps } from '@uiw/react-codemirror';
import React, { useCallback, useMemo, useRef } from 'react';

import type { AppTheme, FileTab } from '@/shared/types';
import { MarkdownPreview } from '@/ui';

import { isTranslatableCommentFile } from '../comment/isTranslatableCommentFile';
import type { SelectionAiPanelBinding } from '../hooks/useSelectionAiController';
import { isTranslatableFile } from '../translation/useDocumentTranslation';
import type { PreviewMode } from '../types';

import EditorHeader from './EditorHeader';
import ExternallyModifiedDialog from './ExternallyModifiedDialog';
import InlineHtmlPreview from './InlineHtmlPreview';
import JsonPreview from './JsonPreview';
import MarkdownScrollContainer from './MarkdownScrollContainer';
import SelectionToolbar from './SelectionToolbar';
import SvgPreview from './SvgPreview';
import TranslationView from './TranslationView';

/** EditorHeader 上层的动作回调集（由 FileEditor 的 hooks 提供）。 */
export interface FileEditorViewCallbacks {
  onTogglePreview: () => void;
  /** 译文视图三段式切换（仅可翻译文件使用） */
  onSetViewMode: (mode: PreviewMode) => void;
  onOpenInBrowser: () => void;
  onOpenInSystemBrowser: () => void;
  canOpenInBrowser: boolean;
  onOpenSearch: () => void;
  /** Markdown/HTML 预览内链点击。 */
  onInternalLinkClick: (absPath: string) => void;
}

interface FileEditorViewProps {
  tab: FileTab;
  tabKey: string;
  tabId: string;
  projectPath: string | null;
  theme: AppTheme;
  externallyModified: boolean;
  /** hooks 组装产物 */
  previewMode: PreviewMode;
  isMd: boolean;
  isHtml: boolean;
  isSvg: boolean;
  isJson: boolean;
  /** store 回写快照：预览 / 翻译视图消费（最多滞后一个防抖周期）。 */
  currentContent: string;
  /** 非受控 CodeMirror 的初始文本（C2）：之后只由外部写入 dispatch 替换。 */
  editorValue: string;
  /** 跨 tab 切换重建时的序列化 EditorState（含 undo 历史，T4）；无缓存为 undefined。 */
  initialState?: ReactCodeMirrorProps['initialState'];
  basePath: string | undefined;
  canEdit: boolean;
  /** 本 tab 是否为活动 tab（下传预览容器，变可见时补一次挂起的滚动恢复）。 */
  isActive: boolean;
  /** 注释翻译入口需要它取 syntaxTree；与 CodeMirror 实例同一引用源。 */
  editorViewRef: React.MutableRefObject<EditorView | null>;
  extensions: unknown[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM Extension 型从 hooks 推断，避免跨包类型依赖
  cmTheme: any;
  cmClassName: string;
  /** CodeMirror 视图创建回调（快照 / 断点 / doc sync 的挂载点） */
  onCreateEditor: (view: EditorView) => void;
  /** 外部修改对话框回调 */
  onKeepEdits: () => void;
  onReload: () => void;
  callbacks: FileEditorViewCallbacks;
  /** SelectionToolbar：胶囊 ⇄ 面板。几何 + 复制回调由视图追加，其余由控制器绑定。 */
  toolbarPos: { top: number; left: number } | null;
  selectionAi: SelectionAiPanelBinding;
  /** 复制选中文本（SelectionToolbar 的剪贴板动作，宿主注入）。 */
  onCopySelection: () => void;
}

/**
 * FileEditor 的纯渲染视图：EditorHeader + 主体三分支（preview / source）+
 * SelectionToolbar。无业务逻辑，全部状态与回调由 FileEditor 的 hooks 注入——
 * 渲染分支（binary/超大/preview/source）的新增改动落在正确的一层。
 */
function FileEditorView({
  tab,
  tabKey,
  tabId,
  projectPath,
  theme,
  externallyModified,
  previewMode,
  isMd,
  isHtml,
  isSvg,
  isJson,
  currentContent,
  editorValue,
  initialState,
  basePath,
  canEdit,
  isActive,
  editorViewRef,
  extensions,
  cmTheme,
  cmClassName,
  onCreateEditor,
  onKeepEdits,
  onReload,
  callbacks,
  toolbarPos,
  selectionAi,
  onCopySelection,
}: FileEditorViewProps) {
  const showPreview = (isMd || isHtml || isSvg || isJson) && previewMode === 'preview';
  const translatable = isTranslatableFile(tab.filePath);
  const showTranslate = previewMode === 'translate' && translatable;
  const canTranslateSelection = canEdit && !showPreview && isTranslatableCommentFile(tab.filePath);

  /**
   * 注释翻译入口的位置信息（`null` = 不显示按钮）。
   *
   * **必须 useMemo**：内联对象会让 `EditorHeader` 的 `React.memo` 永久失效 ——
   * props 引用每次渲染都不同，memo 退化成普通组件。
   *
   * `content` 有意**不进这个对象**：它随每次按键变化，放进来就抵消了 memo 的作用。
   * 内容变化时 header 本就需要重渲一次（入口据此判断译文是否过期），这是合理成本；
   * 但「因为别的原因重渲」不该连带触发它。
   */
  const commentTranslation = useMemo(
    () =>
      canEdit && !showPreview
        ? {
            projectId: tab.workspace.projectId,
            editorViewRef,
            content: currentContent,
          }
        : null,
    [canEdit, showPreview, tab.workspace.projectId, editorViewRef, currentContent],
  );

  /**
   * 收起 / 关闭选区 AI 后把焦点还给编辑器（设计 §6）—— 面板卸载时浏览器会把焦点丢到
   * body，用户下一键就落空。视图层持有 EditorView，所以这条接线归这里。
   */
  const handleRequestEditorFocus = useCallback(
    () => editorViewRef.current?.focus(),
    [editorViewRef],
  );

  /** 编辑器主体区（「岛」）：选区浮层碰撞检测的边界——不得压上状态栏/相邻面板。 */
  const editorContainerRef = useRef<HTMLDivElement>(null);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* 外部文件修改 Modal */}
      {externallyModified && (
        <ExternallyModifiedDialog
          fileName={tab.fileName}
          onKeepEdits={onKeepEdits}
          onReload={onReload}
        />
      )}

      <EditorHeader
        filePath={tab.filePath}
        projectPath={projectPath}
        origin={tab.origin}
        isDirty={tab.isDirty}
        isMd={isMd}
        isHtml={isHtml}
        isSvg={isSvg}
        isJson={isJson}
        previewMode={previewMode}
        onTogglePreview={callbacks.onTogglePreview}
        translatable={translatable}
        onViewModeChange={callbacks.onSetViewMode}
        onOpenInBrowser={callbacks.onOpenInBrowser}
        onOpenInSystemBrowser={callbacks.onOpenInSystemBrowser}
        canOpenInBrowser={callbacks.canOpenInBrowser}
        onSearch={showPreview ? undefined : callbacks.onOpenSearch}
        commentTranslation={commentTranslation}
      />

      <div ref={editorContainerRef} className="flex-1 min-h-0 overflow-hidden">
        {showTranslate ? (
          <TranslationView
            filePath={tab.filePath}
            content={currentContent}
            projectId={tab.workspace.projectId}
            enabled
          />
        ) : showPreview ? (
          isMd ? (
            <MarkdownScrollContainer
              tabKey={tabKey}
              tabId={tabId}
              content={currentContent}
              active={isActive}
            >
              <MarkdownPreview
                content={currentContent}
                theme={theme}
                basePath={basePath}
                onInternalLinkClick={callbacks.onInternalLinkClick}
              />
            </MarkdownScrollContainer>
          ) : isSvg ? (
            <SvgPreview
              tabKey={tabKey}
              tabId={tabId}
              content={currentContent}
              fileName={tab.fileName}
              active={isActive}
            />
          ) : isJson ? (
            <JsonPreview
              tabKey={tabKey}
              tabId={tabId}
              content={currentContent}
              fileName={tab.fileName}
              active={isActive}
            />
          ) : (
            <InlineHtmlPreview
              tabKey={tabKey}
              tabId={tabId}
              content={currentContent}
              basePath={basePath}
              fileName={tab.fileName}
              active={isActive}
            />
          )
        ) : (
          <CodeMirror
            // C2：非受控 —— value 只在首次挂载生效；之后的文档变化一律走 EditorView dispatch
            // （键盘输入 + 外部写入），不再每键把整份文档序列化回 React。
            value={editorValue}
            initialState={initialState}
            height="100%"
            extensions={extensions as never}
            onCreateEditor={onCreateEditor}
            editable={true}
            readOnly={!canEdit}
            theme={cmTheme}
            basicSetup={false}
            className={cmClassName}
          />
        )}
      </div>

      <SelectionToolbar
        visible={toolbarPos !== null && !showPreview && !externallyModified}
        top={toolbarPos?.top ?? 0}
        left={toolbarPos?.left ?? 0}
        containerRef={editorContainerRef}
        onCopySelection={onCopySelection}
        {...selectionAi}
        canTranslateSelection={canTranslateSelection}
        onRequestEditorFocus={handleRequestEditorFocus}
      />
    </div>
  );
}

export default React.memo(FileEditorView);
