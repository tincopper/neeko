import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo } from 'react';

import { useLspDefinition } from '@/features/lsp';
import { toFileUri } from '@/features/lsp/api/languageMap';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import type { LspLocation } from '@/features/lsp/types';
import { useSymbolNavStore } from '@/features/symbol-nav/store/symbolNavStore';
import { useCodeMirrorBinding } from '@/shared/hooks/useResolvedShortcuts';
import type { FileTab } from '@/shared/types';
import { preloadLanguageExtension } from '@/shared/utils/codemirror';
import { isJdtDisplayPath, jdtDisplayPath, tabLspDocumentUri } from '@/shared/utils/jdt';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { navigateToLspLocation } from '../utils/navigateToLspLocation';

import { buildLspKeymap } from './lspKeymapAssembly';
import { useCmdClickGoToDefinition } from './useCmdClickGoToDefinition';
import { useLspHierarchyNavigation } from './useLspHierarchyNavigation';

interface UseLspNavigationParams {
  projectPath: string | null;
  tabKey: string;
  tab: FileTab;
  lspLanguageIdRef: React.MutableRefObject<string | null>;
  editorViewRef: React.MutableRefObject<EditorView | null>;
}

/**
 * 编辑器 tab 的 LSP 文档 uri；无法确定返回 null（调用方跳过该 LSP 功能）。
 *
 * 三态来源：tab 自带的原始 `jdt://…?<query>` → 派生的 jdt 文档 uri → 常规文件 uri。
 * **守卫**：`jdt:/…` 展示身份（如调试停点打开的 JDK 源码 —— 只有解压缓存内容、
 * 没有原始 uri）不存在对应 jdtls 文档，必须返回 null，不得退回 `file://jdt:/…`
 * 这种 jdtls 认不出的伪造 uri。
 */
export function resolveLspDocumentUri(
  tab: { filePath: string; virtualUri?: string; content?: { path: string } },
  projectPath: string,
): string | null {
  if (tab.virtualUri) return tab.virtualUri;
  const derived = tabLspDocumentUri(tab);
  if (derived) return derived;
  if (isJdtDisplayPath(tab.filePath)) return null;
  return projectPath ? toFileUri(projectPath, tab.filePath) : null;
}

