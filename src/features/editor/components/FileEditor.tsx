import type { EditorView } from '@codemirror/view';
import React, { useRef, useState } from 'react';

import type { AppTheme, FileTab } from '@/shared/types';
import { sourceIdentityOf } from '@/shared/utils/fileRef';

import { useBinaryImagePreview } from '../hooks/useBinaryImagePreview';
import { useDebugStopReveal } from '../hooks/useDebugStopReveal';
import { useEditorBreakpoints } from '../hooks/useEditorBreakpoints';
import { useEditorExtensions } from '../hooks/useEditorExtensions';
import { useEditorSave } from '../hooks/useEditorSave';
import { useEditorViewSnapshot } from '../hooks/useEditorViewSnapshot';
import {
  useFileEditorCallbacks,
  useFileEditorViewCallbacks,
} from '../hooks/useFileEditorCallbacks';
import { useFileEditorDocument } from '../hooks/useFileEditorDocument';
import { useFileEditorHierarchy } from '../hooks/useFileEditorHierarchy';
import { useFileEditorLsp } from '../hooks/useFileEditorLsp';
import { useFileEditorRunActions } from '../hooks/useFileEditorRunActions';
import { useFileEditorState } from '../hooks/useFileEditorState';
import { useGitChangeEditor } from '../hooks/useGitChangeEditor';
import { useNavigateGoal } from '../hooks/useNavigateGoal';
import { useUnifiedGutterExtension } from '../hooks/useUnifiedGutter';

import FileEditorFallback, { fileEditorFallbackKind } from './FileEditorFallback';
import FileEditorRunMenu from './FileEditorRunMenu';
import FileEditorView from './FileEditorView';

interface FileEditorProps {
  tab: FileTab;
  tabKey: string;
  tabId: string;
  externallyModified: boolean;
  theme: AppTheme;
  fontFamily: string;
  fontSize: number;
  projectPath: string | null;
  /** 设置：Git 变更高亮 / gutter 层级标识开关（AppConfig.*，默认开）。 */
  editorGitChangeHighlight?: boolean;
  lspHierarchyGutter?: boolean;
  /** 本 tab 是否为活动 tab（`FileViewer` 的 `display:none` 同一判据）。 */
  isActive?: boolean;
  /** 当前 worktree 路径（非主 worktree 时非空），透传 getFileDiff。 */
  worktreePath?: string | null;
  onSave: (content: string) => Promise<boolean>;
}

/**
 * 单文件编辑器组装层：组合编辑器状态 / 断点 / LSP / 快照 / 保存 hooks，
 * 组装 CodeMirror extensions 并把渲染职责委托给 FileEditorView
 * （binary / 超大 / preview / source 分支在视图层）。
 */
