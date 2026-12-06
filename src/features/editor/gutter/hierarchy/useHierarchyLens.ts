/**
 * 层级 lens 的**编辑器装配 hook**（2.1 装配 + 2.2 门控 + 1.4 光标提示投影）。
 *
 * 关注点只有两件：
 * 1. 装配（`createHierarchyLens` + `createHierarchyContribution`）—— 只在**稳定**门控
 *    全部成立时装配；任一不成立就返回空，gutter 与今天逐字一致（G5）。
 * 2. 门控两层（2.2）：装配层 = 设置 / 可编辑 / 会话 key / 服务器自述能力（都是稳定
 *    配置输入）；运行期 = `isActive`（活动 tab）与 `readLspQuiescent`（就绪且无进行中
 *    progress token）。两者刻意不进装配层 —— 它们是高频翻转的活状态，接进依赖会让
 *    整个扩展世界 reconfigure（丢 lint 惰性扩展）。
 *
 * 点击激活（0/1/N 分流）与投影归属生命周期**不在这里**：见 `useHierarchyActivation`
 * （本 hook 只接收它产出的 `activate`，两个入口共用同一条分流）。
 *
 * 依赖方向：editor 域 → lsp 域公开面（`useLspImplementation` / `lspRequest` /
 * `lspServerCapabilities` / `lspStore`），不反向依赖组件。
 */
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useLspImplementation } from '@/features/lsp';
import { lspRequest } from '@/features/lsp/api/lspApi';
import { useLspStore } from '@/features/lsp/store/lspStore';

import { previewOfOpenDocument } from '../../hooks/openDocumentPreview';
import type { HierarchyCursorActivate } from '../../store/hierarchyCursorStore';

import { createHierarchyLens, type HierarchyLensConfig } from './hierarchyContribution';
import { hierarchyGutterColumn } from './hierarchyGutterColumn';
import {
  probeImplementationSupport,
  readLspQuiescent,
  subscribeLspQuiescent,
} from './hierarchyReadiness';

interface UseHierarchyLensParams {
  projectPath: string | null;
  /**
   * 本 tab 的 LSP 文档 uri（与 didOpen 完全一致）；null = 该 tab 无 LSP 文档。
   */
  lspDocumentUri: string | null;
  /**
   * 语言 id 的**渲染期值**（`useLspClient` 的 state，不是 ref）。
   *
   * 装配门控是渲染期判据 —— 读 ref 会违反 react-hooks/refs，且 ref 的变化不触发渲染，
   * 门控就永远看不到"会话握手完成"。
   */
  languageId: string | null;
  /**
   * 同一语言 id 的 ref（只传给 `useLspImplementation` 的晚绑定回调，不在渲染期读）。
   *
   * 为什么两个都要：hook 内部的回调在**会话握手之后**才读它（写的是 ref）；
   * 装配门控需要渲染期的值。传值会让 `findImplementations` 每次渲染换身份
   * （扩展世界跟着 reconfigure），所以 ref 保留。
   */
  lspLanguageIdRef: React.MutableRefObject<string | null>;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /** 本编辑器的**投影归属键**（= `tab.id`，view 实例键，见 `hierarchyCursorProjection`）。 */
  projectionKey: string;
  /**
   * 本 tab 是否活动（**值**，不是 getter）。
   *
   * 内部转成 ref 给投影与调度器读：扩展身份必须稳定，直接进依赖会让每次 tab 切换
   * 重建整个扩展世界（quality-guidelines §10 的配置纯净红线）。
   */
  isActive: boolean;
  /** 只读 / 二进制 / 超大 tab 不装配（与 gutter 的 `editable` 同源）。 */
  enabled: boolean;
  /** 设置项 `lsp.hierarchyGutter`（默认开）；关闭即不注册贡献（G5）。 */
  settingOn: boolean;
  /** 点击分流执行器（`useHierarchyActivation` 产出；图标与状态栏提示共用）。 */
  activate: HierarchyCursorActivate;
}

