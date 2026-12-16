/**
 * Console 路径链接纯解析引擎（零 IO、零 store、零语言分支）。
 *
 * 输入一行文本 → 输出非重叠的 `ConsoleLinkSpan[]`（按 start 升序）。规则全部来自
 * `rules.ts` 的声明式数据表；路径是否存在/是否在工作区由上层 `ConsoleLinkSession` 校验。
 */
import { CONSOLE_LINK_RULES, URL_PATTERN } from './rules';
import type { ConsoleLinkRule, ConsoleLinkSpan } from './types';

export type { ConsoleLinkRule, ConsoleLinkSpan } from './types';

interface Candidate extends ConsoleLinkSpan {
  priority: number;
}

interface Range {
  start: number;
  end: number;
}

function collectUrlRanges(text: string): Range[] {
  const ranges: Range[] = [];
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function overlapsAny(start: number, end: number, ranges: readonly Range[]): boolean {
  return ranges.some((range) => start < range.end && end > range.start);
}

function parsePositiveInt(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function matchRule(text: string, rule: ConsoleLinkRule): Candidate[] {
  const out: Candidate[] = [];
  rule.pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = rule.pattern.exec(text)) !== null) {
    const groups = match.groups;
    if (!groups?.path) continue;
    const linkText = groups.link ?? match[0];
    const linkOffset = match[0].indexOf(linkText);
    if (linkOffset < 0) continue;
    const start = match.index + linkOffset;
    const end = start + linkText.length;
    out.push({
      start,
      end,
      text: linkText,
      path: groups.path,
      line: parsePositiveInt(groups.line),
      column: parsePositiveInt(groups.column),
      ruleId: rule.id,
      priority: rule.priority,
    });
  }
  return out;
}

/**
 * 解析一行文本里的文件路径链接候选。
 *
 * 阶段：① 收集 URL 区间并排除重叠候选；② 每条规则全局匹配；③ 按
 * priority 降序 / 长度降序 / start 升序贪心仲裁重叠；④ 按 start 升序输出。
 */
export function parseConsoleLinks(text: string): ConsoleLinkSpan[] {
  if (!text) return [];
  const urlRanges = collectUrlRanges(text);
  const candidates = CONSOLE_LINK_RULES.flatMap((rule) =>
    matchRule(text, rule).filter((c) => !overlapsAny(c.start, c.end, urlRanges)),
  );
  candidates.sort(
    (a, b) => b.priority - a.priority || b.end - b.start - (a.end - a.start) || a.start - b.start,
  );

  const accepted: ConsoleLinkSpan[] = [];
  for (const candidate of candidates) {
    const overlaps = accepted.some(
      (kept) => candidate.start < kept.end && candidate.end > kept.start,
    );
    if (overlaps) continue;
    accepted.push({
      start: candidate.start,
      end: candidate.end,
      text: candidate.text,
      path: candidate.path,
      line: candidate.line,
      column: candidate.column,
      ruleId: candidate.ruleId,
    });
  }
  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}
