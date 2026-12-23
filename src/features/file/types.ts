export { DEFAULT_TREE_DEPTH } from '@/shared/types/file';
export type {
  ExternalArchiveLocator,
  FileNode,
  FileContent,
  FileTab,
  FileChangedEvent,
  FileTreeChangedEvent,
} from '@/shared/types/file';

import type { ExternalArchiveLocator } from '@/shared/types/file';

/**
 * 文件树定位目标（结构化，按寻址域分流）。
 *
 * 不同寻址域不能用一个字符串混表：工作区是**相对当前树根**的路径，外部 fs 是目标环境
 * **绝对路径**，归档叶子是 `{ archivePath, entryPath }`。消费侧按 `kind` 分派，禁止
 * 按 basename / 字符串前缀猜域。
 */
export type FileTreeLocateTarget =
  | { kind: 'workspace'; path: string }
  | { kind: 'external-fs'; path: string; languageId: string | null }
  | ({ kind: 'external-archive'; languageId: string | null } & ExternalArchiveLocator)
  | null;

/** 外部树可寻址的定位目标（fs / 归档）。 */
export type ExternalLocateTarget = Extract<
  FileTreeLocateTarget,
  { kind: 'external-fs' | 'external-archive' }
>;

export function isExternalLocateTarget(
  target: FileTreeLocateTarget,
): target is ExternalLocateTarget {
  return target !== null && target.kind !== 'workspace';
}

/**
 * 文件树内联重命名的**结构化请求**。
 *
 * 为什么不是一个 `(path, newName)` 参数对：`isDir` 是 Rename 语义的一部分 —— 目录改名
 * 要带走全部后代（资源迁移 `recursive: true`），文件改名只命中精确路径。把它当「面板内部
 * 才知道的细节」丢掉，上层就只能靠猜（或再 stat 一次）决定迁移范围。
 */
export interface RenamePathRequest {
  /** 源路径（workspace 相对）。 */
  path: string;
  /** 同目录内的新名字（是名字，不是路径）。 */
  newName: string;
  /** 源是否为目录 —— 决定资源迁移是精确命中还是前缀迁移。 */
  isDir: boolean;
}