/**
 * 服务器自述能力（异步读，随会话 key 变化重探）。
 *
 * **装配判据**（不是运行期判据）：能力随会话建立而稳定，翻转只发生在「会话从无到有」。
 * 未就绪 / 不支持 → `false` → 不注册贡献（G5）。
 *
 * 结果按 `projectPath|languageId` **记键**：只存布尔的话，切换项目 / 语言时会先在
 * 上一会话的 `true` 上装配一轮（新会话的服务器可能根本不支持），探测回来才收回 ——
 * 中间那段就是「不支持的语言上去请求」。键不匹配一律视为未知（`false`）。
 */
function useServerSupportsImplementation(
  projectPath: string | null,
  languageId: string | null,
  sessionStatus: string | undefined,
  /** 设置关闭 / 不可编辑时连探测都不发（IPC 也是开销）。 */
  active: boolean,
): boolean {
  const probeKey = projectPath && languageId ? `${projectPath}|${languageId}` : null;
  const [probe, setProbe] = useState<{ key: string; supported: boolean } | null>(null);
  useEffect(() => {
    if (!active || !probeKey || !projectPath || !languageId) {
      // 同步 setState 在 effect 里会触发级联渲染（react-hooks/set-state-in-effect）；
      // 与 `useLspClient` 同款处理：延到微任务。
      Promise.resolve().then(() => setProbe(null));
      return;
    }
    let cancelled = false;
    void probeImplementationSupport(projectPath, languageId, sessionStatus).then((ok) => {
      if (!cancelled) setProbe({ key: probeKey, supported: ok });
    });
    return () => {
      cancelled = true;
    };
  }, [active, probeKey, projectPath, languageId, sessionStatus]);
  // 键不匹配 ⇒ 未知：切换即视为 `false`（不等上一会话的结果被覆盖）。
  return probe?.key === probeKey ? probe.supported : false;
}

/**
 * 会话状态（只需「是否存在会话」这一层，供能力重探的触发点）。
 *
 * 刻意**不**订阅 progressTokens：那是 indexing 期间高频翻转的活状态，接进装配依赖
 * 会让扩展世界跟着 reconfigure（quality-guidelines §10 的配置纯净红线）。
 */
function useSessionStatus(
  projectPath: string | null,
  languageId: string | null,
): string | undefined {
  return useLspStore((s) =>
    projectPath && languageId ? s.sessions[projectPath]?.[languageId]?.status : undefined,
  );
}

/**
 * 层级 lens 装配：返回**追加**给统一 gutter 的贡献与扩展。
 *
 * **门控不成立时两者都为空** —— 空数组是「与今天逐字一致」的唯一表达（G5）：
 * 不注册贡献 → 合并器看不到它 → 零图标、零请求、零 DOM 变化。
 */
