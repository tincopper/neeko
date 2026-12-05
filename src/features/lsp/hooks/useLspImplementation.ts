/**
 * 接口 ↔ 实现的语义查询（R3 正向 / R4 反向）。
 *
 * 职责边界：本 hook 只产出**纯数据**（`HierarchyResult`），不跳转、不弹列表、不渲染 ——
 * 呈现层（键位分流 / 候选列表 / 状态栏）在 editor 域，消费同一份结果。
 *
 * 反向策略是**插件数据**（`LspPlugin::implementation_reverse` → `languageMap`），
 * 不是 `languageId === 'rust'` 之类的分支（红线 15）。三种取值：
 * - `none`：不提供反向入口（返回空结果，消费侧因此**不渲染**入口）；
 * - `implementation`：反向 `textDocument/implementation`（gopls 双向可用）；
 * - `implHeader`：语法定位 `impl` 头部的 trait 名 → `textDocument/definition`
 *   （rust-analyzer 的反向 `implementation` 返回自身，不可用）。
 *
 * 缓存与去重见 `hierarchy/hierarchyCache.ts`；判据见 `hierarchy/relations.ts`。
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { useCallback, useMemo } from 'react';

import { lspImplementationReverse } from '../api/languageMap';
import { lspGoToDefinition, lspGoToImplementation } from '../api/lspApi';
import { getOrFetchHierarchy, hierarchyCacheKey } from '../hierarchy/hierarchyCache';
import { findImplHeaderTrait } from '../hierarchy/implHeader';
import { buildHierarchyResult, emptyHierarchyResult } from '../hierarchy/relations';
import type { HierarchyResult } from '../types';
import { toLspLocations } from '../utils/location';

export interface UseLspImplementationParams {
  projectPath: string | null;
  lspLanguageIdRef: React.MutableRefObject<string | null>;
  /** `implHeader` 策略取语法树的来源（生产传 editor 的 `editorViewRef`）。 */
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /**
   * 目标行文本预览读取器。**必须**是稳定引用（调用方 `useCallback`）——
   * 它会进入查询回调的依赖；不稳定的引用会让键位扩展每次渲染重建。
   */
  previewOf?: (uri: string, line: number) => string | null;
}

export interface LspImplementationApi {
  /** 接口 → 实现（`textDocument/implementation`）。 */
  findImplementations: (uri: string, line: number, character: number) => Promise<HierarchyResult>;
  /** 实现 → 接口/trait（按插件策略分派）。 */
  findSuper: (uri: string, line: number, character: number) => Promise<HierarchyResult>;
  /**
   * 反向入口此刻**是否可能存在目标** —— 同步判据，供键位决定「占用还是让出」。
   *
   * 为什么必须同步：`⌘U` 同时是 CodeMirror `defaultKeymap` 的 `undoSelection`。
   * 键位 handler 返回 `true` 就会吞掉按键，**没有第二次机会**回退；异步才知道结果
   * 就等于「无入口的语言上 undo 永久失效」（ts/js/py/java 全部中招）。
   *
   * 判据按插件策略（红线 15）：
   * - `none` → `false`（让出按键）；
   * - `implHeader` → 光标必须真的在 `impl X for Y` 头部（同步语法树判定）；
   * - `implementation` → 无法同步预判（要问服务器），保持占用（IDEA 同键语义）。
   */
  canReverse: (line: number, character: number) => boolean;
}

/** `impl` 头部 trait 名的文档位置（0-based，与 LSP 对齐）。 */
interface ImplHeaderPosition {
  line: number;
  character: number;
}

/**
 * 语法定位 `impl` 头部的 trait 名位置。
 *
 * 取不到（无视图 / 坐标越界 / inherent impl / 光标不在 impl 内 / 头部未解析）→ `null`，
 * 由调用方降级为「无目标」而不是猜一个位置。
 */
