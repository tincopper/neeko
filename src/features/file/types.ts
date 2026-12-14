export { DEFAULT_TREE_DEPTH } from '@/shared/types/file';
export type {
  FileNode,
  FileContent,
  FileTab,
  FileChangedEvent,
  FileTreeChangedEvent,
} from '@/shared/types/file';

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
