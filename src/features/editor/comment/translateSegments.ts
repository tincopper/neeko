/**
 * 注释译文引擎（编排层）：去重 → 查缓存 → 补漏（按组凑批 + 有界并发）→ 校验 → 回写缓存。
 *
 * 传输由注入的 TranslateTurn 承担，引擎不直接调用 IPC；单段失败只影响自身，永远返回结果。
 * 校验在回写缓存之前：坏译文不能进缓存。中止按批间检测，已完成成果保留。
 */
import { planTranslationBatches } from '../translation/batches';
import type { SourceBlock } from '../translation/blocks';
import { parseTranslationResponse } from '../translation/prompt';

import { truncateDiagnosticText, type FailureDetail, type FailureKind } from './failureDetails';
import { cacheKey, COMMENT_TRANSLATION_PROFILE, type TranslationCache } from './translationCache';
import { verifyComment, type VerifyRule } from './verifyComment';

export type { FailureKind } from './failureDetails';

export interface AbortSignalLike {
  aborted: boolean;
}

export interface TranslateTurn {
  run(prompt: string, signal?: AbortSignalLike): Promise<string>;
}

export interface EngineSegment {
  address: string;
  text: string;
  /** 同组内 code/fence 原文；出现即模型幻觉复述。 */
  forbiddenTexts?: readonly string[];
  /** 所属注释组（`CommentGroup.startLine`）—— 有它时不同组不混批。 */
  groupKey?: number;
}

/** 一段的最终结果；strict 重试结束后才产出，避免组提前 settled。 */
export type SegmentOutcome =
  | { address: string; status: 'translated'; text: string }
  | {
      address: string;
      status: 'failed';
      reason?: string;
      failureKind?: FailureKind;
      attempts: number;
      rawResponse?: string;
      errorStack?: string;
    };

export interface Progress {
  total: number;
  done: number;
  failed: number;
  cached: number;
}

export interface TranslateSegmentsResult {
  translations: Record<string, string>;
  failedAddresses: string[];
  failureReasons: Record<string, string>;
  failureKinds: Record<string, FailureKind>;
  failures: FailureDetail[];
  cacheHits: number;
  aborted: boolean;
}

export interface TranslateSegmentsOptions {
  segments: readonly EngineSegment[];
  targetLanguage: string;
  /** cacheOnly 模式可省略；非 cacheOnly 缺它是编程错误（显式抛错）。 */
  turn?: TranslateTurn;
  cache: TranslationCache;
  profileVersion?: string;
  tokenBudget?: number;
  concurrency?: number;
  signal?: AbortSignalLike;
  retryFailed?: boolean;
  onlyAddresses?: readonly string[];
  rules?: readonly VerifyRule[];
  onProgress?: (progress: Progress) => void;
  onOutcomes?: (outcomes: readonly SegmentOutcome[]) => void;
  cacheOnly?: boolean;
}

