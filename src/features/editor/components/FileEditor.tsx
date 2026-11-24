import type { EditorView } from '@codemirror/view';
import React, { useMemo, useRef, useState } from 'react';

import { useRunActions } from '@/features/runner';
import ContextMenu from '@/shared/components/ContextMenu';
import { useRunPreflight } from '@/shared/contexts';
import type { AppTheme, FileTab } from '@/shared/types';
import { sourceIdentityOf } from '@/shared/utils/fileRef';

import { useBinaryImagePreview } from '../hooks/useBinaryImagePreview';
import { useDebugStopReveal } from '../hooks/useDebugStopReveal';
import { useEditorBreakpoints } from '../hooks/useEditorBreakpoints';
import { useEditorExtensions } from '../hooks/useEditorExtensions';
import { useEditorSave } from '../hooks/useEditorSave';
import { useEditorViewSnapshot } from '../hooks/useEditorViewSnapshot';
import { useFileEditorCallbacks } from '../hooks/useFileEditorCallbacks';
import { useFileEditorLsp } from '../hooks/useFileEditorLsp';
import { useFileEditorState } from '../hooks/useFileEditorState';
import { useGitChangeEditor } from '../hooks/useGitChangeEditor';
import { useNavigateGoal } from '../hooks/useNavigateGoal';
import { useUnifiedGutterExtension } from '../hooks/useUnifiedGutter';

import FileEditorFallback, { fileEditorFallbackKind } from './FileEditorFallback';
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
  /** 设置：编辑器 Git 变更高亮开关（AppConfig.editorGitChangeHighlight）。 */
  editorGitChangeHighlight?: boolean;
  /** 当前 worktree 路径（非主 worktree 时非空），透传 getFileDiff。 */
  worktreePath?: string | null;
  onSave: (content: string) => Promise<boolean>;
  onContentChange: (tabId: string, content: string) => void;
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
  worktreePath,
  onSave,
  onContentChange,
}: FileEditorProps) {
  // CodeMirror EditorView 引用 + 是否已恢复过位置
  const editorViewRef = useRef<EditorView | null>(null);
  /** Bumped when EditorView mounts so debug highlight can re-apply. */
  const [editorViewEpoch, setEditorViewEpoch] = useState(0);

  // DAP 断点 key = **规范源身份**（见 sourceIdentityOf）：同一份源码只有一种身份，
  // 因此「Cmd+Click 打开的 jdt 虚拟页」与「调试停点打开的 JDK 源码」是同一个 key
  // ——断点不会因跳转而消失。
  const absFilePath = useMemo(
    () => sourceIdentityOf(projectPath ?? '', tab.filePath),
    [projectPath, tab.filePath],
  );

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

  // LSP 装配簇（client / 导航 / jdt 链接晚绑定 / 交互态光标样式）收在专用 hook，
  // 与「文件挂载 + 断点 + 运行入口」的装配互不干扰。
  const { lspClientExt, lspKeymap, quickFixExt, cmdClickExt, linkHighlightExt, cmClassName } =
    useFileEditorLsp({
      tab,
      tabKey,
      projectPath,
      editorViewRef,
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
  useDebugStopReveal({
    absFilePath,
    editorViewRef,
    viewEpoch: editorViewEpoch,
  });

  const {
    handleEditorChange,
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
    onContentChange,
    onReloaded: resetEditorRestored,
  });

  const canEdit = !tab.readOnly && !tab.content.is_binary && tab.content.size <= 512 * 1024;

  // 可运行动作（TS 点击直跑 → Task Console；Rust/Go/Java 测试用例与 main 入口
  // 点击弹 Run/Debug 下拉菜单 → Run 走 Task Console / Debug 走 DAP 会话）
  const saveDirtyFiles = useRunPreflight();
  const { handleRun, menu, menuItems, openMenu, closeMenu } = useRunActions({
    projectId: tab.workspace.projectId,
    filePath: tab.filePath,
    projectPath,
    workspace: tab.workspace,
    saveDirtyFiles,
  });
  // 统一 gutter 单列：断点红点常驻 + 可运行 play 标记叠加（测试用例与 main 共用）。
  const bpGutterExt = useUnifiedGutterExtension({
    projectId: tab.workspace.projectId,
    absFilePath,
    fileName: tab.filePath,
    projectPath,
    enabled: canEdit,
    // onRun 仅 TS 用例触发（扩展内 targetLang==='ts' 才直跑），单一 handleRun 直接接管
    onRun: handleRun,
    onMenuRequest: openMenu,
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

  // 变更条列须位于 unified breakpoint gutter **左侧**（CM 按扩展注册顺序排 gutter）。
  // 两侧引用均稳定（enabled / canEdit 级变化），合并数组因此也稳定，不触发多余 reconfigure。
  const gutterExtWithChange = useMemo(
    () => (gitChangeExt.length === 0 ? bpGutterExt : [...gitChangeExt, ...bpGutterExt]),
    [gitChangeExt, bpGutterExt],
  );

  const { extensions, cmTheme } = useEditorExtensions({
    fontFamily,
    fontSize,
    langExtension,
    saveKeymap,
    viewStateExt,
    lspClientExt,
    lspKeymap,
    quickFixExt,
    cmdClickExt,
    linkHighlightExt,
    bpGutterExt: gutterExtWithChange,
    handleLnClick,
    handleLnHover,
    handleLnLeave,
  });

  const { handleInternalLinkClick, handleOpenSearch, handleCopySelection } = useFileEditorCallbacks(
    {
      editorViewRef,
    },
  );

  // 二进制（含本地图片预览）/ 超大文件 → 只读兜底视图（分支判定见 fileEditorFallbackKind）。
  const fallbackKind = fileEditorFallbackKind(tab, isBinaryImage);
  if (fallbackKind) {
    return <FileEditorFallback kind={fallbackKind} tab={tab} projectPath={projectPath} />;
  }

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
        basePath={basePath}
        canEdit={canEdit}
        editorViewRef={editorViewRef}
        extensions={extensions}
        cmTheme={cmTheme}
        cmClassName={cmClassName}
        onEditorChange={handleEditorChange}
        onCreateEditor={handleCreateEditor}
        onKeepEdits={handleKeepEdits}
        onReload={handleReload}
        callbacks={{
          onTogglePreview: () => setPreviewMode((m) => (m === 'preview' ? 'source' : 'preview')),
          onSetViewMode: setPreviewMode,
          onOpenInBrowser: handleOpenInBrowser,
          onOpenInSystemBrowser: handleOpenInSystemBrowser,
          canOpenInBrowser,
          onOpenSearch: handleOpenSearch,
          onInternalLinkClick: handleInternalLinkClick,
        }}
        toolbarPos={toolbarPos}
        onToolbarAction={handleEditorAction}
        onToolbarClose={handleCloseToolbar}
        pendingAgentName={pending !== null ? 'Agent' : null}
        onCreateAgentTab={handleCreateTab}
        onCopySelection={handleCopySelection}
      />

      {/* Run/Debug 下拉菜单（Rust/Go/Java 用例与 main 入口共用；选择后/Esc/外点关闭） */}
      {menu && (
        <ContextMenu position={{ x: menu.x, y: menu.y }} items={menuItems} onClose={closeMenu} />
      )}
    </>
  );
}

export default React.memo(FileEditor);