function FileEditor({
  tab,
  tabKey,
  tabId,
  externallyModified,
  theme,
  fontFamily,
  fontSize,
  projectPath,
  editorGitChangeHighlight = true,
  lspHierarchyGutter = true,
  isActive = true,
  worktreePath,
  onSave,
}: FileEditorProps) {
  // CodeMirror EditorView 引用 + 是否已恢复过位置
  const editorViewRef = useRef<EditorView | null>(null);
  /** Bumped when EditorView mounts so debug highlight can re-apply. */
  const [editorViewEpoch, setEditorViewEpoch] = useState(0);

  // DAP 断点 key = **规范源身份**（`sourceIdentityOf`）：jdt 虚拟页与调试停点打开的
  // JDK 源码是同一个 key —— 断点不会因跳转而消失。O(path)，不做 useMemo（记录取舍）。
  const absFilePath = sourceIdentityOf(projectPath ?? '', tab.filePath);

  const {
    previewMode,
    setPreviewMode,
    setIsSaving,
    langExtension,
    setSelectionLines,
    toolbarPos,
    setToolbarPos,
    isMd,
    isHtml,
    isSvg,
    isJson,
    currentContent,
    basePath,
    pending,
    handleCloseToolbar,
    handleEditorAction,
    handleCreateTab,
  } = useFileEditorState({ tab, projectPath });

  // 二进制图片仅本地项目可预览（asset 协议无法访问 SSH/WSL 远程文件）——环境查询收在 hook 内
  const isBinaryImage = useBinaryImagePreview(tab);

  const { bpSyncEffect, lastSyncedBpKeyRef, handleLnClick, handleLnHover, handleLnLeave } =
    useEditorBreakpoints({
      projectId: tab.workspace.projectId,
      absFilePath,
      editorViewRef,
      editorViewEpoch,
    });

  // LSP 装配簇（client / 导航 / jdt 链接 / 交互态光标样式）收在专用 hook。
  const canEdit = !tab.readOnly && !tab.content.is_binary && tab.content.size <= 512 * 1024;
  const lsp = useFileEditorLsp({ tab, tabKey, projectPath, editorViewRef });

  // 层级 lens（R6/P2）在组合根接线：装配细节在 useFileEditorHierarchy，装配函数
  // （useUnifiedGutter）只认「额外贡献 / 扩展」，不认识任何具体贡献。
  const hierarchy = useFileEditorHierarchy({
    tab,
    tabId,
    tabKey,
    projectPath,
    isActive,
    enabled: canEdit,
    settingOn: lspHierarchyGutter,
    editorViewRef,
    lsp,
  });

  // 用户意图导航目标兑现器：与 useDebugStopReveal 相邻装配，共用同一 editorViewRef /
  // editorViewEpoch。挂载消费（consumeOnViewCreate）注入 useEditorViewSnapshot，
  // 订阅 / 视图重建重放路径在本 hook 内自持。
  const { consumeOnViewCreate } = useNavigateGoal({
    tabKey,
    tabId,
    editorViewRef,
    viewEpoch: editorViewEpoch,
  });

  const { handleCreateEditor, viewStateExt, resetEditorRestored } = useEditorViewSnapshot({
    tabKey,
    tabId,
    tab,
    absFilePath,
    bpSyncEffect,
    lastSyncedBpKeyRef,
    setSelectionLines,
    setToolbarPos,
    editorViewRef,
    setEditorViewEpoch,
    consumeOnViewCreate,
  });

  // 调试停点跟随：从停点 `location` 派生（幂等重放 + 用户接管 + 结束时释放光标）。
  // 与黄线同一匹配判定，但职责不同 —— 黄线是幂等装饰，光标是带接管语义的动作。
  useDebugStopReveal({ absFilePath, editorViewRef, viewEpoch: editorViewEpoch });

  const {
    handleReload,
    handleKeepEdits,
    saveKeymap,
    canOpenInBrowser,
    handleOpenInBrowser,
    handleOpenInSystemBrowser,
  } = useEditorSave({
    tab,
    tabKey,
    tabId,
    projectPath,
    setIsSaving,
    onSave,
    editorViewRef,
    onReloaded: resetEditorRestored,
  });

  const { handleRun, menu, menuItems, openMenu, closeMenu } = useFileEditorRunActions({
    tab,
    projectPath,
  });
  // 统一 gutter 单列：断点常驻 + 可运行 play 标记 + 额外贡献（层级 lane；门控关闭时为空）。
  const bpGutterExt = useUnifiedGutterExtension({
    projectId: tab.workspace.projectId,
    absFilePath,
    fileName: tab.filePath,
    projectPath,
    enabled: canEdit,
    // onRun 仅 TS 用例触发（扩展内 targetLang==='ts' 才直跑），单一 handleRun 直接接管
    onRun: handleRun,
    onMenuRequest: openMenu,
    extraContributions: hierarchy.extraContributions,
    extraExtensions: hierarchy.extraExtensions,
  });

  // Git 行级变更高亮（旁路扩展）：数据只走 StateField effect；扩展数组仅依赖 enabled。
  // projectRoot=projectPath：绝对 tab.filePath 剥根 + file-changed 身份匹配（get_file_diff 拒绝绝对路径）。
  const gitChangeExt = useGitChangeEditor({
    enabled: editorGitChangeHighlight,
    projectId: tab.workspace.projectId,
    filePath: tab.filePath,
    projectRoot: projectPath,
    worktreePath,
    editorViewRef,
    editorViewEpoch,
  });

  // C2：非受控文档同步 —— 按键只在首次变脏时翻标记，空闲 / 卸载 / 保存前回写快照。
  const {
    initialValue: editorValue,
    docSyncExt,
    indentUnit,
  } = useFileEditorDocument({
    tab,
    tabKey,
    tabId,
    editorViewRef,
    viewEpoch: editorViewEpoch,
  });

  const { extensions, cmTheme } = useEditorExtensions({
    fontFamily,
    fontSize,
    langExtension,
    saveKeymap,
    viewStateExt,
    lspClientExt: lsp.lspClientExt,
    lspKeymap: lsp.lspKeymap,
    quickFixExt: lsp.quickFixExt,
    cmdClickExt: lsp.cmdClickExt,
    linkHighlightExt: lsp.linkHighlightExt,
    bpGutterExt,
    gitChangeExt,
    docSyncExt,
    indentUnit,
    handleLnClick,
    handleLnHover,
    handleLnLeave,
  });

  // C1：callbacks 必须稳定，否则 FileEditorView 的 memo 永久失效。
  const {
    handleInternalLinkClick,
    handleOpenSearch,
    handleCopySelection,
    togglePreview,
    setViewMode,
  } = useFileEditorCallbacks({ editorViewRef, setPreviewMode });
  const viewCallbacks = useFileEditorViewCallbacks({
    onTogglePreview: togglePreview,
    onSetViewMode: setViewMode,
    onOpenInBrowser: handleOpenInBrowser,
    onOpenInSystemBrowser: handleOpenInSystemBrowser,
    canOpenInBrowser,
    onOpenSearch: handleOpenSearch,
    onInternalLinkClick: handleInternalLinkClick,
  });

  // 二进制（含本地图片预览）/ 超大文件 → 只读兜底视图（分支判定见 fileEditorFallbackKind）。
  const fallbackKind = fileEditorFallbackKind(tab, isBinaryImage);
  if (fallbackKind)
    return <FileEditorFallback kind={fallbackKind} tab={tab} projectPath={projectPath} />;

  return (
    <>
      <FileEditorView
        tab={tab}
        tabKey={tabKey}
        tabId={tabId}
        projectPath={projectPath}
        theme={theme}
        externallyModified={externallyModified}
        previewMode={previewMode}
        isMd={isMd}
        isHtml={isHtml}
        isSvg={isSvg}
        isJson={isJson}
        currentContent={currentContent}
        editorValue={editorValue}
        basePath={basePath}
        canEdit={canEdit}
        editorViewRef={editorViewRef}
        extensions={extensions}
        cmTheme={cmTheme}
        cmClassName={lsp.cmClassName}
        onCreateEditor={handleCreateEditor}
        onKeepEdits={handleKeepEdits}
        onReload={handleReload}
        callbacks={viewCallbacks}
        toolbarPos={toolbarPos}
        onToolbarAction={handleEditorAction}
        onToolbarClose={handleCloseToolbar}
        pendingAgentName={pending !== null ? 'Agent' : null}
        onCreateAgentTab={handleCreateTab}
        onCopySelection={handleCopySelection}
      />
      {/* Run/Debug 下拉菜单（用例与 main 入口共用；选择后/Esc/外点关闭） */}
      <FileEditorRunMenu menu={menu} items={menuItems} onClose={closeMenu} />
    </>
  );
}

export default React.memo(FileEditor);
