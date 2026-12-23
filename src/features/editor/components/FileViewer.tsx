import React, { useEffect, useMemo } from 'react';
import { useShallow } from 'zustand/shallow';

import { FileCode } from '@/shared/components/icons';
import { useEditorContext } from '@/shared/contexts';
import { useAppContext } from '@/shared/contexts/AppContext';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useActiveCheckoutPath, useActiveWorkspaceKey } from '@/shared/store/workspaceStore';
import type { FileTab, Tab, FileTabData } from '@/shared/types';
import { isFileTab } from '@/shared/utils/fileTree';
import { requireTabWorkspaceSession } from '@/shared/utils/tabIdentity';

import { useFileActionsContext } from '../FileActionsContext';
import { editorStateCacheKey, pruneEditorStateCache } from '../utils/editorStateCache';

import FileEditor from './FileEditor';

/** Convert a unified Tab (file kind) to legacy FileTab for FileEditor */
function tabToFileTab(tab: Tab & { data: FileTabData }): FileTab {
  const session = requireTabWorkspaceSession(tab);
  return {
    id: tab.id,
    workspace: session,
    filePath: tab.data.filePath,
    fileName: tab.data.fileName,
    content: tab.data.content,
    isDirty: tab.data.isDirty,
    savedContent: tab.data.savedContent,
    contentRevision: tab.data.contentRevision,
    initialPreviewMode: tab.data.initialPreviewMode,
    isUntitled: tab.data.isUntitled,
    untitledName: tab.data.untitledName,
    readOnly: tab.data.readOnly,
    origin: tab.data.origin,
    virtualUri: tab.data.virtualUri,
    externalArchive: tab.data.externalArchive,
  };
}

/**
 * 文件编辑器容器：读取项目 tab 状态，为每个文件 tab 渲染 FileEditor，
 * 保持所有编辑器存活以便跨 tab 切换时恢复视图状态。
 */
function FileViewer() {
  const { config } = useAppContext();
  const activeProjectId = useProjectStore((state) => state.activeProjectId);
  const activeProject = useProjectStore((state) => state.activeProject);
  const effectiveWorktreePath = useActiveCheckoutPath();
  const { onFileSave: onSave } = useFileActionsContext();

  const theme = config.theme;
  const fontFamily = config.monoFontFamily ?? config.fontFamily ?? '';
  const fontSize = config.editorFontSize;

  // Composite tab key: 唯一派生点（激活态单源）
  const currentProjectId = activeProjectId ?? activeProject?.id ?? null;
  const tabKey = useActiveWorkspaceKey(currentProjectId);

  // Read project tabs from unified store
  const projectTabs = useEditorStore(
    useShallow((state) => {
      if (!tabKey) return null;
      return state.tabs[tabKey] ?? null;
    }),
  );

  // Read per-group activeTabId from EditorContext (correct in split mode)
  const { activeTabId: groupActiveTabId = null } = useEditorContext();

  // Collect all file tabs to render (keep editors alive across switches)
  const fileTabs = useMemo(() => {
    if (!projectTabs) return [];
    return projectTabs.tabs.filter(isFileTab) as (Tab & { data: FileTabData })[];
  }, [projectTabs]);

  // T4：每 tab 的 EditorState 缓存随 tab 关闭/切换项目清理（避免 Map 持有已关闭 tab）。
  useEffect(() => {
    const keep = new Set(fileTabs.map((tab) => editorStateCacheKey(tabKey ?? '', tab.id)));
    pruneEditorStateCache(keep);
  }, [fileTabs, tabKey]);

  if (fileTabs.length === 0) {
    return (
      <div className="flex flex-col h-full items-center justify-center text-text-secondary">
        <FileCode size={48} className="mb-3 opacity-30" />
        <p>No file open</p>
        <p className="text-xs mt-1 opacity-60">Select a file from the tree to start editing</p>
      </div>
    );
  }

  const projectPath = activeProject?.path ?? null;

  return (
    <div className="flex flex-col h-full">
      {fileTabs.map((tab) => {
        const fileTab = tabToFileTab(tab);
        const isActive = tab.id === groupActiveTabId;
        // T4：非活动 tab 不持有 EditorView（切走卸载、切回按 EditorState 缓存 + 视图快照恢复），
        // 常驻开销从 O(tabs) 降到 O(1)，也不再依赖 isActive 门挡后台扩展。
        if (!isActive) return null;
        return (
          <div key={tab.id} className="flex-1 flex flex-col min-h-0">
            <FileEditor
              tab={fileTab}
              tabKey={tabKey ?? ''}
              tabId={tab.id}
              externallyModified={tab.data.externallyModified ?? false}
              theme={theme}
              fontFamily={fontFamily}
              fontSize={fontSize}
              projectPath={projectPath}
              editorGitChangeHighlight={config.editorGitChangeHighlight}
              lspHierarchyGutter={config.lsp?.hierarchyGutter !== false}
              isActive={isActive}
              worktreePath={effectiveWorktreePath}
              onSave={onSave}
            />
          </div>
        );
      })}
    </div>
  );
}

export default React.memo(FileViewer);
