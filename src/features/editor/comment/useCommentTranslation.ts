/**
 * 注释翻译控制器：提取注释 → 分组 → 门禁分类 → 分段 → 引擎 → 组级 entries。
 *
 * 控制器不依赖 CodeMirror，只产出 CommentTranslationEntry（位置 + 译文），由调用方推送。
 * entry 是组级的（组内译文段与 code 原文行混排重建），不是段级。
 * 所有索引（行首表 / 声明节点）只建一次，避免按组重建的 O(n²)。
 * 每次运行的 pending 只在本次作业内存在；结束 / 中止时清除，不残留加载态。
 */
import { createLineStarts } from '@/features/runner';

import { detectFamily, type LanguageFamily } from '../language/commentSyntax';

import { classifyBlock, createDeclIndex, type DeclIndex } from './classifyBlock';
import { commentAddress } from './commentAddress';
import type { CommentTranslationEntry } from './commentTranslations';
import type { LineRange, TranslationScopeOptions } from './commentTypes';
import { extractComments, type TreeLike } from './extractComments';
import type { CommentFailureDetail, FailureDetail, FailureKind } from './failureDetails';
import { groupComments, type CommentGroup } from './groupComments';
import { rebuildBlock, type RebuildInput } from './rebuildBlock';
import { segmentBlock, type Segment, type SegmentBlock } from './segmentBlock';
import {
  translateSegments,
  type AbortSignalLike,
  type EngineSegment,
  type Progress,
  type SegmentOutcome,
  type TranslateTurn,
} from './translateSegments';
import type { TranslationCache } from './translationCache';

export interface SkipSummary {
  byKind: Record<string, number>;
  codeSegments: number;
  blankSegments: number;
}

export interface CommentTranslationResult {
  entries: CommentTranslationEntry[];
  skipped: SkipSummary;
  requestedSegments: number;
  translatedSegments: number;
  cacheHits: number;
  failedAddresses: string[];
  failureReasons: Record<string, string>;
  failureKinds: Record<string, FailureKind>;
  failures: CommentFailureDetail[];
  aborted: boolean;
}

export interface RunCommentTranslationOptions extends TranslationScopeOptions {
  filePath: string;
  source: string;
  tree: TreeLike | null;
  targetLanguage: string;
  turn?: TranslateTurn;
  cache: TranslationCache;
  signal?: AbortSignalLike;
  retryFailed?: boolean;
  /** 作用域运行时的既有 entries：作用域外原样保留。 */
  previousEntries?: readonly CommentTranslationEntry[];
  onProgress?: (progress: Progress) => void;
  /** 增量推送完整 entries（pending 出现 / 组 settled / 结束清理）。 */
  onUpdate?: (entries: readonly CommentTranslationEntry[]) => void;
}

interface PendingSegment extends EngineSegment {
  forbiddenTexts: string[];
  groupKey: number;
}

interface GroupPlan {
  group: CommentGroup;
  block: SegmentBlock;
  addresses: Map<Segment, string>;
}

interface GroupState {
  plan: GroupPlan;
  groupKey: number;
  from: number;
  to: number;
  addresses: Set<string>;
  settled: Set<string>;
  outcomes: Map<string, SegmentOutcome>;
}

/**
 * 把引擎的段级失败详情映射到注释组（带 groupKey / 行范围）。
 * 同一 address 被多个组共享时每个组各产一条；未命中任何组的 address 丢弃。
 */
function mapFailureDetails(
  failures: readonly FailureDetail[],
  plans: readonly GroupPlan[],
): CommentFailureDetail[] {
  if (failures.length === 0) return [];
  const locations = new Map<
    string,
    Array<{ groupKey: number; fromLine: number; toLine: number }>
  >();
  for (const plan of plans) {
    const location = {
      groupKey: plan.group.startLine,
      fromLine: plan.group.startLine,
      toLine: plan.group.endLine,
    };
    for (const address of new Set(plan.addresses.values())) {
      const list = locations.get(address);
      if (list) list.push(location);
      else locations.set(address, [location]);
    }
  }

  const mapped: CommentFailureDetail[] = [];
  for (const failure of failures) {
    for (const location of locations.get(failure.address) ?? []) {
      mapped.push({ ...failure, ...location });
    }
  }
  return mapped;
}

function positionOfLines(
  startLine: number,
  endLine: number,
  lineStarts: readonly number[],
  source: string,
): { from: number; to: number } {
  const from = lineStarts[startLine - 1] ?? 0;
  const endLineStart = lineStarts[endLine - 1] ?? from;
  const tail = source.slice(endLineStart).split(/\r?\n/, 1)[0] ?? '';
  const to = endLineStart + tail.length;
  return { from, to: Math.max(to, from) };
}

