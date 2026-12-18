/**
 * 跳转目标内容解析（`useLspNavigation` 的子过程，抽离以守住组件行数 ratchet）。
 *
 * 把三件「与内容来源无关」的推导收在一处：
 * 1. 内容：预读优先（纯文本契约），否则走 `loadDefinitionTargetContent`
 *    （项目内 / 外部只读 / `jdt://` 三态）；
 * 2. 只读：目标身份在项目根外或为虚拟文档 → 只读（判定走 fileRef 边界函数，红线 12）；
 * 3. 来源标识：外部目标按注册表快照最长前缀命中（仅展示；拿不到快照则缺省，不阻塞打开）。
 */
import { loadDefinitionTargetContent } from '@/features/lsp/api/definitionTarget';
import { useExternalRootsStore } from '@/features/lsp/store/externalRootsStore';
import type { LspLocation } from '@/features/lsp/types';
import type { FileContent, FileOrigin } from '@/shared/types';
import { relativeToRootOrNull } from '@/shared/utils/fileRef';
import { isJdtUri } from '@/shared/utils/jdt';
import type { ProjectId } from '@/shared/utils/workspaceRef';

export interface ResolvedNavigationTarget {
  content: FileContent;
  /** 目标在项目根外或为虚拟身份 → 只读（与内容来自预读还是兜底加载无关）。 */
  readOnly: boolean;
  /** 来源标识（仅展示；拿不到注册表快照时为 undefined）。 */
  origin: FileOrigin | undefined;
}

export type NavigationTargetResolution =
  | { kind: 'ok'; target: ResolvedNavigationTarget }
  | { kind: 'unavailable'; reason: 'outside-root' | 'read-failed'; hint: string | null };

export async function resolveNavigationTargetContent(opts: {
  projectId: ProjectId;
  projectPath: string;
  languageId: string;
  location: LspLocation;
  /** jdt:// 目标传入 jdt 展示路径；file:// 目标传入绝对文件路径。 */
  targetPath: string;
  preloadedContent?: string | null;
}): Promise<NavigationTargetResolution> {
  const { projectId, projectPath, languageId, location, targetPath, preloadedContent } = opts;
  const isJdt = isJdtUri(location.uri);
  const isExternal = isJdt || relativeToRootOrNull(projectPath, targetPath) === null;

  let content: FileContent;
  let loadedKind: 'preloaded' | 'project-file' | 'external-readonly' = 'preloaded';
  // 契约防御：预读内容必须是纯文本——对象误入 doc 会让 react-codemirror
  // 渲染崩溃（整页降级）。非 string 一律丢弃预读，走兜底加载。
  if (typeof preloadedContent === 'string' && preloadedContent.length > 0) {
    // size 契约为字节（对齐后端 FileContent.size 与兜底加载路径）：
    // string.length 是 UTF-16 单元数，多字节内容会低估。
    content = {
      path: targetPath,
      content: preloadedContent,
      size: new TextEncoder().encode(preloadedContent).byteLength,
      is_binary: false,
    };
  } else {
    // preauth 桶键是 fs path（后端 record/check 一致），UUID 在此恒 miss；
    // projectId 只用于读取地址/tab 键，门控一律走 projectPath。
    const loaded = await loadDefinitionTargetContent(
      projectId,
      projectPath,
      languageId,
      location.uri,
    );
    if (loaded.kind === 'unavailable') {
      if (languageId) {
        await useExternalRootsStore.getState().ensure(projectPath, languageId);
      }
      const hint = languageId
        ? useExternalRootsStore.getState().unavailableHint(projectPath, languageId)
        : null;
      return { kind: 'unavailable', reason: loaded.reason, hint };
    }
    content = loaded.content;
    loadedKind = loaded.kind;
  }

  const readOnly = isExternal || loadedKind === 'external-readonly';
  let origin: FileOrigin | undefined;
  if (isExternal && languageId) {
    await useExternalRootsStore.getState().ensure(projectPath, languageId);
    origin =
      useExternalRootsStore.getState().classify(projectPath, languageId, targetPath) ?? undefined;
  }
  return { kind: 'ok', target: { content, readOnly, origin } };
}
