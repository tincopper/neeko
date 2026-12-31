import { resolveNodeStatus } from './nodeStatus';
import {
  HIGHLIGHTED_NAME_CLASS,
  STATUS_PRESENTATION,
  statusToNameColorClass,
} from './presentation';
import type { Decoration, GitStatusSummary } from './types';

/**
 * 纯函数投影：path → Decoration（PR 变更树消费）。
 * 语义判定委托 resolveNodeStatus，本函数只做 Decoration 形状投影。
 * - 文件取自身摘要、目录取文件夹摘要；
 * - ignored 与变更共存时 git 状态优先（不灰化）。
 *
 * `highlighted` = 调用方这一行是否处于选中/激活态（有背景高亮）。
 * 命名与 `statusToNameColorClass` / `summaryToLabelClass` 保持一致 ——
 * 同一概念不得出现第二个名字（曾叫 `isActive`，但调用方传的是 `isSelected`）。
 */
export function resolveDecoration(
  path: string,
  isDir: boolean,
  fileSummaries: ReadonlyMap<string, GitStatusSummary>,
  folderSummaries: ReadonlyMap<string, GitStatusSummary>,
  ignoredSet: ReadonlySet<string> | undefined,
  highlighted: boolean,
  /** 折叠 untracked 目录条目（collectCollapsedDirs 产物）；后代节点继承目录态色 */
  collapsedDirs?: ReadonlyArray<string>,
): Decoration | null {
  const { status, ignored } = resolveNodeStatus(path, isDir, {
    fileSummaries,
    folderSummaries,
    ignoredSet,
    collapsedDirs,
  });

  if (status) {
    const p = STATUS_PRESENTATION[status];
    return {
      color: statusToNameColorClass(status, ignored, highlighted),
      badge: p.badge,
      chip: p.chipClass,
      dot: p.dotClass,
      dimmed: false,
    };
  }

  if (ignored) {
    // 被忽略的高亮行同样回中性色（高亮行不画灰字，理由同 statusToNameColorClass）
    const color = highlighted ? HIGHLIGHTED_NAME_CLASS : 'text-text-muted';
    return { color, dimmed: color === 'text-text-muted' };
  }
  if (highlighted) {
    return { color: HIGHLIGHTED_NAME_CLASS, dimmed: false };
  }
  return null;
}
