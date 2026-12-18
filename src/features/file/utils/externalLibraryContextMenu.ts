/**
 * External Libraries 右键菜单（纯函数，IDEA 式只读操作集）。
 *
 * IDEA 的库节点右键只给「跳转 / 打开 / 复制 / 定位 / 重新加载 / 编辑库设置」这类
 * 非破坏性操作 —— 库是只读的，不出现新建、重命名、删除、移动。本模块照此建模：
 *
 * | 节点 | 菜单项 |
 * | --- | --- |
 * | 顶层 External Libraries | 全部重新探测 |
 * | 库根（可用） | 打开路径复制 / 在文件管理器中显示（仅 Local）/ 重新加载 / 重新探测工具链 |
 * | 库根（不可用） | 复制路径 / 重新探测工具链（装好缺失组件后的唯一出口）+ 禁用态 hint |
 * | 目录 | 复制路径 / 复制相对路径 / 显示（仅 Local 非归档）/ 重新加载 |
 * | 文件 | 在编辑器中打开 / 复制路径 / 复制相对路径 / 显示（仅 Local 非归档） |
 *
 * 归档节点（JDK `src.zip` / `-sources.jar`）没有文件系统实体：`Reveal` 不可用，
 * 复制路径给 `archive!/entry` 合成形态（诚实标注它不在磁盘上）。
 */
import type { ContextMenuItem } from '@/shared/components/ContextMenu';
import {
  ClipboardCopy,
  Copy,
  FileText,
  FolderOpen,
  RefreshCw,
  RotateCw,
} from '@/shared/components/icons';

import type { ExternalNodeMeta } from './externalLibraryTree';

export interface ExternalContextMenuContext {
  /** 目标环境是否 Local（`reveal_in_file_manager` 只能在宿主上执行）。 */
  isLocal: boolean;
  copyToClipboard: (text: string, label: string) => Promise<boolean>;
  /** 在系统文件管理器中显示（绝对路径，仅 Local）。 */
  revealInFileManager?: (absolutePath: string) => void;
  /** 打开外部文件（只读 tab；归档叶子经后端落盘）。 */
  openFile: (id: string) => void;
  /** 重新加载该节点子项（丢弃缓存后重新列举）。 */
  reload: (id: string) => void;
  /** 重新探测该语言的外部根（force）。 */
  rescan: (id: string) => void;
  /** 顶层节点：全部语言重新探测。 */
  rescanAll: () => void;
}

/** 归档节点的诚实路径形态（条目不在磁盘上，`!` 分隔归档与条目）。 */
export function archiveDisplayPath(meta: ExternalNodeMeta): string {
  const archivePath = meta.archive?.archivePath ?? meta.rootPath;
  const entry = meta.archive?.entryPath ?? '';
  return entry ? `${archivePath}!/${entry}` : archivePath;
}

/**
 * 构造外部节点的右键菜单项（`meta === null` = 顶层 External Libraries 合成节点）。
 *
 * 顺序契约（与工作区菜单同族）：主操作 → 复制 → 定位/重新加载 → 重新探测。
 */
export function buildExternalContextMenuItems(
  meta: ExternalNodeMeta | null,
  ctx: ExternalContextMenuContext,
): ContextMenuItem[] {
  // 顶层合成节点：没有路径可复制，只给「全部重新探测」。
  if (!meta) {
    return [
      {
        label: 'Rescan Toolchains',
        icon: RotateCw,
        action: () => ctx.rescanAll(),
      },
    ];
  }

  const items: ContextMenuItem[] = [];
  const isArchive = Boolean(meta.archive);
  const isFile = meta.kind === 'file';
  const isLibraryRoot = meta.kind === 'library';

  // ① 主操作：文件可打开（不可用根没有内容可开）。
  if (isFile && !meta.disabled) {
    items.push({
      label: 'Open in Editor',
      icon: FileText,
      action: () => ctx.openFile(meta.id),
    });
    items.push({ separator: true });
  }

  // ② 复制路径：归档给合成形态（不在磁盘上，不假装是真实路径）。
  items.push({
    label: 'Copy Path',
    icon: Copy,
    action: () => {
      void ctx.copyToClipboard(isArchive ? archiveDisplayPath(meta) : meta.id, 'path');
    },
  });
  if (!isLibraryRoot && !isArchive) {
    items.push({
      label: 'Copy Relative Path',
      icon: ClipboardCopy,
      action: () => {
        void ctx.copyToClipboard(meta.id, 'path');
      },
    });
  }

  // ③ 在文件管理器中显示：只有真实文件系统路径 + Local 环境才能执行。
  if (!isArchive && ctx.isLocal && ctx.revealInFileManager) {
    items.push({ separator: true });
    items.push({
      label: 'Reveal in File Manager',
      icon: FolderOpen,
      action: () => ctx.revealInFileManager?.(meta.id),
    });
  }

  // ④ 不可用根：hint 以禁用项呈现（可读，但点了没动作 —— 不编造空 action）。
  if (meta.disabled && meta.hint) {
    items.push({ separator: true });
    items.push({ label: meta.hint, disabled: true });
  }

  // ⑤ 重新加载（列子项）与重新探测（force 重跑工具链探针）。
  items.push({ separator: true });
  if (!meta.disabled) {
    items.push({
      label: isArchive ? 'Reload Archive' : 'Reload',
      icon: RefreshCw,
      action: () => ctx.reload(meta.id),
    });
  }
  items.push({
    label: 'Rescan Toolchain',
    icon: RotateCw,
    action: () => ctx.rescan(meta.id),
  });

  return items;
}
