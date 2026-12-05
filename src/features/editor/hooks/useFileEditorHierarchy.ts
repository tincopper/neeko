/**
 * 编辑器层级 lane 的**装配入口**（组合根 `FileEditor` 的唯一调用点）。
 *
 * 为什么收成一个 hook：`FileEditor` 只该表达「有哪几层 gutter」，不该知道层级 lens 需要
 * 哪些门控输入（uri / languageId / 语言 id ref / 激活通道 / 归属键）。与
 * `useFileEditorLsp` / `useFileEditorState` 同构 —— 组合根一行接线，装配细节留在本域内。
 *
 * 内部只有两步，顺序固定：**先**建激活通道（点击分流执行器 + 投影归属生命周期），
 * **再**把执行器注入 lens 装配（图标点击与状态栏提示共用同一条分流）。
 *
 * 装配函数（`useUnifiedGutterExtension`）对具体贡献零知识：本 hook 的产物是
 * 「额外贡献 / 额外扩展」两个列表，由组合根原样交给它。
 */
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type React from 'react';

import type { FileTab } from '@/shared/types';

import type { GutterContribution } from '../gutter/contribution';
import { useHierarchyActivation } from '../gutter/hierarchy/useHierarchyActivation';
import { useHierarchyLens } from '../gutter/hierarchy/useHierarchyLens';

import type { FileEditorLspApi } from './useFileEditorLsp';

interface UseFileEditorHierarchyParams {
  tab: FileTab;
  /** 本 tab 的身份（= `tab.id`，`getTabId(tabKey, filePath)`）：投影归属键。 */
  tabId: string;
  /** workspace 键（跳转上下文，不是编辑器身份）。 */
  tabKey: string;
  projectPath: string | null;
  /** 本 tab 是否活动（运行期门控 + 提示归属的边沿）。 */
  isActive: boolean;
  /** 只读 / 二进制 / 超大 tab 不装配（与 gutter 的 `editable` 同源）。 */
  enabled: boolean;
  /** 设置项 `lsp.hierarchyGutter`（默认开）；关闭即不注册贡献。 */
  settingOn: boolean;
  editorViewRef: React.MutableRefObject<EditorView | null>;
  /** LSP 装配簇的产物（uri / 语言 id / 晚绑定 ref / 跳转执行器）。 */
  lsp: FileEditorLspApi;
}

export function useFileEditorHierarchy({
  tab,
  tabId,
  tabKey,
  projectPath,
  isActive,
  enabled,
  settingOn,
  editorViewRef,
  lsp,
}: UseFileEditorHierarchyParams): {
  extraContributions: GutterContribution<unknown>[];
  extraExtensions: Extension[];
} {
  const activate = useHierarchyActivation({
    projectionKey: tabId,
    isActive,
    editorViewRef,
    projectPath,
    projectId: tab.workspace.projectId,
    tabKey,
    filePath: tab.filePath,
    navigateToLocation: lsp.navigateToLocation,
  });

  return useHierarchyLens({
    projectPath,
    lspDocumentUri: lsp.fileUri,
    languageId: lsp.languageId,
    lspLanguageIdRef: lsp.lspLanguageIdRef,
    editorViewRef,
    projectionKey: tabId,
    isActive,
    enabled,
    settingOn,
    activate,
  });
}