function locateImplHeader(
  view: EditorView | null,
  line: number,
  character: number,
): ImplHeaderPosition | null {
  if (!view) return null;
  const doc = view.state.doc;
  if (line < 0 || line >= doc.lines) return null;
  const lineInfo = doc.line(line + 1);
  const pos = Math.min(lineInfo.from + Math.max(0, character), lineInfo.to);

  const range = findImplHeaderTrait(syntaxTree(view.state), pos, (from, to) =>
    doc.sliceString(from, to),
  );
  if (!range) return null;

  const targetLine = doc.lineAt(range.from);
  return { line: targetLine.number - 1, character: range.from - targetLine.from };
}

export function useLspImplementation({
  projectPath,
  lspLanguageIdRef,
  editorViewRef,
  previewOf,
}: UseLspImplementationParams): LspImplementationApi {
  const findImplementations = useCallback(
    async (uri: string, line: number, character: number): Promise<HierarchyResult> => {
      const languageId = lspLanguageIdRef.current;
      if (!projectPath || !languageId) return emptyHierarchyResult('forward');

      const key = hierarchyCacheKey(projectPath, 'forward', uri, line, character);
      return getOrFetchHierarchy(key, async () => {
        const response = await lspGoToImplementation(projectPath, languageId, uri, line, character);
        return buildHierarchyResult(
          'forward',
          toLspLocations(response?.lspResult),
          { uri, line, character },
          previewOf,
          response?.fileContent ?? null,
        );
      });
    },
    [projectPath, lspLanguageIdRef, previewOf],
  );

  const findSuper = useCallback(
    async (uri: string, line: number, character: number): Promise<HierarchyResult> => {
      const languageId = lspLanguageIdRef.current;
      if (!projectPath || !languageId) return emptyHierarchyResult('reverse');

      const strategy = lspImplementationReverse(languageId);
      // `none`：该语言不提供反向入口 —— 直接空结果，连一次请求都不发。
      if (strategy === 'none') return emptyHierarchyResult('reverse');

      const key = hierarchyCacheKey(projectPath, 'reverse', uri, line, character);
      return getOrFetchHierarchy(key, async () => {
        switch (strategy) {
          case 'implementation': {
            const response = await lspGoToImplementation(
              projectPath,
              languageId,
              uri,
              line,
              character,
            );
            return buildHierarchyResult(
              'reverse',
              toLspLocations(response?.lspResult),
              { uri, line, character },
              previewOf,
              response?.fileContent ?? null,
            );
          }
          case 'implHeader': {
            const header = locateImplHeader(editorViewRef.current, line, character);
            if (!header) return emptyHierarchyResult('reverse');
            const response = await lspGoToDefinition(
              projectPath,
              languageId,
              uri,
              header.line,
              header.character,
            );
            return buildHierarchyResult(
              'reverse',
              toLspLocations(response?.lspResult),
              { uri, line: header.line, character: header.character },
              previewOf,
              response?.fileContent ?? null,
            );
          }
          default: {
            // 新增策略取值时这里编译失败（全函数分派）——禁止静默落到「无目标」。
            const exhaustive: never = strategy;
            return exhaustive;
          }
        }
      });
    },
    [projectPath, lspLanguageIdRef, editorViewRef, previewOf],
  );

  const canReverse = useCallback(
    (line: number, character: number): boolean => {
      const languageId = lspLanguageIdRef.current;
      if (!projectPath || !languageId) return false;

      const strategy = lspImplementationReverse(languageId);
      switch (strategy) {
        case 'none':
          return false;
        case 'implHeader':
          return locateImplHeader(editorViewRef.current, line, character) !== null;
        case 'implementation':
          // 服务端才知道有没有反向目标；占用按键（与 IDEA 一致，见接口注释）。
          return true;
        default: {
          const exhaustive: never = strategy;
          return exhaustive;
        }
      }
    },
    [projectPath, lspLanguageIdRef, editorViewRef],
  );

  return useMemo(
    () => ({ findImplementations, findSuper, canReverse }),
    [findImplementations, findSuper, canReverse],
  );
}