const BLOCK_PREFIX = ' * ';

function prefixOf(block: SegmentBlock): string {
  if (block.shape === 'block') return BLOCK_PREFIX;
  if (block.shape === 'docstring') return '';
  const first = block.segments.find(
    (segment) => segment.kind === 'prose' || segment.kind === 'tag',
  );
  return first?.prefix ?? '';
}

function withoutBlockMarkers(block: SegmentBlock, group: CommentGroup): Segment[] {
  if (block.shape !== 'block') return block.segments;
  const { blockOpen, blockClose } = group.units[0];
  const segments = [...block.segments];
  const isMarker = (segment: Segment | undefined, marker: string | null): boolean =>
    segment !== undefined &&
    marker !== null &&
    segment.kind === 'blank' &&
    segment.lines.every((line) => line.trim() === marker);

  if (isMarker(segments[0], blockOpen)) segments.shift();
  if (isMarker(segments[segments.length - 1], blockClose)) segments.pop();
  return segments;
}

function rebuildInputOf(plan: GroupPlan, texts: ReadonlyMap<Segment, string>): RebuildInput {
  const { group, block } = plan;
  return {
    shape: block.shape,
    prefix: prefixOf(block),
    indent: group.indent,
    ...(block.shape === 'docstring' ? { docstring: group.units[0].docstring! } : {}),
    segments: withoutBlockMarkers(block, group).map((segment) => ({
      kind: segment.kind,
      lines: segment.lines,
      text: texts.get(segment) ?? '',
    })),
  };
}

/**
 * 合并作用域运行结果与既有 entries。
 *
 * keepPrevious=false（整文件）→ 整体替换；true（单组重试 / 选区）→ 保留本次未重新产出的
 * 旧 entry（重试无产出时不至于让界面比之前更差），再按文档顺序合并。
 */
export function mergeCommentEntries(
  previous: readonly CommentTranslationEntry[],
  current: readonly CommentTranslationEntry[],
  keepPrevious = false,
): CommentTranslationEntry[] {
  if (!keepPrevious) return [...current];
  const replaced = new Set(
    current.map((entry) => entry.groupKey).filter((key): key is number => key !== undefined),
  );
  const kept = previous.filter(
    (entry) => entry.groupKey === undefined || !replaced.has(entry.groupKey),
  );
  const merged = [...kept, ...current];
  merged.sort((a, b) => a.from - b.from || a.to - b.to);
  return merged;
}

function intersectsLines(group: CommentGroup, range: LineRange): boolean {
  return group.startLine <= range.endLine && group.endLine >= range.startLine;
}

