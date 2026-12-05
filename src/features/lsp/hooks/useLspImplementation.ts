/**
 * 接口 ↔ 实现的语义查询（R3 正向 / R4 反向 / lens 的后台计数）。
 *
 * 职责边界：本 hook 只产出**纯数据**（`HierarchyResult`），不跳转、不弹列表、不渲染 ——
 * 呈现层（键位分流 / 候选列表 / 状态栏 / gutter lens）在 editor 域，消费同一份结果。
 *
 * 两条查询通道必须分开：
 * - **跳转路径**（`findImplementations` / `findSuper`）：走 `lsp_go_to_implementation` /
 *   `lsp_go_to_definition`，后端每次 `record_navigation_targets` + 预读首目标内容
 *   （项目外目标才读得到，红线 8）。副作用意味着**每行一次**的 lens 不能碰它 ——
 *   每行最多读盘 512KB，且会冲刷 preauth FIFO 让候选列表里的项目外目标在点击前失效。
 * - **后台路径**（`findBackground`）：通用 `lspRequest`，不记账、不预读、不进 3s TTL 缓存，
 *   只取计数（lens / 「有几处实现」这类展示）。
 *
 * 反向策略是**插件数据**（`LspPlugin::implementation_reverse` → `languageMap`），
 * 不是 `languageId === 'rust'` 之类的分支（红线 15）。决策见 `hierarchy/reverseQuery.ts`
 * （与 `canReverse` 共用同一份判据，两处 switch 漂移即「图标有、键位没有」）。
 *
 * 缓存与去重见 `hierarchy/hierarchyCache.ts`；判据见 `hierarchy/relations.ts`。
 */
import type { EditorView } from '@codemirror/view';
import { useCallback, useMemo } from 'react';

import { lspImplementationReverse } from '../api/languageMap';
import { lspGoToDefinition, lspGoToImplementation, lspRequest } from '../api/lspApi';
import { getOrFetchHierarchy, hierarchyCacheKey } from '../hierarchy/hierarchyCache';
import { buildHierarchyResult, emptyHierarchyResult } from '../hierarchy/relations';
import { planReverseQuery } from '../hierarchy/reverseQuery';
import type { HierarchyDirection, HierarchyResult } from '../types';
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
  /** 接口 → 实现（`textDocument/implementation`，**带 preauth 记账**）。 */
  findImplementations: (uri: string, line: number, character: number) => Promise<HierarchyResult>;
  /** 实现 → 接口/trait（按插件策略分派，**带 preauth 记账**）。 */
  findSuper: (uri: string, line: number, character: number) => Promise<HierarchyResult>;
  /**
   * **无副作用**的后台查询（lens 计数 / 状态栏这类「只看有几处」的消费）。
   *
   * 走通用 `lspRequest`：不记账 preauth、不预读目标内容、不进 `hierarchyCache`
   * （那个缓存只有 3s TTL 且 key 不含文档版本，后台逐行查询复用它会画出陈旧图标；
   * 行级缓存按文档代在调度器内，见 `gutter/hierarchy/hierarchyLoader.ts`）。
   */
  findBackground: (
    direction: HierarchyDirection,
    uri: string,
    line: number,
    character: number,
  ) => Promise<HierarchyResult>;
  /**
   * 反向入口此刻**是否可能存在目标** —— 同步判据，供键位决定「占用还是让出」。
   *
   * 为什么必须同步：`⌘U` 同时是 CodeMirror `defaultKeymap` 的 `undoSelection`。
   * 键位 handler 返回 `true` 就会吞掉按键，**没有第二次机会**回退；异步才知道结果
   * 就等于「无入口的语言上 undo 永久失效」（ts/js/py/java 全部中招）。
   *
   * 判据就是同一份查询计划能否产出（`planReverseQuery`，与 `findSuper` /
   * `findBackground` 共用）：
   * - `none` → 无计划 → `false`（让出按键）；
   * - `implHeader` → 光标必须真的在 `impl X for Y` 头部（同步语法树判定）；
   * - `implementation` → 计划总是成立（位置即光标），服务端才知道有没有目标 →
   *   保持占用（IDEA 同键语义）。
   */
  canReverse: (line: number, character: number) => boolean;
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

      // 决策与 `findBackground` / `canReverse` 共用一份（`reverseQuery.ts`）。
      // `null` = 该语言不提供反向入口 / 光标不在 impl 头部 → 连一次请求都不发。
      const plan = planReverseQuery(
        lspImplementationReverse(languageId),
        editorViewRef.current,
        line,
        character,
      );
      if (!plan) return emptyHierarchyResult('reverse');

      const key = hierarchyCacheKey(projectPath, 'reverse', uri, line, character);
      return getOrFetchHierarchy(key, async () => {
        const origin = { uri, ...plan.position };
        // 两条跳转命令都在后端记账（`record_navigation_targets`），项目外目标可读。
        if (plan.method === 'textDocument/implementation') {
          const response = await lspGoToImplementation(
            projectPath,
            languageId,
            uri,
            plan.position.line,
            plan.position.character,
          );
          return buildHierarchyResult(
            'reverse',
            toLspLocations(response?.lspResult),
            origin,
            previewOf,
            response?.fileContent ?? null,
          );
        }
        const response = await lspGoToDefinition(
          projectPath,
          languageId,
          uri,
          plan.position.line,
          plan.position.character,
        );
        return buildHierarchyResult(
          'reverse',
          toLspLocations(response?.lspResult),
          origin,
          previewOf,
          response?.fileContent ?? null,
        );
      });
    },
    [projectPath, lspLanguageIdRef, editorViewRef, previewOf],
  );

  const findBackground = useCallback(
    async (
      direction: HierarchyDirection,
      uri: string,
      line: number,
      character: number,
    ): Promise<HierarchyResult> => {
      const languageId = lspLanguageIdRef.current;
      if (!projectPath || !languageId) return emptyHierarchyResult(direction);

      const plan =
        direction === 'forward'
          ? { method: 'textDocument/implementation' as const, position: { line, character } }
          : planReverseQuery(
              lspImplementationReverse(languageId),
              editorViewRef.current,
              line,
              character,
            );
      if (!plan) return emptyHierarchyResult(direction);

      const origin = { uri, ...plan.position };
      try {
        const raw = await lspRequest(projectPath, languageId, plan.method, {
          textDocument: { uri },
          position: plan.position,
        });
        // 无预读：`lspRequest` 只回服务器原始结果（没有 `fileContent`）。
        return buildHierarchyResult(direction, toLspLocations(raw), origin, previewOf, null);
      } catch {
        // 后台查询的失败在 UI 上等价于「无关系」（无图标），不打断整轮调度。
        return emptyHierarchyResult(direction);
      }
    },
    [projectPath, lspLanguageIdRef, editorViewRef, previewOf],
  );

  const canReverse = useCallback(
    (line: number, character: number): boolean => {
      const languageId = lspLanguageIdRef.current;
      if (!projectPath || !languageId) return false;
      // 与 `findSuper` / `findBackground` 同一份决策：能产出计划 = 有入口。
      return (
        planReverseQuery(
          lspImplementationReverse(languageId),
          editorViewRef.current,
          line,
          character,
        ) !== null
      );
    },
    [projectPath, lspLanguageIdRef, editorViewRef],
  );

  return useMemo(
    () => ({ findImplementations, findSuper, findBackground, canReverse }),
    [findImplementations, findSuper, findBackground, canReverse],
  );
}
