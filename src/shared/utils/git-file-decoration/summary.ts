import type { FileChange } from '@/shared/types';

import {
  STATUS_PRESENTATION,
  statusToBadgePresentation,
  statusToNameColorClass,
} from './presentation';
import type { BadgeLetter, DominantStatus, GitStatusSummary } from './types';

// ─── Monoid ───────────────────────────────────────────────────────────────────

export function zeroSummary(): GitStatusSummary {
  return {
    staged: { added: 0, modified: 0, deleted: 0 },
    unstaged: { added: 0, modified: 0, deleted: 0 },
    renamed: 0,
    untracked: 0,
    conflict: 0,
  };
}

export function addSummary(a: GitStatusSummary, b: GitStatusSummary): GitStatusSummary {
  return {
    staged: {
      added: a.staged.added + b.staged.added,
      modified: a.staged.modified + b.staged.modified,
      deleted: a.staged.deleted + b.staged.deleted,
    },
    unstaged: {
      added: a.unstaged.added + b.unstaged.added,
      modified: a.unstaged.modified + b.unstaged.modified,
      deleted: a.unstaged.deleted + b.unstaged.deleted,
    },
    renamed: a.renamed + b.renamed,
    untracked: a.untracked + b.untracked,
    conflict: a.conflict + b.conflict,
  };
}

// ─── 内部工具 ─────────────────────────────────────────────────────────────────

/** 路径归一化：反斜杠 → 正斜杠（Windows 下 git 可能输出反斜杠） */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/');
}

function hasDeleted(s: GitStatusSummary): boolean {
  return s.staged.deleted + s.unstaged.deleted > 0;
}

function hasModified(s: GitStatusSummary): boolean {
  return s.staged.modified + s.unstaged.modified > 0;
}

function hasAdded(s: GitStatusSummary): boolean {
  return s.staged.added + s.unstaged.added > 0;
}

/** 主导状态判定（优先级：conflict > deleted > modified > renamed > untracked > added） */
export function dominantStatus(s: GitStatusSummary): DominantStatus | null {
  if (s.conflict > 0) return 'conflict';
  if (hasDeleted(s)) return 'deleted';
  if (hasModified(s)) return 'modified';
  if (s.renamed > 0) return 'renamed';
  if (s.untracked > 0) return 'untracked';
  if (hasAdded(s)) return 'added';
  return null;
}

/** 未合并组合（G6 XY 词表）：任一侧 U，或 AA / DD */
function isUnmergedXy(x: string, y: string): boolean {
  return x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D');
}

/**
 * FileChange → summary（G6 XY 契约版）：
 * - 携带 porcelain XY 时按词表分桶：X → staged 桶（A/M/D/T；R 独立 renamed 计数）、
 *   Y → unstaged 桶（M/D/T；R 计入 renamed）、X=Y='?' → untracked、未合并 → conflict
 *   —— 文件头「staged 恒 0」的临时语义自此转真；
 * - 缺 XY 的旧 payload 回退单一 status 映射（确定性落入 unstaged 桶）。
 */
function fileChangeToSummary(f: FileChange): GitStatusSummary {
  const s = zeroSummary();
  const x = f.index_status;
  const y = f.worktree_status;
  if (x !== undefined && y !== undefined) {
    if (isUnmergedXy(x, y)) {
      s.conflict = 1;
      return s;
    }
    if (x === '?' && y === '?') {
      s.untracked = 1;
      return s;
    }
    switch (x) {
      case 'A':
        s.staged.added = 1;
        break;
      case 'M':
      case 'T':
        s.staged.modified = 1;
        break;
      case 'D':
        s.staged.deleted = 1;
        break;
      case 'R':
        s.renamed = 1;
        break;
      default:
        break;
    }
    switch (y) {
      case 'M':
      case 'T':
        s.unstaged.modified = 1;
        break;
      case 'D':
        s.unstaged.deleted = 1;
        break;
      case 'R':
        s.renamed = s.renamed + 1;
        break;
      default:
        break;
    }
    return s;
  }
  switch (f.status) {
    case 'Added':
      s.unstaged.added = 1;
      break;
    case 'Modified':
      s.unstaged.modified = 1;
      break;
    case 'Renamed':
      s.renamed = 1;
      break;
    case 'Deleted':
      s.unstaged.deleted = 1;
      break;
    case 'Untracked':
      s.untracked = 1;
      break;
  }
  return s;
}

/**
 * ignoredSet 判定：沿祖先链逐级上行匹配。
 * `9dbd7255` 对忽略目录做剪枝后，深层后代不在集合内，仅自查命中必漏；
 * 语义等价于已删除的 FileTreeNode.parentIgnored 继承谓词。
 */
/**
 * 收集「折叠 untracked 目录条目」（Rust 不递归 untracked，目录以单条目输出；
 * G1 起显式 `is_dir` 字段，path 无尾斜杠）。输出统一为无尾斜杠目录路径
 * （旧 payload 斜杠条目在此归一化），按字典序排序，供 resolveDecoration
 * 二分前缀匹配：把目录态色下传给已展开可见的后代节点 —— 否则折叠目录内部的
 * 深层文件无任何状态提示。
 */
export function collectCollapsedDirs(files: FileChange[]): string[] {
  const dirs = files
    .filter((f) => f.is_dir ?? f.path.endsWith('/'))
    .map((f) => normalizePath(f.path).replace(/\/+$/, ''))
    .filter((p) => p !== '');
  dirs.sort();
  return dirs;
}