export async function runCommentTranslation(
  options: RunCommentTranslationOptions,
): Promise<CommentTranslationResult> {
  const {
    filePath,
    source,
    tree,
    targetLanguage,
    turn,
    cache,
    signal,
    retryFailed = true,
    onlyGroups,
    previousEntries,
    onProgress,
    onUpdate,
    cacheOnly = false,
    rangeLines,
  } = options;

  const family: LanguageFamily = detectFamily(filePath);
  const skipped: SkipSummary = { byKind: {}, codeSegments: 0, blankSegments: 0 };
  const scoped = onlyGroups !== undefined || rangeLines !== undefined;

  const empty = (): CommentTranslationResult => ({
    entries: mergeCommentEntries(previousEntries ?? [], [], scoped),
    skipped,
    requestedSegments: 0,
    translatedSegments: 0,
    cacheHits: 0,
    failedAddresses: [],
    failureReasons: {},
    failureKinds: {},
    failures: [],
    aborted: false,
  });

  if (family === 'unknown') return empty();

  const units = extractComments({ family, tree, source });
  const groups = groupComments(units, { source, family });
  const lineStarts = createLineStarts(source);
  const declIndex: DeclIndex | null = createDeclIndex(tree);

  const pending: PendingSegment[] = [];
  const plans: GroupPlan[] = [];
  const scope = onlyGroups === undefined ? null : new Set(onlyGroups);

  for (const group of groups) {
    if (scope !== null && !scope.has(group.startLine)) continue;
    if (rangeLines !== undefined && !intersectsLines(group, rangeLines)) continue;
    const verdict = classifyBlock(group, { source, family, tree, lineStarts, declIndex });

    if (!verdict.translatable) {
      skipped.byKind[verdict.kind] = (skipped.byKind[verdict.kind] ?? 0) + 1;
      continue;
    }

    const block = segmentBlock(group);
    const forbiddenTexts = block.segments
      .filter((segment) => segment.kind === 'code' || segment.kind === 'fence')
      .map((segment) => segment.text);

    const plan: GroupPlan = { group, block, addresses: new Map() };
    for (const segment of block.segments) {
      if (segment.kind === 'code' || segment.kind === 'fence') {
        skipped.codeSegments++;
        continue;
      }
      if (segment.kind === 'blank') {
        skipped.blankSegments++;
        continue;
      }
      if (!segment.translatable) continue;

      const address = commentAddress(segment.text);
      plan.addresses.set(segment, address);
      pending.push({ address, text: segment.text, forbiddenTexts, groupKey: group.startLine });
    }

    if (plan.addresses.size > 0) plans.push(plan);
  }

  if (pending.length === 0) return empty();

  const states: GroupState[] = plans.map((plan) => {
    const { from, to } = positionOfLines(
      plan.group.startLine,
      plan.group.endLine,
      lineStarts,
      source,
    );
    return {
      plan,
      groupKey: plan.group.startLine,
      from,
      to,
      addresses: new Set(plan.addresses.values()),
      settled: new Set(),
      outcomes: new Map(),
    };
  });
  const statesByAddress = new Map<string, GroupState[]>();
  for (const state of states) {
    for (const address of state.addresses) {
      const list = statesByAddress.get(address);
      if (list) list.push(state);
      else statesByAddress.set(address, [state]);
    }
  }

  const currentEntries = new Map<number, CommentTranslationEntry>();
  const sortedCurrentEntries = (): CommentTranslationEntry[] =>
    [...currentEntries.values()].sort((a, b) => a.from - b.from || a.to - b.to);

  const publish = (): readonly CommentTranslationEntry[] => {
    const merged = mergeCommentEntries(previousEntries ?? [], sortedCurrentEntries(), scoped);
    onUpdate?.(merged);
    return merged;
  };

  const buildSettledEntry = (state: GroupState): CommentTranslationEntry | null => {
    const texts = new Map<Segment, string>();
    let reason: string | undefined;
    let failureKind: FailureKind | undefined;

    for (const [segment, address] of state.plan.addresses) {
      const outcome = state.outcomes.get(address);
      if (!outcome) continue;
      if (outcome.status === 'translated') {
        texts.set(segment, outcome.text);
        continue;
      }
      if (reason === undefined) {
        reason = outcome.reason;
        failureKind = outcome.failureKind;
      }
    }

    if (texts.size === 0 && reason === undefined) return null;

    const text = rebuildBlock(rebuildInputOf(state.plan, texts)).join('\n');
    return {
      from: state.from,
      to: state.to,
      text,
      groupKey: state.groupKey,
      ...(reason === undefined ? {} : { reason }),
      ...(failureKind === undefined ? {} : { failureKind }),
    };
  };

  const handleOutcomes = (outcomes: readonly SegmentOutcome[]): void => {
    let published = false;
    for (const outcome of outcomes) {
      for (const state of statesByAddress.get(outcome.address) ?? []) {
        if (state.settled.has(outcome.address)) continue;
        state.settled.add(outcome.address);
        state.outcomes.set(outcome.address, outcome);
        if (state.settled.size !== state.addresses.size) continue;
        const entry = buildSettledEntry(state);
        if (entry) currentEntries.set(state.groupKey, entry);
        else currentEntries.delete(state.groupKey);
        published = true;
      }
    }
    if (published) publish();
  };

  if (!cacheOnly) {
    for (const state of states) {
      currentEntries.set(state.groupKey, {
        from: state.from,
        to: state.to,
        text: '',
        groupKey: state.groupKey,
        pending: true,
      });
    }
    publish();
  }

  const engine = await translateSegments({
    segments: pending,
    targetLanguage,
    turn,
    cache,
    signal,
    retryFailed,
    cacheOnly,
    onProgress,
    onOutcomes: handleOutcomes,
  });

  for (const [groupKey, entry] of currentEntries) {
    if (entry.pending) currentEntries.delete(groupKey);
  }
  const entries = publish();

  let translatedSegments = 0;
  for (const state of states) {
    if (state.settled.size !== state.addresses.size) continue;
    for (const address of state.plan.addresses.values()) {
      const outcome = state.outcomes.get(address);
      if (outcome?.status === 'translated') translatedSegments++;
    }
  }

  return {
    entries: [...entries],
    skipped,
    requestedSegments: pending.length,
    translatedSegments,
    cacheHits: engine.cacheHits,
    failedAddresses: engine.failedAddresses,
    failureReasons: engine.failureReasons,
    failureKinds: engine.failureKinds,
    failures: mapFailureDetails(engine.failures, plans),
    aborted: engine.aborted,
  };
}

export { DEFAULT_COMMENT_MODE } from './commentTypes';