export function useLspNavigation({
  projectPath,
  tabKey,
  tab,
  lspLanguageIdRef,
  editorViewRef,
}: UseLspNavigationParams) {
  // LSP go-to-definition / find-references — keep custom handlers for cross-file navigation
  const definition = useLspDefinition(projectPath);

  // Navigation helper for go-to-definition (+ IDEA-style history)
  const navigateToLocation = useCallback(
    async (
      location: LspLocation,
      projPath: string,
      tKey: string,
      projId: ProjectId,
      currentFilePath: string,
      preloadedContent?: string | null,
    ) => {
      await navigateToLspLocation({
        location,
        projectPath: projPath,
        tabKey: tKey,
        projectId: projId,
        currentFilePath,
        preloadedContent,
        languageId: lspLanguageIdRef.current ?? '',
        editorViewRef,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs are stable; parity with original []
    [],
  );

  // LSP keybindings — chords from shortcut registry（定义/引用/结构/层级）。
  // 身份稳定（配置纯净不变量）：keymap 进入 CodeMirror extensions，身份一变宿主就 reconfigure
  // 重建整个扩展世界（lint 等惰性扩展被丢掉）——依赖只能是稳定标量，`tab` 对象不得进入。
  // `Prec.high`：`Ctrl+U`（跳超方法）必须压过 `defaultKeymap` 的 `Mod-u`（undoSelection）。
  const lspDocumentUri = projectPath ? resolveLspDocumentUri(tab, projectPath) : null;

  // 外部根快照预热（fire-and-forget）：挂载该语言文档时拉一次，跳转分类无需再等 IPC；
  // ensure 永不抛出（失败返回 null），不阻塞任何编辑行为。
  useEffect(() => {
    const lid = lspLanguageIdRef.current;
    if (projectPath && lspDocumentUri && lid) {
      void useExternalRootsStore.getState().ensure(projectPath, lid);
    }
  }, [projectPath, lspDocumentUri, lspLanguageIdRef]);
  const hierarchyBindings = useLspHierarchyNavigation({
    projectPath,
    tabKey,
    tab,
    lspDocumentUri,
    lspLanguageIdRef,
    editorViewRef,
    navigateToLocation,
  });
  const gotoDefCmKey = useCodeMirrorBinding('gotoDefinition');
  const gotoDefAltCmKey = useCodeMirrorBinding('gotoDefinitionAlt');
  const findRefsCmKey = useCodeMirrorBinding('findReferences');
  const findRefsAltCmKey = useCodeMirrorBinding('findReferencesAlt');
  const fileStructureCmKey = useCodeMirrorBinding('fileStructure');
  /* eslint-disable react-hooks/refs */
  const lspKeymap = useMemo(() => {
    if (!projectPath) return [];
    const runGotoDef = (view: EditorView): boolean => {
      const lid = lspLanguageIdRef.current;
      if (!lid) return false;

      const pos = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(pos);
      const line = lineObj.number - 1;
      const character = pos - lineObj.from;
      const uri = lspDocumentUri;
      if (!uri) return false;

      // eslint-disable-next-line react-hooks/purity -- performance.now() in callback, not during render
      definition.goToDefinitionWithContent(lid, uri, line, character).then((result) => {
        if (!result) return;
        preloadLanguageExtension(jdtDisplayPath(result.location.uri));
        navigateToLocation(
          result.location,
          projectPath,
          tabKey,
          tab.workspace.projectId,
          tab.filePath,
          result.fileContent,
        );
      });

      return true;
    };

    const runFindRefs = (view: EditorView): boolean => {
      const lid = lspLanguageIdRef.current;
      if (!lid) return false;

      const pos = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(pos);
      const line = lineObj.number - 1;
      const character = pos - lineObj.from;
      const uri = lspDocumentUri;
      if (!uri) return false;

      // Best-effort symbol name for the palette title
      const word = view.state.wordAt(pos);
      const symbolHint = word ? view.state.sliceDoc(word.from, word.to) : undefined;

      definition.findReferences(lid, uri, line, character).then((results) => {
        useSymbolNavStore.getState().openFindUsages({
          projectId: tab.workspace.projectId,
          languageId: lid,
          locations: results,
          symbolHint,
          // 跳转端口：外部 / jdt 目标由 editor 域的 navigateToLocation 统一打开
          //（只读 + origin + preauth 兜底读）；项目内目标仍走 openProjectFile。
          navigate: (location) =>
            navigateToLocation(
              location,
              projectPath,
              tabKey,
              tab.workspace.projectId,
              tab.filePath,
            ),
        });
      });

      return true;
    };

    const runFileStructure = (): boolean => {
      const lid = lspLanguageIdRef.current;
      const uri = lspDocumentUri;
      if (!lid || !projectPath || !uri) return false;
      useSymbolNavStore.getState().openStructure({
        projectId: tab.workspace.projectId,
        projectPath,
        languageId: lid,
        uri,
        filePath: tab.filePath,
      });
      return true;
    };

    return buildLspKeymap({
      gotoDefinitionKeys: [gotoDefCmKey, gotoDefAltCmKey],
      gotoDefinition: runGotoDef,
      findReferencesKeys: [findRefsCmKey, findRefsAltCmKey],
      findReferences: runFindRefs,
      fileStructureKey: fileStructureCmKey,
      fileStructure: runFileStructure,
      extraBindings: hierarchyBindings,
    });
  }, [
    projectPath,
    lspDocumentUri,
    hierarchyBindings,
    tab.workspace.projectId,
    tab.filePath,
    tabKey,
    definition,
    navigateToLocation,
    gotoDefCmKey,
    gotoDefAltCmKey,
    findRefsCmKey,
    findRefsAltCmKey,
    fileStructureCmKey,
    lspLanguageIdRef,
  ]);
  /* eslint-enable react-hooks/refs */

  // Cmd+Click / Ctrl+Click — go to definition, clearing link highlight first.
  // Bound as a CodeMirror domEventHandlers extension (view-lifetime binding).
  // 只传显式标量（uri/projectId/filePath），与 keymap 同源、身份稳定。
  const cmdClickExt = useCmdClickGoToDefinition({
    projectPath,
    tabKey,
    lspDocumentUri,
    projectId: tab.workspace.projectId,
    filePath: tab.filePath,
    lspLanguageIdRef,
    goToDefinition: definition.goToDefinitionWithContent,
    findReferences: definition.findReferences,
    navigateToLocation,
  });

  return { lspKeymap, cmdClickExt, navigateToLocation };
}
