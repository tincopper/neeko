import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo } from 'react';

import { useLspDefinition } from '@/features/lsp';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import type { LspLocation } from '@/features/lsp/types';
import { useSymbolNavStore } from '@/features/symbol-nav/store/symbolNavStore';
import { useCodeMirrorBinding } from '@/shared/hooks/useResolvedShortcuts';
import type { FileTab } from '@/shared/types';
import { preloadLanguageExtension } from '@/shared/utils/codemirror';
import { jdtDisplayPath, tabLspDocumentUri } from '@/shared/utils/jdt';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { resolveLspDocumentUri as resolveEditorLspDocumentUri } from '../utils/lspDocumentUri';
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
 * 三态判据单点在 `utils/lspDocumentUri.ts`；`jdt:/` 展示身份无原始 URI 时不得伪造 `file://`。
 */
export function resolveLspDocumentUri(
  tab: { filePath: string; virtualUri?: string; content?: { path: string } },
  projectPath: string,
): string | null {
  return resolveEditorLspDocumentUri({
    projectPath,
    filePath: tab.filePath,
    virtualUri: tab.virtualUri ?? tabLspDocumentUri(tab),
  });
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
  const gotoSymbolCmKey = useCodeMirrorBinding('gotoSymbol');
  /* eslint-disable react-hooks/refs */
  const lspKeymap = useMemo(() => {
    if (!projectPath) return [];

    // 定义 / 引用共用：当前语言、文档 URI 与光标位置（0-based 行号 + 列）。
    const requestContext = (view: EditorView) => {
      const lid = lspLanguageIdRef.current;
      const uri = lspDocumentUri;
      if (!lid || !uri) return null;
      const pos = view.state.selection.main.head;
      const lineObj = view.state.doc.lineAt(pos);
      return { lid, uri, pos, line: lineObj.number - 1, character: pos - lineObj.from };
    };

    const runGotoDef = (view: EditorView): boolean => {
      const ctx = requestContext(view);
      if (!ctx) return false;

      // eslint-disable-next-line react-hooks/purity -- performance.now() in callback, not during render
      definition
        .goToDefinitionWithContent(ctx.lid, ctx.uri, ctx.line, ctx.character)
        .then((result) => {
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
      const ctx = requestContext(view);
      if (!ctx) return false;

      // Best-effort symbol name for the palette title
      const word = view.state.wordAt(ctx.pos);
      const symbolHint = word ? view.state.sliceDoc(word.from, word.to) : undefined;

      definition.findReferences(ctx.lid, ctx.uri, ctx.line, ctx.character).then((results) => {
        useSymbolNavStore.getState().openFindUsages({
          projectId: tab.workspace.projectId,
          languageId: ctx.lid,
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

    // Go to Symbol：跨文件 / 外部库符号名称搜索（workspace/symbol）。
    // 不依赖当前光标位置，只需当前项目 + 语言；目标统一走 editor 导航端口。
    const runGotoSymbol = (): boolean => {
      const lid = lspLanguageIdRef.current;
      if (!lid) return false;
      useSymbolNavStore.getState().openWorkspaceSymbols({
        projectId: tab.workspace.projectId,
        projectPath,
        languageId: lid,
        navigate: (location) =>
          navigateToLocation(location, projectPath, tabKey, tab.workspace.projectId, tab.filePath),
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
      gotoSymbolKey: gotoSymbolCmKey,
      gotoSymbol: runGotoSymbol,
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
    gotoSymbolCmKey,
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
