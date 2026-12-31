import {
  dominantStatus,
  findInheritedCollapsedDir,
  isPathIgnored,
  normalizePath,
  summaryToBadge,
} from './summary';
import type { NodeGitStatus, NodeStatusInputs } from './types';

/**
 * 单节点语义状态判定（纯函数，呈现之前的全部逻辑）：
 * 1. 文件取自身摘要、目录取 folderSummaries 聚合（含折叠目录自身 key；
 *    deleted 已在构建期剥离、未展开深层祖先基于 changed 全集携带摘要）；
 * 2. 折叠 untracked 目录的可见后代经 findInheritedCollapsedDir 二分前缀继承目录态；
 * 3. ignored 判定沿祖先链逐级上行（isPathIgnored）。
 *
 * `resolveDecoration`（PR 树消费）与本函数共享同一语义核心——语义改这里，
 * 呈现改 statusToNameColorClass / Decoration 投影，二者不得各持一份判定。
 */
export function resolveNodeStatus(
  path: string,
  isDir: boolean,
  inputs: NodeStatusInputs,
): NodeGitStatus {
  const norm = normalizePath(path);
  const ignored = isPathIgnored(norm, inputs.ignoredSet);

  const s = isDir ? inputs.folderSummaries.get(norm) : inputs.fileSummaries.get(norm);
  // 有状态则非空（buildFileSummaryMap 不产空 summary）；防御空 summary 回落
  if (s && summaryToBadge(s)) {
    return { status: dominantStatus(s), ignored };
  }

  // 折叠 untracked 目录的后代继承：深层可见节点无自身/祖先摘要时，
  // 从包裹它的折叠目录条目继承目录态（与 git 状态优先于 ignored 的次序一致）
  const inheritedDir = findInheritedCollapsedDir(norm, inputs.collapsedDirs);
  if (inheritedDir) {
    const inheritedSummary = inputs.folderSummaries.get(inheritedDir);
    if (inheritedSummary && summaryToBadge(inheritedSummary)) {
      return { status: dominantStatus(inheritedSummary), ignored };
    }
  }

  return { status: null, ignored };
}