export function useHierarchyLens({
  projectPath,
  lspDocumentUri,
  languageId,
  lspLanguageIdRef,
  editorViewRef,
  projectionKey,
  isActive,
  enabled,
  settingOn,
  activate,
}: UseHierarchyLensParams): {
  /** 行号右侧的独立 gutter 列（IDEA 的 Implementations 列位置）。 */
  gutterColumn: Extension[];
  /** 其余扩展（调度器 / 行内 inlay / 光标投影）。 */
  extraExtensions: Extension[];
} {
  const sessionStatus = useSessionStatus(projectPath, languageId);
  const supported = useServerSupportsImplementation(
    projectPath,
    languageId,
    sessionStatus,
    enabled && settingOn,
  );

  // 查询能力来自 lsp 域（与键位共用同一实现：去重 / 自身过滤 / 缓存都在它里面）。
  // `previewOf` 与键位入口共用同一份实现（`openDocumentPreview`）：lens 点开候选列表时
  // 也要有行文本，否则同一个列表在两个入口一个有预览一个没有。
  const implementation = useLspImplementation({
    projectPath,
    lspLanguageIdRef,
    editorViewRef,
    previewOf: previewOfOpenDocument,
  });

  // 活动态经 ref 读（扩展身份稳定）：投影与调度器都只看「此刻是不是活动 tab」。
  const isActiveRef = useRef(isActive);
  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);
  const getIsActive = useCallback(() => isActiveRef.current, []);

  /**
   * 装配门控：**只含稳定配置输入**（设置 / 可编辑 / 会话 key / 自述能力）。
   *
   * `isActive` 与 `quiescent` 刻意不在这里：它们是运行期状态，接进装配依赖会让扩展
   * 世界跟着 reconfigure（丢 lint 惰性扩展）。运行期由调度器决定「这一轮发不发」——
   * 不成立时保留上次结果、图标维持不变（2.2）。
   */
  const gate = Boolean(
    enabled && settingOn && projectPath && lspDocumentUri && languageId && supported,
  );

  /**
   * 门控关闭时留一条**可归因**的痕迹。
   *
   * 为什么需要：lens 的五道门（可编辑 / 设置 / uri / 语言 / 自述能力）全部 fail-closed，
   * 任何一道关掉，用户看到的都是「没有图标」—— 与「查询没命中」在 UI 上不可区分，
   * 排查只能靠日志（2026-12-05 实测：日志里连 documentSymbol 都没有，无法判断卡在哪）。
   * `console.debug` 只在门控**变化**时打一次，不进生产告警通道。
   */
  useEffect(() => {
    if (gate) return;
    console.debug('[hierarchy-lens] gate closed', {
      editable: enabled,
      settingOn,
      hasProject: Boolean(projectPath),
      hasDocumentUri: Boolean(lspDocumentUri),
      hasLanguageId: Boolean(languageId),
      serverAdvertisesImplementation: supported,
    });
  }, [gate, enabled, settingOn, projectPath, lspDocumentUri, languageId, supported]);

  const extensions = useMemo<Extension[]>(() => {
    if (!gate || !projectPath || !lspDocumentUri || !languageId) return [];
    const config: HierarchyLensConfig = {
      projectPath,
      uri: lspDocumentUri,
      getLanguageId: () => languageId,
      // 运行期门控（活动 tab）：非活动时一轮都不发，切回由激活通道派发唤醒 effect。
      isActive: getIsActive,
      // 运行期门控：与状态栏 / LSP 面板共用同一判据（readLspQuiescent，唯一实现）。
      isQuiescent: () => readLspQuiescent(projectPath, languageId),
      // 变静默即补跑一轮（冷启动期间打开的文件否则要等用户操作才出图标）。
      subscribeQuiescent: (onQuiescent) =>
        subscribeLspQuiescent(projectPath, languageId, onQuiescent),
      loadSymbols: (uri) =>
        lspRequest(projectPath, languageId, 'textDocument/documentSymbol', {
          textDocument: { uri },
        }),
      findBackground: implementation.findBackground,
      canReverse: implementation.canReverse,
      onActivate: activate,
    };
    // 单一入口：core 挂 field + 调度器 + 光标投影（同一份 overlay，零额外请求）。
    // `getIsActive` 是 ref 读取器，只被投影 / 调度器在**视图更新时**调用（不是渲染期求值）
    // —— 规则无法区分，与 `useLspNavigation` / `useLspHierarchyNavigation` 同款豁免。
    /* eslint-disable react-hooks/refs */
    return [
      createHierarchyLens(config, { projectionKey, isActive: getIsActive, editable: enabled }),
    ];
    /* eslint-enable react-hooks/refs */
  }, [
    gate,
    projectPath,
    lspDocumentUri,
    languageId,
    implementation,
    activate,
    projectionKey,
    getIsActive,
    enabled,
  ]);

  /**
   * 行号**右侧**的独立列（IDEA 的 Implementations 列位置）。
   *
   * 与断点列物理分开：断点/运行图标在行号左侧，层级标记在右侧 —— 两者既不同列，
   * 也不会在「同一行」上争横向空间（2026-12-05 用户反馈：放同一侧会挤）。
   */
  const gutterColumn = useMemo<Extension[]>(
    () => (gate ? [hierarchyGutterColumn({ onActivate: activate, editable: enabled })] : []),
    [gate, activate, enabled],
  );

  // **身份稳定是配置纯净的前提**：两个数组都进 CodeMirror 扩展世界，每次渲染新建
  // 就会触发 reconfigure（丢 lint 等惰性扩展）。
  return useMemo(() => ({ gutterColumn, extraExtensions: extensions }), [gutterColumn, extensions]);
}