function normalizeForDedup(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const DEFAULT_TOKEN_BUDGET = 3000;
const DEFAULT_CONCURRENCY = 2;

function buildPrompt(
  batch: readonly EngineSegment[],
  targetLanguage: string,
  strict: boolean,
): string {
  const segments = batch.map((segment, index) => `[${index}] ${segment.text}`).join('\n\n');
  const rules = [
    `You are translating source-code comments into ${targetLanguage}.`,
    '',
    'Rules:',
    '- Preserve inline markdown/code spans (e.g. `code`) exactly as-is.',
    '- Preserve placeholders such as {0}, {name}, %s, %d, ${x} exactly as-is.',
    '- Preserve doc tags and their names (@param name, :param name:) — translate only the description.',
    '- Preserve URLs exactly as-is.',
    '- Do not translate identifiers, file paths or error messages.',
    '- Return ONLY a JSON array of strings: item i is the translation of segment [i].',
    '- No commentary, no code fences.',
  ];
  if (strict) {
    rules.push(
      '- IMPORTANT: a previous attempt failed validation. Keep every placeholder, doc tag name and code span verbatim.',
    );
  }
  return [...rules, '', 'Segments:', '', segments].join('\n');
}

export const parseTranslationArray = parseTranslationResponse;

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const width = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runners = Array.from({ length: width }, async () => {
    for (;;) {
      const index = cursor++;
      const item = items[index];
      if (item === undefined) return;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

/** 有 groupKey 时组内按 token 预算合批，不同组不混批（批是渐进可见的最小单位）。 */
function planBatches(pending: readonly EngineSegment[], tokenBudget: number): EngineSegment[][] {
  const byAddress = new Map(pending.map((segment) => [segment.address, segment]));
  const toBlocks = (segments: readonly EngineSegment[]): SourceBlock[] =>
    segments.map((segment) => ({ id: segment.address, kind: 'paragraph', text: segment.text }));
  const mapBack = (batch: readonly SourceBlock[]): EngineSegment[] =>
    batch
      .map((item) => byAddress.get(item.id))
      .filter((segment): segment is EngineSegment => segment !== undefined);

  if (!pending.some((segment) => segment.groupKey !== undefined)) {
    return planTranslationBatches(toBlocks(pending), tokenBudget).map(mapBack);
  }

  const groups = new Map<number | undefined, EngineSegment[]>();
  for (const segment of pending) {
    const list = groups.get(segment.groupKey);
    if (list) list.push(segment);
    else groups.set(segment.groupKey, [segment]);
  }
  return [...groups.values()].flatMap((group) =>
    planTranslationBatches(toBlocks(group), tokenBudget).map(mapBack),
  );
}

export async function translateSegments(
  options: TranslateSegmentsOptions,
): Promise<TranslateSegmentsResult> {
  const {
    segments,
    targetLanguage,
    turn,
    cache,
    profileVersion = COMMENT_TRANSLATION_PROFILE,
    tokenBudget = DEFAULT_TOKEN_BUDGET,
    concurrency = DEFAULT_CONCURRENCY,
    signal = { aborted: false },
    retryFailed = true,
    onlyAddresses,
    rules,
    onProgress,
    onOutcomes,
    cacheOnly = false,
  } = options;

  const scope = onlyAddresses === undefined ? null : new Set(onlyAddresses);
  const scopedSegments =
    scope === null ? segments : segments.filter((segment) => scope.has(segment.address));

  const translations: Record<string, string> = {};
  /**
   * 失败登记表 —— **唯一**的失败事实源。
   *
   * `failedAddresses` / `failureReasons` / `failureKinds` 都在返回前由它派生。
   * 曾经它们是各自独立的可变 Map，strict 重试成功时必须「四处同删」，
   * 漏一处就残留旧分类。
   */
  const failuresByAddress = new Map<string, FailureDetail>();

  const uniqueByText = new Map<string, EngineSegment>();
  for (const segment of scopedSegments) {
    if (!segment.text.trim()) continue;
    const key = normalizeForDedup(segment.text);
    if (!uniqueByText.has(key)) uniqueByText.set(key, segment);
  }
  const pending0 = [...uniqueByText.values()];
  const total = pending0.length;

  const aliases = new Map<string, string[]>();
  for (const segment of scopedSegments) {
    if (!segment.text.trim()) continue;
    const canonical = normalizeForDedup(segment.text);
    const list = aliases.get(canonical) ?? [];
    if (!list.includes(segment.address)) list.push(segment.address);
    aliases.set(canonical, list);
  }

  const keys = new Map<string, string>();
  for (const segment of pending0) {
    keys.set(segment.address, cacheKey(profileVersion, targetLanguage, segment.address));
  }

  const hits = await cache.getMany([...keys.values()]);
  const pending: EngineSegment[] = [];
  const hitOutcomes: SegmentOutcome[] = [];
  for (const segment of pending0) {
    const key = keys.get(segment.address);
    const hit = key ? hits.get(key) : undefined;
    if (hit && hit.source === segment.text) {
      const canonical = normalizeForDedup(segment.text);
      for (const address of aliases.get(canonical) ?? [segment.address]) {
        translations[address] = hit.text;
        hitOutcomes.push({ address, status: 'translated', text: hit.text });
      }
    } else {
      pending.push(segment);
    }
  }
  const cacheHits = Object.keys(translations).length;
  let done = cacheHits;

  onProgress?.({ total, done, failed: 0, cached: cacheHits });
  if (hitOutcomes.length > 0) onOutcomes?.(hitOutcomes);

  if (cacheOnly) {
    return {
      translations,
      failedAddresses: [],
      failureReasons: {},
      failureKinds: {},
      failures: [],
      cacheHits,
      aborted: signal.aborted,
    };
  }

  if (!turn) {
    throw new Error('translateSegments: `turn` is required unless `cacheOnly` is true');
  }
  const activeTurn = turn;

  const emitProgress = () => {
    onProgress?.({ total, done, failed: failuresByAddress.size, cached: cacheHits });
  };

  const acceptBatch = async (
    batch: readonly EngineSegment[],
    raw: string,
    attempt: number,
  ): Promise<EngineSegment[]> => {
    const parsed = parseTranslationArray(raw, batch.length);
    const truncatedRaw = truncateDiagnosticText(raw);
    const accepted: Array<readonly [string, { source: string; text: string; at: number }]> = [];
    const rejected: EngineSegment[] = [];

    const recordFailure = (segment: EngineSegment, reason: string): void => {
      rejected.push(segment);
      failuresByAddress.set(segment.address, {
        address: segment.address,
        source: segment.text,
        kind: 'validation',
        reason,
        rawResponse: truncatedRaw,
        attempts: attempt,
      });
    };

    batch.forEach((segment, index) => {
      const candidate = parsed[index];
      if (candidate === null || candidate === undefined) {
        recordFailure(segment, 'missing segment in response');
        return;
      }
      const verdict = verifyComment({
        source: segment.text,
        translation: candidate,
        forbiddenTexts: segment.forbiddenTexts,
        rules,
      });
      if (!verdict.ok) {
        recordFailure(segment, verdict.reason ?? 'validation failed');
        return;
      }
      const canonical = normalizeForDedup(segment.text);
      for (const address of aliases.get(canonical) ?? [segment.address]) {
        translations[address] = candidate;
      }
      const key = keys.get(segment.address);
      if (key) accepted.push([key, { source: segment.text, text: candidate, at: Date.now() }]);
      failuresByAddress.delete(segment.address);
      done++;
    });

    if (accepted.length > 0) await cache.setMany(accepted);
    return rejected;
  };

  const runBatch = async (
    batch: readonly EngineSegment[],
    strict: boolean,
    attempt: number,
  ): Promise<EngineSegment[]> => {
    const raw = await activeTurn.run(buildPrompt(batch, targetLanguage, strict), signal);
    return acceptBatch(batch, raw, attempt);
  };

  const emitOutcomes = (batch: readonly EngineSegment[], attempts: number): void => {
    if (!onOutcomes) return;
    const outcomes: SegmentOutcome[] = batch.map((segment) => {
      const text = translations[segment.address];
      if (text !== undefined) return { address: segment.address, status: 'translated', text };
      const detail = failuresByAddress.get(segment.address);
      return {
        address: segment.address,
        status: 'failed',
        attempts: detail?.attempts ?? attempts,
        ...(detail === undefined ? {} : { reason: detail.reason, failureKind: detail.kind }),
        ...(detail?.rawResponse === undefined ? {} : { rawResponse: detail.rawResponse }),
        ...(detail?.errorStack === undefined ? {} : { errorStack: detail.errorStack }),
      };
    });
    onOutcomes(outcomes);
  };

  const batches = planBatches(pending, tokenBudget);

  await runWithConcurrency(batches, concurrency, async (engineBatch) => {
    if (signal.aborted || engineBatch.length === 0) return;

    let rejected: EngineSegment[];
    try {
      rejected = await runBatch(engineBatch, false, 1);
    } catch (error) {
      // 用户主动停止导致的 reject 不计失败（保留已完成成果，不带 transport 失败标记）。
      if (signal.aborted) return;
      const reason = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;
      for (const segment of engineBatch) {
        failuresByAddress.set(segment.address, {
          address: segment.address,
          source: segment.text,
          kind: 'transport',
          reason,
          attempts: 1,
          ...(errorStack === undefined ? {} : { errorStack }),
        });
      }
      emitProgress();
      emitOutcomes(engineBatch, 1);
      return;
    }
    emitProgress();

    const retried = retryFailed && rejected.length > 0 && !signal.aborted;
    if (retried) {
      try {
        await runBatch(rejected, true, 2);
      } catch (error) {
        // 重试抛错：保留首轮校验失败原因与 raw（可单组重试），只记 attempts 与错误栈。
        const errorStack = error instanceof Error ? error.stack : undefined;
        for (const segment of rejected) {
          const detail = failuresByAddress.get(segment.address);
          if (!detail) continue;
          failuresByAddress.set(segment.address, {
            ...detail,
            attempts: 2,
            ...(errorStack === undefined ? {} : { errorStack }),
          });
        }
      }
      emitProgress();
    }
    emitOutcomes(engineBatch, retried ? 2 : 1);
  });

  const failures = [...failuresByAddress.values()];
  const failureReasons = Object.fromEntries(
    failures.map((failure): [string, string] => [failure.address, failure.reason]),
  );
  const failureKinds = Object.fromEntries(
    failures.map((failure): [string, FailureKind] => [failure.address, failure.kind]),
  );

  return {
    translations,
    failedAddresses: failures.map((failure) => failure.address),
    failureReasons,
    failureKinds,
    failures,
    cacheHits,
    aborted: signal.aborted,
  };
}
