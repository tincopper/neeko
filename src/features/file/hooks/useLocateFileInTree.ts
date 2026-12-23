import { useCallback, useMemo } from 'react';

import { getLspLanguageId } from '@/features/lsp/api/languageMap';
import { useEditorStore } from '@/shared/store/editorStore';
import { selectActiveTab } from '@/shared/store/editorTabSelectors';
import { canonicalFsPath, relativeToRootOrNull } from '@/shared/utils/fileRef';
import { isJdtDisplayPath } from '@/shared/utils/jdt';

import type { FileTreeLocateTarget } from '../types';

/**
 * useLocateFileInTree — "locate current file in the file tree" wiring.
 *
 * 读取当前前台 file tab，产出**结构化**定位目标（按寻址域分流）：
 * - 工作区内 → `{ kind: 'workspace', path }`（相对当前树根）；
 * - 归档叶子 → `{ kind: 'external-archive', archivePath, entryPath }`（显式 locator）；
 * - 工作区外普通文件 → `{ kind: 'external-fs', path }`（目标环境绝对路径）。
 *
 * 禁止把不同寻址域压成一个字符串：消费侧按 `kind` 分派，绝不按 basename / 前缀猜域。
 * 归档来源只认 tab 上的显式 locator（不从 `jdt:/` 展示身份或缓存路径反解）。
 */
export function useLocateFileInTree(
  tabKey: string | null,
  rootPath?: string | null,
): { canLocateFile: boolean; target: FileTreeLocateTarget } {
  const activeTab = useEditorStore(
    useCallback(
      (s) => {
        if (!tabKey) return null;
        // 前台由布局派生（`selectActiveTab`）—— 同时订阅 `tabs` 与 `editorLayout`，
        // 前台切换才能触发重渲（旧读点只订阅 `tabs`，靠空间级投影的变化通知）。
        return selectActiveTab(s, tabKey);
      },
      [tabKey],
    ),
  );

  const fileData = activeTab?.data.kind === 'file' ? activeTab.data : null;
  const filePath = fileData?.filePath ?? null;
  const archivePath = fileData?.externalArchive?.archivePath ?? null;
  const entryPath = fileData?.externalArchive?.entryPath ?? '';

  // 依赖只取原语字段：tab 内容 / isDirty 变化不重建 target，避免自动定位被误触发。
  const target = useMemo<FileTreeLocateTarget>(() => {
    if (!filePath) return null;
    const languageId = getLspLanguageId(filePath);

    // 归档叶子：显式 locator 优先。无 locator 的 `jdt:/` 展示页（如调试停点打开的
    // JDK 源码）无法定位到归档树，返回 null（不猜）。
    if (archivePath) {
      return { kind: 'external-archive', archivePath, entryPath, languageId };
    }
    if (isJdtDisplayPath(filePath)) return null;

    // 相对/绝对形态都先锚定到树根再判包含（相对 tab 不得被误判为外部）。
    const canonical = canonicalFsPath(rootPath ?? '', filePath);
    const relative = relativeToRootOrNull(rootPath ?? '', canonical);
    if (relative !== null) {
      return { kind: 'workspace', path: relative };
    }
    return { kind: 'external-fs', path: canonical, languageId };
  }, [filePath, archivePath, entryPath, rootPath]);

  return { canLocateFile: target !== null, target };
}
