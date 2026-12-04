/**
 * 缩进检测（C3）：从文件现有内容判断「Tab 还是几个空格」。
 *
 * 对齐 VSCode `detectIndentation` 的默认行为（简化版）：
 * 1. 只采样前 `maxLines` 行（大文件不必全扫）；
 * 2. 跳过空行与块注释续行（行首 `*` 的对齐不代表缩进风格）；
 * 3. Tab 行 vs 空格行多数决；
 * 4. 空格：取「相邻非空行缩进差」的众数，再归一化到 2 / 4 / 8 候选；
 * 5. 证据不足（缩进行 < 3）返回 `null`，由语言惯例兜底。
 *
 * 纯函数：不读 store、不碰 EditorView，测试可穷举。
 */
export type IndentUnit = { kind: 'tab' } | { kind: 'space'; width: number };

const SPACE_CANDIDATES = [2, 4, 8] as const;
/** 少于这么多条缩进行就认为证据不足（单行缩进可能只是对齐）。 */
const MIN_EVIDENCE_LINES = 3;

export function detectIndent(text: string, maxLines = 1000): IndentUnit | null {
  if (!text) return null;

  const lines = text.split('\n', maxLines + 1).slice(0, maxLines);
  let tabLines = 0;
  let spaceLines = 0;
  let prevIndent = 0;
  let prevHasCode = false;
  const diffCounts = new Map<number, number>();

  for (const line of lines) {
    if (!line.trim()) {
      prevHasCode = false;
      continue;
    }
    // 块注释续行（` * ...`）的对齐缩进不代表代码缩进风格。
    if (/^\s*\*/.test(line)) continue;

    const leading = /^(\s*)/.exec(line)?.[1] ?? '';
    if (leading.includes('\t')) {
      tabLines += 1;
    } else if (leading.length > 0) {
      spaceLines += 1;
      // 只在「上一行有代码」时计差：空行隔断后的绝对缩进不是层级递增。
      if (prevHasCode && leading.length > prevIndent) {
        const diff = leading.length - prevIndent;
        diffCounts.set(diff, (diffCounts.get(diff) ?? 0) + 1);
      }
      prevIndent = leading.length;
    } else {
      prevIndent = 0;
    }
    prevHasCode = true;
  }

  if (tabLines >= MIN_EVIDENCE_LINES && tabLines > spaceLines) return { kind: 'tab' };
  if (spaceLines < MIN_EVIDENCE_LINES) return null;

  let bestDiff: number | null = null;
  let bestCount = 0;
  for (const [diff, count] of diffCounts) {
    if (count > bestCount) {
      bestDiff = diff;
      bestCount = count;
    }
  }
  if (bestDiff === null) return null;

  return { kind: 'space', width: nearestCandidate(bestDiff) };
}

/** 归一化到 2 / 4 / 8；平局取较小值（与 VSCode 的保守偏好一致）。 */
function nearestCandidate(diff: number): number {
  let best: number = SPACE_CANDIDATES[0];
  let bestDistance = Math.abs(diff - best);
  for (const candidate of SPACE_CANDIDATES.slice(1)) {
    const distance = Math.abs(diff - candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}