/**
 * 二分查找包含 path 的最近折叠目录前缀（无尾斜杠目录路径，命中判定带目录边界
 * `path === prefix || startsWith(prefix + '/')`，排除兄弟目录前缀误匹配）。
 * 返回命中的目录条目路径，未命中返回 null。
 */
export function findInheritedCollapsedDir(
  path: string,
  collapsedDirs: ReadonlyArray<string> | undefined,
): string | null {
  if (!collapsedDirs || collapsedDirs.length === 0) return null;
  let lo = 0;
  let hi = collapsedDirs.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((collapsedDirs[mid] as string) <= path) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const prefix = idx >= 0 ? (collapsedDirs[idx] as string) : null;
  return prefix !== null && (path === prefix || path.startsWith(`${prefix}/`)) ? prefix : null;
}

export function isPathIgnored(path: string, ignoredSet: ReadonlySet<string> | undefined): boolean {
  if (!ignoredSet || ignoredSet.size === 0) return false;
  const parts = normalizePath(path).split('/');
  // 从完整路径逐级上溯到首个祖先段
  for (let i = parts.length; i >= 1; i--) {
    if (ignoredSet.has(parts.slice(0, i).join('/'))) return true;
  }
  return false;
}

// ─── 公开派生函数 ─────────────────────────────────────────────────────────────

/**
 * 文件级聚合：changed → Map<path, GitStatusSummary>（同 path 多条目 monoid 合并）。
 */
export function buildFileSummaryMap(changed: FileChange[]): Map<string, GitStatusSummary> {
  const out = new Map<string, GitStatusSummary>();
  for (const f of changed) {
    const key = normalizePath(f.path);
    const s = fileChangeToSummary(f);
    const prev = out.get(key);
    out.set(key, prev ? addSummary(prev, s) : s);
  }
  return out;
}

/**
 * 目录聚合：对每个变更文件按 `/` 分段向上累加全部祖先目录（含根段）。
 * deleted 不向目录传播（对齐 Orca shouldPropagateStatus）——删除文件正在消失，
 * 无需在父目录上提示。基于 changed 全集而非展开态：未展开深层祖先也携带摘要。
 *
 * G1 说明：折叠 untracked 目录条目为「无尾斜杠 path + is_dir」后，split 不再
 * 产生其自身目录 key（旧版靠尾斜杠路径的空尾段巧合产出），因此调用方需把
 * `collectCollapsedDirs` 的产物传入 `collapsedDirs`，目录自身才会携带状态色，
 * 后代节点才能经 findInheritedCollapsedDir 继承。
 */
export function buildFolderSummaryMap(
  fileSummaries: Map<string, GitStatusSummary>,
  collapsedDirs?: ReadonlyArray<string>,
): Map<string, GitStatusSummary> {
  const out = new Map<string, GitStatusSummary>();

  // 折叠目录条目自身：以目录身份携带状态（自身作为 folder key）
  if (collapsedDirs) {
    for (const dir of collapsedDirs) {
      const s = fileSummaries.get(dir);
      const propagated = s ? propagatedSummary(s) : null;
      if (propagated) out.set(dir, propagated);
    }
  }

  for (const [path, s] of fileSummaries) {
    // 剥离 deleted 桶后若为空则跳过（纯 deleted 文件不传播）
    const propagated = propagatedSummary(s);
    if (!propagated) continue;

    const parts = path.split('/');
    // 逐级上溯祖先（不含文件自身），含根段（首段）
    for (let i = parts.length - 1; i >= 1; i--) {
      const dirPath = parts.slice(0, i).join('/');
      const prev = out.get(dirPath);
      out.set(dirPath, prev ? addSummary(prev, propagated) : { ...propagated });
    }
  }
  return out;
}

/** 拷贝 summary 并剥离 deleted 桶（供目录传播，删除不向父目录扩散）。 */
function stripDeletedPropagation(s: GitStatusSummary): GitStatusSummary {
  return {
    staged: { ...s.staged, deleted: 0 },
    unstaged: { ...s.unstaged, deleted: 0 },
    renamed: s.renamed,
    untracked: s.untracked,
    conflict: s.conflict,
  };
}

/** 目录传播用：剥离 deleted 后若已无主导状态则返回 null（不向父目录扩散）。 */
function propagatedSummary(s: GitStatusSummary): GitStatusSummary | null {
  const propagated = stripDeletedPropagation(s);
  return dominantStatus(propagated) === null ? null : propagated;
}

/** summary → 行尾徽标（badge 字母 + chip 类）；无状态返回 null */
export function summaryToBadge(s: GitStatusSummary): { badge: BadgeLetter; chip: string } | null {
  return statusToBadgePresentation(dominantStatus(s));
}

/**
 * 文件名着色 class。优先级链唯一实现在 `statusToNameColorClass`，此处只做
 * `summary → dominantStatus` 的投影。
 */
export function summaryToLabelClass(
  s: GitStatusSummary,
  ignored: boolean,
  highlighted: boolean,
): string {
  return statusToNameColorClass(dominantStatus(s), ignored, highlighted);
}

/** 圆点色 class（PR 变更树 status dot 用）；无状态返回空串 */
export function summaryToDotClass(s: GitStatusSummary): string {
  const d = dominantStatus(s);
  if (d === null) return '';
  return STATUS_PRESENTATION[d].dotClass;
}
