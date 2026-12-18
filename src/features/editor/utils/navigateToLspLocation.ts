/**
 * LSP 跳转目标打开（`useLspNavigation.navigateToLocation` 的实现体，抽离以守住
 * hook 行数 ratchet）。
 *
 * 单一所有权：同文件 caret 跳转 / 已有 tab 复用 / 新 tab 创建（只读 + origin +
 * 导航历史 + NavigateGoal）都在这里；内容解析与只读/来源推导在
 * `resolveNavigationTargetContent`。
 */
import type { EditorView } from '@codemirror/view';

import {
  jdtClassFileDisplayName,
  showNavigationFailure,
} from '@/features/lsp/api/definitionTarget';
import { fromFileUri } from '@/features/lsp/api/languageMap';
import type { LspLocation } from '@/features/lsp/types';
import { useEditorStore } from '@/shared/store/editorStore';
import type { NavLocation } from '@/shared/store/navigationHistory';
import {
  captureCurrentNavLocation,
  recordNavigationJump,
} from '@/shared/store/navigationHistoryStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { Tab } from '@/shared/types';
import { getLanguageExtension } from '@/shared/utils/codemirror';
import { fileRefFromLspUri, fileRefFromTabPath, sameFile } from '@/shared/utils/fileRef';
import { createFileTabId, findFileTabByPath } from '@/shared/utils/fileTabIdentity';
import { getFileName } from '@/shared/utils/fileTree';
import { isJdtUri, jdtDisplayPath } from '@/shared/utils/jdt';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { applyNavigateCaret } from '../navigateCaret';

import { resolveNavigationTargetContent } from './resolveNavigationTarget';

export async function navigateToLspLocation(opts: {
  location: LspLocation;
  projectPath: string;
  tabKey: string;
  projectId: ProjectId;
  currentFilePath: string;
  preloadedContent?: string | null;
  languageId: string;
  editorViewRef: React.MutableRefObject<EditorView | null>;
}): Promise<void> {
  const {
    location,
    projectPath: projPath,
    tabKey: tKey,
    projectId: projId,
    currentFilePath,
    preloadedContent,
    languageId,
    editorViewRef,
  } = opts;

  // jdt:// 类文件 uri 不是文件路径：映射为 `jdt:/<module>/<pkg>/<Name>.java`
  // 展示路径（面包屑可读、.java 结尾让 getLanguageExtension 命中高亮；
  // tab id / NavLocation 也用它，重跳转命中同一 tab）。file:// 原样。
  const targetPath = isJdtUri(location.uri)
    ? jdtDisplayPath(location.uri)
    : fromFileUri(location.uri);
  const targetLine = location.range.start.line;
  const targetChar = location.range.start.character;
  const from = captureCurrentNavLocation();
  const to: NavLocation = {
    projectId: projId,
    tabKey: tKey,
    filePath: targetPath,
    workspace: activeWorkspaceSession(projId),
    line: targetLine + 1,
    column: targetChar,
  };
  recordNavigationJump(from, to);

  // 同文件判定只在 FileRef 身份上比较（fileRef 是文件身份唯一所有权模块）：
  // LSP uri 结构化解析为准，解析不出（罕见非 file/jdt scheme）时回退目标
  // tab path。相对路径 tab（快速打开/最近文件）/绝对路径 tab/jdt 展示路径
  // tab 三态一次归一——字符串直接比较永不相等，会把同文件跳转误开成重复
  // tab；jdt uri 与其展示路径也收敛为同一身份。
  const targetRef = fileRefFromLspUri(location.uri) ?? fileRefFromTabPath(projPath, targetPath);
  if (sameFile(targetRef, fileRefFromTabPath(projPath, currentFilePath))) {
    // Same file – caret + flash + focus so the landing spot is obvious
    const v = editorViewRef.current;
    if (!v) return;
    if (!applyNavigateCaret(v, targetLine + 1, targetChar)) {
      console.warn('[LSP] Navigation within file failed: invalid position');
    }
    return;
  }

  // Cross-file – warm language pack before mounting so CM configures once
  const langWarm = getLanguageExtension(targetPath);
  // 去重判据 = FileRef 身份（`projPath` 与本函数同文件判定用的基准同一个）：
  // 命中既有 tab 就沿用它的稳定 id，不重新铸造（布局/React key 都引用它）。
  const targetSpace = useEditorStore.getState().tabs[tKey];
  const existing = targetSpace
    ? findFileTabByPath(targetSpace.tabs, projPath, targetPath)
    : undefined;
  const targetTabId = existing?.id ?? createFileTabId();
  const goalSeq = useEditorStore.getState().setNavigateGoal({
    tabKey: tKey,
    tabId: targetTabId,
    line: targetLine + 1,
    col: targetChar,
  });

  if (existing) {
    // Ensure language cache is warm even for existing tabs (cheap if cached)
    void langWarm;
    useEditorStore.getState().activateTab(tKey, targetTabId);
    return;
  }

  // 目标身份：jdt 虚拟文档或不在项目根下的 fs 路径为外部（内容解析与只读/来源
  // 推导在 resolveNavigationTargetContent 内统一处理）。
  const isJdt = isJdtUri(location.uri);

  try {
    // Await language first-time import so FileViewer mounts with lang ready
    await langWarm;

    const resolved = await resolveNavigationTargetContent({
      projectId: projId,
      projectPath: projPath,
      languageId,
      location,
      targetPath,
      preloadedContent,
    });
    if (resolved.kind === 'unavailable') {
      useEditorStore.getState().clearNavigateGoal(goalSeq);
      if (resolved.hint) showNavigationFailure(resolved.reason, resolved.hint);
      else showNavigationFailure(resolved.reason);
      return;
    }
    const { content, readOnly, origin } = resolved.target;
    // jdt:// 目标：标题取类文件显示名（uri `?` 前最后一段）；tab 的
    // filePath / id 已用 jdt 展示路径（见上）。file:// 目标沿用路径推导。
    const title = isJdt ? jdtClassFileDisplayName(location.uri) : getFileName(targetPath);
    const newTab: Tab = {
      id: targetTabId,
      scope: { kind: 'workspace', session: activeWorkspaceSession(projId) },
      title,
      data: {
        kind: 'file' as const,
        filePath: targetPath,
        fileName: title,
        content,
        isDirty: false,
        readOnly: readOnly || undefined,
        origin,
        // 原始 jdt:// uri：tab 内发起的 LSP 请求（definition/hover/…）必须
        // 带它，jdtls 才能定位 IClassFile（filePath 是展示路径，非有效文档）。
        virtualUri: isJdt ? location.uri : undefined,
      },
    };
    useEditorStore.getState().addTab(newTab);
  } catch (e) {
    useEditorStore.getState().clearNavigateGoal(goalSeq);
    showNavigationFailure('read-failed');
    console.error('[LSP] Failed to open definition target:', e);
  }
}
