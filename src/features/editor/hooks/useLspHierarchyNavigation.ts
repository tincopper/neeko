/**
 * 编辑器里的「接口 ↔ 实现」导航装配：两条键位 + 三态分流 + 候选列表接线。
 *
 * 与 `useLspNavigation`（定义跳转 / 引用）并列而不是塞进它：那个 hook 已到文件规模
 * ratchet 的上限，且这里是**另一条语义**（层级关系）。职责：
 *
 * - 查询：委托 `useLspImplementation`（lsp 域，只产纯数据）；
 * - 分流：`dispatchHierarchyResult`（0 静默 / 1 直跳 / N 开列表）；
 * - 跳转：一律走调用方注入的 `navigateToLocation`（`NavigateGoal` 目标状态，
 *   不新建导航通道；项目外 / `jdt://` 目标由它的 preauth 路径负责可读性）。
 *
 * 预览只从**已打开**的编辑器文档取（`resolveEditorViewFromUri`），不为列表去读盘。
 */
import type { EditorView } from '@codemirror/view';
import { useCallback, useMemo } from 'react';

import { useLspImplementation } from '@/features/lsp';
import type { HierarchyRole, HierarchyTarget, LspLocation } from '@/features/lsp';
import { useSymbolNavStore } from '@/features/symbol-nav/store/symbolNavStore';
import { useCodeMirrorBinding } from '@/shared/hooks/useResolvedShortcuts';
import type { FileTab } from '@/shared/types';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { resolveEditorViewFromUri } from '../api/editorViews';

import { dispatchHierarchyResult } from './hierarchyDispatch';

/**
 * 键位绑定形态（`key` 必填）：与 `useLspNavigation` 内部的 bindings 同形，
 * 便于两处合并成同一个 `keymap.of`（`KeyBinding.key` 是可选的，这里收窄掉）。
 */
export interface HierarchyKeyBinding {
  key: string;
  run: (view: EditorView) => boolean;
}

/** `useLspNavigation` 的跳转执行器（同签名；此处只声明所需形态，不反向依赖该模块）。 */
type NavigateToLocation = (
  location: LspLocation,
  projectPath: string,
  tabKey: string,
  projectId: ProjectId,
  currentFilePath: string,
  preloadedContent?: string | null,
) => Promise<void>;

interface UseLspHierarchyNavigationParams {
  projectPath: string | null;
  tabKey: string;
  tab: FileTab;
  lspDocumentUri: string | null;
  lspLanguageIdRef: React.MutableRefObject<string | null>;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  navigateToLocation: NavigateToLocation;
}

/** 语义目标 → `LspLocation`（零宽 range：落点就是目标标识符的起点）。 */
function locationOf(target: HierarchyTarget): LspLocation {
  return {
    uri: target.uri,
    range: {
      start: { line: target.line, character: target.character },
      end: { line: target.line, character: target.character },
    },
  };
}

/**
 * 目标行预览：只读**已打开**的编辑器文档（语义层不读盘）。
 * 未打开的 tab 返回 `null` → 候选列表只显示 `file:line`。
 */
function previewOfOpenDocument(uri: string, line: number): string | null {
  const view = resolveEditorViewFromUri(uri);
  if (!view) return null;
  const doc = view.state.doc;
  if (line < 0 || line >= doc.lines) return null;
  return doc.line(line + 1).text;
}

export function useLspHierarchyNavigation({
  projectPath,
  tabKey,
  tab,
  lspDocumentUri,
  lspLanguageIdRef,
  editorViewRef,
  navigateToLocation,
}: UseLspHierarchyNavigationParams): HierarchyKeyBinding[] {
  const projectId = tab.workspace.projectId;
  const currentFilePath = tab.filePath;

  const implementation = useLspImplementation({
    projectPath,
    lspLanguageIdRef,
    editorViewRef,
    previewOf: previewOfOpenDocument,
  });

  const navigateToTarget = useCallback(
    (target: HierarchyTarget, preloadedContent?: string | null) => {
      if (!projectPath) return;
      void navigateToLocation(
        locationOf(target),
        projectPath,
        tabKey,
        projectId,
        currentFilePath,
        preloadedContent ?? null,
      );
    },
    [navigateToLocation, projectPath, tabKey, projectId, currentFilePath],
  );

  const openList = useCallback(
    (targets: HierarchyTarget[], symbolHint: string | undefined, role: HierarchyRole) => {
      useSymbolNavStore.getState().openImplementations({
        projectId,
        targets,
        symbolHint,
        role,
        navigate: (target) => navigateToTarget(target),
      });
    },
    [projectId, navigateToTarget],
  );

  const runQuery = useCallback(
    (view: EditorView, direction: 'forward' | 'reverse'): boolean => {
      const languageId = lspLanguageIdRef.current;
      const uri = lspDocumentUri;
      if (!projectPath || !languageId || !uri) return false;

      const pos = view.state.selection.main.head;
      const lineInfo = view.state.doc.lineAt(pos);
      const line = lineInfo.number - 1;
      const character = pos - lineInfo.from;
      // 最佳努力的符号名（候选列表标题用）；取不到就不带 hint。
      const word = view.state.wordAt(pos);
      const symbolHint = word ? view.state.sliceDoc(word.from, word.to) : undefined;

      // 反向入口的**同步**判据：没有入口就把键让回 `defaultKeymap`
      // （`Mod-u` 同时是 `undoSelection`；吞掉它是 ts/js/py/java 上的真实回归）。
      if (direction === 'reverse' && !implementation.canReverse(line, character)) return false;

      const query =
        direction === 'forward' ? implementation.findImplementations : implementation.findSuper;

      query(uri, line, character)
        .then((result) => {
          dispatchHierarchyResult(result, symbolHint, {
            jump: (target, preloadedContent) => navigateToTarget(target, preloadedContent),
            openList: (targets, hint) => openList(targets, hint, result.role),
          });
        })
        .catch((err: unknown) => {
          // 静默失败与「无目标」在 UI 上不可区分，日志必须能归因。
          console.error(`[LSP] ${direction} hierarchy query failed:`, err);
        });

      return true;
    },
    [projectPath, lspDocumentUri, implementation, navigateToTarget, openList, lspLanguageIdRef],
  );

  const gotoImplementationKey = useCodeMirrorBinding('gotoImplementation');
  const gotoSuperMethodKey = useCodeMirrorBinding('gotoSuperMethod');

  // 身份稳定：结果进入 CodeMirror extensions，引用一变宿主就 reconfigure（见
  // `useEditorExtensions` 的「配置纯净」不变量）——依赖必须全部是稳定标量 / memo 化回调。
  // refs 只在 run 回调里读（不是渲染期求值），规则无法区分，与 `useLspNavigation` 同款豁免。
  /* eslint-disable react-hooks/refs */
  return useMemo(() => {
    const bindings: HierarchyKeyBinding[] = [];
    if (gotoImplementationKey) {
      bindings.push({ key: gotoImplementationKey, run: (view) => runQuery(view, 'forward') });
    }
    if (gotoSuperMethodKey) {
      bindings.push({ key: gotoSuperMethodKey, run: (view) => runQuery(view, 'reverse') });
    }
    return bindings;
  }, [gotoImplementationKey, gotoSuperMethodKey, runQuery]);
  /* eslint-enable react-hooks/refs */
}
