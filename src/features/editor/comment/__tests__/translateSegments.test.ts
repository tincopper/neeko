// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  parseTranslationArray,
  translateSegments,
  type EngineSegment,
  type SegmentOutcome,
  type TranslateTurn,
} from '../translateSegments';
import { MemoryCache, cacheKey, COMMENT_TRANSLATION_PROFILE } from '../translationCache';

/**
 * AC12 / AC13 + R4：引擎编排。
 *
 * 流程固定：**去重 → 查缓存 → 补漏 → 校验 → 回写缓存 → 进度**。
 * 全部依赖注入（turn / cache / rules），因此测试不发网络、不启子进程。
 */

const KEY = (address: string) => cacheKey(COMMENT_TRANSLATION_PROFILE, 'zh-CN', address);

function seg(address: string, text: string, extra: Partial<EngineSegment> = {}): EngineSegment {
  return { address, text, forbiddenTexts: [], ...extra };
}

/** 脚本化 turn：按 prompt 里出现的 segment 文本返回预设译文。 */
function scriptedTurn(script: Record<string, string>): TranslateTurn & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async run(prompt: string) {
      calls.push(prompt);
      // 从 prompt 中解析 `[n] text` 形式的分段并逐个返回
      const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
      return JSON.stringify(
        lines.map((line) => {
          const text = line.replace(/^\[\d+\] /, '');
          return script[text] ?? `译:${text}`;
        }),
      );
    },
  };
}

describe('translateSegments / AC13 去重与缓存', () => {
  it('should call the turn once for duplicate segment texts', async () => {
    const cache = new MemoryCache();
    const turn = scriptedTurn({ 'returns the id': '返回标识' });

    const result = await translateSegments({
      segments: [seg('a1', 'returns the id'), seg('a2', 'returns the id')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
    });

    // 同文只送一次模型
    expect(turn.calls).toHaveLength(1);
    // 两个地址都拿到译文（回填按 address 展开）
    expect(result.translations['a1']).toBe('返回标识');
    expect(result.translations['a2']).toBe('返回标识');
  });

  it('should hit the cache on the second run (AC12 增量)', async () => {
    const cache = new MemoryCache();
    const first = await translateSegments({
      segments: [seg('a1', 'returns the id')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({ 'returns the id': '返回标识' }),
      cache,
    });
    expect(first.cacheHits).toBe(0);

    const turn2 = scriptedTurn({});
    const second = await translateSegments({
      segments: [seg('a1', 'returns the id')],
      targetLanguage: 'zh-CN',
      turn: turn2,
      cache,
    });
    expect(second.cacheHits).toBe(1);
    expect(turn2.calls).toHaveLength(0);
    expect(second.translations['a1']).toBe('返回标识');
  });

  it('should treat a changed segment as a miss and keep the others cached', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'first line'), seg('a2', 'second line')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });

    const turn = scriptedTurn({});
    const result = await translateSegments({
      // a2 的文本变了 → 只有它 miss
      segments: [seg('a1', 'first line'), seg('a2', 'second line CHANGED')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
    });

    expect(result.cacheHits).toBe(1);
    expect(turn.calls).toHaveLength(1);
    expect(turn.calls[0]).toContain('second line CHANGED');
    expect(turn.calls[0]).not.toContain('first line');
  });

  it('should miss when the profile version changes (AC6)', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'text')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });

    const turn = scriptedTurn({});
    const result = await translateSegments({
      segments: [seg('a1', 'text')],
      targetLanguage: 'zh-CN',
      profileVersion: 'comment-p2',
      turn,
      cache,
    });
    expect(result.cacheHits).toBe(0);
    expect(turn.calls).toHaveLength(1);
  });

  it('should miss when the target language changes', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'text')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });
    const turn = scriptedTurn({});
    await translateSegments({
      segments: [seg('a1', 'text')],
      targetLanguage: 'ja-JP',
      turn,
      cache,
    });
    expect(turn.calls).toHaveLength(1);
  });
});

describe('translateSegments / 校验与失败', () => {
  it('should mark a segment failed when validation rejects it', async () => {
    const cache = new MemoryCache();
    const turn = scriptedTurn({ 'format {0}': '格式化（丢了占位符）' });
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });

    expect(result.translations['a1']).toBeUndefined();
    expect(result.failedAddresses).toContain('a1');
    expect(result.failureReasons['a1']).toContain('placeholder');
  });

  it('should not cache a rejected translation', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({ 'format {0}': '丢了占位符' }),
      cache,
      retryFailed: false,
    });
    expect(await cache.get(KEY('a1'))).toBeNull();
  });

  it('should retry a failed batch once and accept the retry when valid', async () => {
    const cache = new MemoryCache();
    let attempt = 0;
    const turn: TranslateTurn = {
      async run(prompt: string) {
        attempt++;
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        // 第一次故意丢占位符，第二次正确
        return JSON.stringify(
          lines.map((line) => {
            const text = line.replace(/^\[\d+\] /, '');
            if (attempt === 1) return '丢了占位符';
            return `译:${text}`;
          }),
        );
      },
    };

    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: true,
    });

    expect(attempt).toBe(2);
    expect(result.translations['a1']).toBe('译:format {0}');
    expect(result.failedAddresses).toEqual([]);
  });

  it('should keep a segment failed when the retry also fails', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run(prompt: string) {
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        return JSON.stringify(lines.map(() => '丢了占位符'));
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: true,
    });
    expect(result.failedAddresses).toContain('a1');
  });

  it('should isolate a throwing batch so other batches still complete (AC9)', async () => {
    const cache = new MemoryCache();
    let call = 0;
    const turn: TranslateTurn = {
      async run(prompt: string) {
        call++;
        if (call === 1) throw new Error('agent crashed');
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        return JSON.stringify(lines.map((line) => `译:${line.replace(/^\[\d+\] /, '')}`));
      },
    };

    const result = await translateSegments({
      segments: [seg('a1', 'first'), seg('a2', 'second')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      tokenBudget: 1, // 逼成两批
      retryFailed: false,
    });

    expect(result.failedAddresses.length).toBeGreaterThan(0);
    expect(Object.keys(result.translations).length).toBeGreaterThan(0);
  });

  it('should reject a translation that echoes a forbidden code text (AC9)', async () => {
    const cache = new MemoryCache();
    const turn = scriptedTurn({ 'Replace the call:': '替换：const raw = await legacyFetch(x);' });
    const result = await translateSegments({
      segments: [
        seg('a1', 'Replace the call:', { forbiddenTexts: ['const raw = await legacyFetch(x);'] }),
      ],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.failedAddresses).toContain('a1');
  });
});

describe('translateSegments / abort 语义', () => {
  it('should keep completed work and stop before the next batch', async () => {
    const cache = new MemoryCache();
    const signal = { aborted: false };
    let call = 0;
    const turn: TranslateTurn = {
      async run(prompt: string) {
        call++;
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        // 第一批完成后立刻中止
        signal.aborted = true;
        return JSON.stringify(lines.map((line) => `译:${line.replace(/^\[\d+\] /, '')}`));
      },
    };

    const result = await translateSegments({
      segments: [seg('a1', 'first'), seg('a2', 'second')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      signal,
      tokenBudget: 1,
    });

    expect(result.aborted).toBe(true);
    expect(call).toBe(1);
    // 已完成成果保留（停止不清成果）
    expect(Object.keys(result.translations)).toHaveLength(1);
  });

  it('should not start any batch when already aborted', async () => {
    const turn = scriptedTurn({});
    const result = await translateSegments({
      segments: [seg('a1', 'x')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      signal: { aborted: true },
    });
    expect(turn.calls).toHaveLength(0);
    expect(result.aborted).toBe(true);
  });

  it('should not record transport failure or failed outcome when turn rejects after abort', async () => {
    const signal = { aborted: false };
    const turn: TranslateTurn = {
      async run() {
        signal.aborted = true;
        throw new Error('translation aborted');
      },
    };
    const outcomes: SegmentOutcome[] = [];

    const result = await translateSegments({
      segments: [seg('a1', 'some prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      signal,
      retryFailed: false,
      onOutcomes: (batch) => outcomes.push(...batch),
    });

    expect(result.aborted).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.failedAddresses).toEqual([]);
    expect(result.failureKinds).toEqual({});
    expect(outcomes).toEqual([]);
  });

  it('should still record transport failure when turn rejects without abort (control)', async () => {
    const turn: TranslateTurn = {
      async run() {
        throw new Error('agent crashed');
      },
    };
    const outcomes: SegmentOutcome[] = [];

    const result = await translateSegments({
      segments: [seg('a1', 'some prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      signal: { aborted: false },
      retryFailed: false,
      onOutcomes: (batch) => outcomes.push(...batch),
    });

    expect(result.aborted).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      address: 'a1',
      kind: 'transport',
      reason: 'agent crashed',
      attempts: 1,
    });
    expect(result.failureKinds['a1']).toBe('transport');
    expect(outcomes[0]).toMatchObject({
      address: 'a1',
      status: 'failed',
      failureKind: 'transport',
    });
  });
});

describe('translateSegments / 进度', () => {
  it('should report cached count on first and second run (AC12)', async () => {
    const cache = new MemoryCache();
    const seen: number[] = [];
    await translateSegments({
      segments: [seg('a1', 'x'), seg('a2', 'y')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
      onProgress: (p) => seen.push(p.cached),
    });
    expect(seen[0]).toBe(0);
    expect(seen[seen.length - 1]).toBe(0);

    const seen2: number[] = [];
    await translateSegments({
      segments: [seg('a1', 'x'), seg('a2', 'y')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
      onProgress: (p) => seen2.push(p.cached),
    });
    expect(seen2[0]).toBe(2);
  });

  it('should report monotonic done counts', async () => {
    const cache = new MemoryCache();
    const dones: number[] = [];
    await translateSegments({
      segments: [seg('a1', 'x'), seg('a2', 'y'), seg('a3', 'z')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
      tokenBudget: 1,
      onProgress: (p) => dones.push(p.done),
    });
    for (let i = 1; i < dones.length; i++) {
      expect(dones[i]).toBeGreaterThanOrEqual(dones[i - 1]);
    }
  });
});

describe('translateSegments / 边界', () => {
  it('should return an empty result for no segments', async () => {
    const turn = scriptedTurn({});
    const result = await translateSegments({
      segments: [],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
    });
    expect(turn.calls).toHaveLength(0);
    expect(result.translations).toEqual({});
    expect(result.failedAddresses).toEqual([]);
  });

  it('should skip segments whose text is blank', async () => {
    const turn = scriptedTurn({});
    const result = await translateSegments({
      segments: [seg('a1', '   ')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
    });
    expect(turn.calls).toHaveLength(0);
    expect(result.translations).toEqual({});
  });

  it('should call onProgress at least once even when everything is cached', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'x')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });
    const onProgress = vi.fn();
    await translateSegments({
      segments: [seg('a1', 'x')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
      onProgress,
    });
    expect(onProgress).toHaveBeenCalled();
  });
});

describe('translateSegments / 去重的真实语义（不同 address 同文本）', () => {
  it('should send only ONE segment even when two different addresses carry the same text', async () => {
    // 关键判别用例：AC13 的去重价值在「跨文件同文」。
    //
    // **必须用 tokenBudget=1 逼成逐段成批**：默认预算下两段会被合并进同一批，
    // 于是「1 次请求」既可能来自去重、也可能来自凑批 —— 断言就失去判别力
    // （实测：按 address 去重、完全不看文本时该用例仍然通过 = 假绿）。
    const cache = new MemoryCache();
    const turn = scriptedTurn({ 'returns the id': '返回标识' });

    const result = await translateSegments({
      segments: [
        seg('addr-from-file-A', 'returns the id'),
        seg('addr-from-file-B', 'returns the id'),
      ],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      tokenBudget: 1,
    });

    // 逐段成批时，去重若失效会变成 2 次请求
    expect(turn.calls).toHaveLength(1);
    expect(result.translations['addr-from-file-A']).toBe('返回标识');
    expect(result.translations['addr-from-file-B']).toBe('返回标识');
  });
});

describe('translateSegments / 解析与漏段', () => {
  it('should treat an unparsable response as a failed batch', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        return 'not json at all';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text here')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.failedAddresses).toContain('a1');
    expect(result.failureReasons['a1']).toContain('missing segment');
  });

  it('should mark a segment failed when the model returns fewer items', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        // 只返回 1 项，但请求了 2 段
        return JSON.stringify(['只有一段译文']);
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'first text'), seg('a2', 'second text')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.failedAddresses.length).toBeGreaterThan(0);
  });

  it('should parse a response wrapped in prose noise', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        return 'Here you go:\n["译好的文本"]\nHope this helps!';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.translations['a1']).toBe('译好的文本');
  });

  it('should parse a response wrapped in a code fence', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        return '```json\n["译文内容"]\n```';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.translations['a1']).toBe('译文内容');
  });

  it('should treat a non-array JSON response as a failed batch', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        return '{"a": 1}';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.failedAddresses).toContain('a1');
  });

  it('should treat an empty response as a failed batch', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        return '';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.failedAddresses).toContain('a1');
  });

  it('should ignore non-string items in the array', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run() {
        return '[null, 42, "有效译文"]';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    // 第一项是 null → 失败
    expect(result.failedAddresses).toContain('a1');
  });
});

describe('translateSegments / 括号存在但 JSON 非法', () => {
  it('should fail the batch when brackets exist but the JSON is malformed', async () => {
    // 与「完全不是 JSON」不同：这里有 `[` `]`，会进入 JSON.parse 并抛错（catch 分支）
    const cache = new MemoryCache();
    // 有开闭括号，但内部不是合法 JSON → 进入 JSON.parse 的 catch 分支
    const turn: TranslateTurn = {
      async run() {
        return '[unquoted, broken]';
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'some text here')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: false,
    });
    expect(result.failedAddresses).toContain('a1');
  });
});

describe('parseTranslationArray / 与文档翻译共用同一实现（R8.2）', () => {
  /**
   * 这份解析器曾是 `translation/prompt.ts` 的逐字副本。副本与原件行为一致时，
   * 任何行为断言都不会红 —— 只有原件改了副本没跟上才出事（而那时早已忘了有副本）。
   * 所以判据是**身份**：导出的必须就是那一个函数。
   */
  it('should be the very same function object as parseTranslationResponse', async () => {
    const { parseTranslationArray } = await import('../translateSegments');
    const { parseTranslationResponse } = await import('../../translation/prompt');
    expect(parseTranslationArray).toBe(parseTranslationResponse);
  });

  it('should keep the tolerant parsing contract (fences, noise, non-strings)', () => {
    expect(parseTranslationArray('```json\n["你好"]\n```', 1)).toEqual(['你好']);
    expect(parseTranslationArray('noise ["a", 42, null] tail', 3)).toEqual(['a', null, null]);
    expect(parseTranslationArray('not json', 2)).toEqual([null, null]);
  });
});

describe('translateSegments / onlyAddresses（R6.6 单组重试的作用域）', () => {
  /**
   * 单组重试要「只处理这一组的段」。判据不能只看 `translations` 的键数 ——
   * 那样「未命中的段也被请求但译文没被采纳」也会绿。必须看 **prompt 里出现了什么**。
   *
   * 夹具用 `tokenBudget: 1` 逼成逐段成批：默认预算下三段会被凑成一批，
   * 「只请求命中段」与「凑批」两种原因都能解释 `turns` 计数，用例失去判别力
   * （`frontend-testing.md` §11 的假绿陷阱）。
   */
  it('should only request the segments whose address is in scope', async () => {
    const turn = scriptedTurn({});
    await translateSegments({
      segments: [seg('a1', 'first prose'), seg('a2', 'second prose'), seg('a3', 'third prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      tokenBudget: 1,
      retryFailed: false,
      onlyAddresses: ['a2'],
    });

    // 只发一次请求（其余两段根本不进规格）
    expect(turn.calls).toHaveLength(1);
    const prompt = turn.calls.join('\n');
    expect(prompt).toContain('second prose');
    expect(prompt).not.toContain('first prose');
    expect(prompt).not.toContain('third prose');
  });

  it('should not surface out-of-scope segments in translations or failures', async () => {
    const turn: TranslateTurn = {
      async run() {
        return JSON.stringify(['丢了占位符']);
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}'), seg('a2', 'untouched prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: false,
      onlyAddresses: ['a1'],
    });

    // 命中段失败 → 有 reason
    expect(result.failedAddresses).toEqual(['a1']);
    // 未命中段完全不出现在结果里（连「未译」都不算）
    expect(result.translations['a2']).toBeUndefined();
    expect(result.failedAddresses).not.toContain('a2');
    expect(Object.keys(result.failureReasons)).toEqual(['a1']);
  });

  it('should report progress totals scoped to the requested addresses', async () => {
    const seen: Array<{ total: number }> = [];
    await translateSegments({
      segments: [seg('a1', 'first prose'), seg('a2', 'second prose')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache: new MemoryCache(),
      retryFailed: false,
      onlyAddresses: ['a2'],
      onProgress: (progress) => seen.push({ total: progress.total }),
    });

    // 分母是「本次作用域内的段数」，不是整文件的段数 ——
    // 否则单组重试会把工具条进度显示成 1/2。
    expect(seen.every((item) => item.total === 1)).toBe(true);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('should keep the plain "process everything" behaviour when the option is absent', async () => {
    const turn = scriptedTurn({});
    await translateSegments({
      segments: [seg('a1', 'first prose'), seg('a2', 'second prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: false,
    });
    const prompt = turn.calls.join('\n');
    expect(prompt).toContain('first prose');
    expect(prompt).toContain('second prose');
  });
});

describe('translateSegments / 失败分类（failureKinds）', () => {
  /**
   * 分类必须由**产生处**决定，不能事后从 reason 字符串反推 ——
   * 模型的报错文案是自由文本，可能恰好包含 `too short` 之类的校验词。
   * 这两条用例分别锁住两个产生点的标注。
   */
  it('should classify a validation rejection as validation', async () => {
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({ 'format {0}': '格式化（丢了占位符）' }),
      cache: new MemoryCache(),
      retryFailed: false,
    });

    expect(result.failureKinds['a1']).toBe('validation');
  });

  it('should classify a thrown turn as transport', async () => {
    const turn: TranslateTurn = {
      async run() {
        throw new Error('agent exited with code 1');
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'text')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: false,
    });

    expect(result.failureKinds['a1']).toBe('transport');
    // 原因文案原样保留，供通知中心展示
    expect(result.failureReasons['a1']).toContain('agent exited');
  });

  /** 成功后必须把类型也清掉，否则重试成功的组会残留旧分类。 */
  it('should clear the kind when a segment succeeds', async () => {
    const result = await translateSegments({
      segments: [seg('a1', 'text')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache: new MemoryCache(),
    });

    expect(result.failureKinds['a1']).toBeUndefined();
    expect(result.translations['a1']).toBe('译:text');
  });
});

describe('translateSegments / 按组凑批（R1.1）', () => {
  /**
   * 渐进产出的前提是「批的完成顺序 = 组的可见顺序」。组内合批能减少请求，
   * 但**不同组不得混批** —— 混在一起会让先完成的组必须等同批慢组。
   *
   * 判据用「预算足够大仍然分两批」：默认预算下分两批也可能只是凑批的副作用
   * （`frontend-testing.md` §11 的假绿陷阱），必须把预算拉到不可能拆批。
   */
  it('should keep different groups in separate batches even with a huge token budget', async () => {
    const turn = scriptedTurn({});
    await translateSegments({
      segments: [
        seg('a1', 'group one prose', { groupKey: 1 }),
        seg('a2', 'group two prose', { groupKey: 3 }),
      ],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      tokenBudget: 10_000,
      retryFailed: false,
    });

    expect(turn.calls).toHaveLength(2);
    expect(turn.calls[0]).toContain('group one prose');
    expect(turn.calls[0]).not.toContain('group two prose');
    expect(turn.calls[1]).toContain('group two prose');
  });

  it('should still merge multiple segments of the same group into one batch', async () => {
    const turn = scriptedTurn({});
    await translateSegments({
      segments: [
        seg('a1', 'first part', { groupKey: 1 }),
        seg('a2', 'second part', { groupKey: 1 }),
      ],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      tokenBudget: 10_000,
      retryFailed: false,
    });

    expect(turn.calls).toHaveLength(1);
    expect(turn.calls[0]).toContain('first part');
    expect(turn.calls[0]).toContain('second part');
  });
});

describe('translateSegments / onOutcomes 增量产出（R1.1）', () => {
  it('should emit a translated outcome for a cache hit without calling the turn', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'cached prose')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });

    const turn = scriptedTurn({});
    const batches: SegmentOutcome[][] = [];
    await translateSegments({
      segments: [seg('a1', 'cached prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      onOutcomes: (outcomes) => batches.push([...outcomes]),
    });

    expect(turn.calls).toHaveLength(0);
    // 缓存命中在查完缓存后**立即**产出，不等任何批
    expect(batches).toHaveLength(1);
    expect(batches[0]).toEqual([{ address: 'a1', status: 'translated', text: '译:cached prose' }]);
  });

  it('should only report the final result after a strict retry succeeds', async () => {
    const cache = new MemoryCache();
    let attempt = 0;
    const turn: TranslateTurn = {
      async run(prompt: string) {
        attempt++;
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        return JSON.stringify(
          lines.map((line) => {
            const text = line.replace(/^\[\d+\] /, '');
            // 首次丢占位符（校验必失败），strict 重试时正确
            return attempt === 1 ? '丢了占位符' : `译:${text}`;
          }),
        );
      },
    };

    const batches: SegmentOutcome[][] = [];
    await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: true,
      onOutcomes: (outcomes) => batches.push([...outcomes]),
    });

    expect(attempt).toBe(2);
    // 只回调一次：strict 重试结束后才判定最终结果（不能先报 failed 再报 translated）
    expect(batches).toHaveLength(1);
    expect(batches[0][0]).toMatchObject({ address: 'a1', status: 'translated' });
  });

  it('should report a failed outcome with attempts=2 when the strict retry also fails', async () => {
    const cache = new MemoryCache();
    const turn: TranslateTurn = {
      async run(prompt: string) {
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        return JSON.stringify(lines.map(() => '丢了占位符'));
      },
    };

    const batches: SegmentOutcome[][] = [];
    await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache,
      retryFailed: true,
      onOutcomes: (outcomes) => batches.push([...outcomes]),
    });

    expect(batches).toHaveLength(1);
    expect(batches[0][0]).toMatchObject({
      address: 'a1',
      status: 'failed',
      failureKind: 'validation',
      attempts: 2,
    });
    expect(batches[0][0].reason).toContain('placeholder');
  });

  it('should emit failed transport outcomes when a batch throws', async () => {
    const turn: TranslateTurn = {
      async run() {
        throw new Error('agent crashed');
      },
    };

    const batches: SegmentOutcome[][] = [];
    await translateSegments({
      segments: [seg('a1', 'some prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: false,
      onOutcomes: (outcomes) => batches.push([...outcomes]),
    });

    expect(batches).toHaveLength(1);
    expect(batches[0][0]).toMatchObject({
      address: 'a1',
      status: 'failed',
      failureKind: 'transport',
      attempts: 1,
    });
    expect(batches[0][0].reason).toContain('agent crashed');
  });

  it('should not emit outcomes for batches skipped by abort', async () => {
    const signal = { aborted: false };
    const turn: TranslateTurn = {
      async run(prompt: string) {
        signal.aborted = true;
        const lines = prompt.split('\n').filter((line) => /^\[\d+\] /.test(line));
        return JSON.stringify(lines.map((line) => `译:${line.replace(/^\[\d+\] /, '')}`));
      },
    };

    const batches: SegmentOutcome[][] = [];
    const result = await translateSegments({
      segments: [
        seg('a1', 'first prose', { groupKey: 1 }),
        seg('a2', 'second prose', { groupKey: 3 }),
      ],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      signal,
      retryFailed: false,
      onOutcomes: (outcomes) => batches.push([...outcomes]),
    });

    expect(result.aborted).toBe(true);
    // 只有已完成批产出 outcome（未处理的批不产出，控制器结束时清 pending）
    expect(batches).toHaveLength(1);
    expect(batches[0][0]).toMatchObject({ address: 'a1', status: 'translated' });
  });
});

describe('translateSegments / cacheOnly（R1.5 契约）', () => {
  it('should only return cache hits and never create or call a turn', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'cached prose')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });

    const result = await translateSegments({
      segments: [seg('a1', 'cached prose'), seg('a2', 'missing prose')],
      targetLanguage: 'zh-CN',
      cache,
      cacheOnly: true,
    });

    expect(result.translations['a1']).toBe('译:cached prose');
    expect(result.translations['a2']).toBeUndefined();
    expect(result.cacheHits).toBe(1);
    expect(result.failedAddresses).toEqual([]);
    expect(result.aborted).toBe(false);
  });

  it('should emit cache-hit outcomes in cacheOnly mode', async () => {
    const cache = new MemoryCache();
    await translateSegments({
      segments: [seg('a1', 'cached prose')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({}),
      cache,
    });

    const batches: SegmentOutcome[][] = [];
    await translateSegments({
      segments: [seg('a1', 'cached prose')],
      targetLanguage: 'zh-CN',
      cache,
      cacheOnly: true,
      onOutcomes: (outcomes) => batches.push([...outcomes]),
    });

    expect(batches).toHaveLength(1);
    expect(batches[0][0]).toMatchObject({ address: 'a1', status: 'translated' });
  });

  it('should throw when a non-cacheOnly run has no turn (programming error)', async () => {
    await expect(
      translateSegments({
        segments: [seg('a1', 'prose')],
        targetLanguage: 'zh-CN',
        cache: new MemoryCache(),
      }),
    ).rejects.toThrow(/turn/);
  });
});

describe('translateSegments / 失败诊断详情（R3.1）', () => {
  it('records source / kind / reason / truncated rawResponse / attempts for validation failures', async () => {
    const raw = JSON.stringify(['格式化（丢了占位符）']);
    const outcomes: SegmentOutcome[] = [];
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({ 'format {0}': '格式化（丢了占位符）' }),
      cache: new MemoryCache(),
      retryFailed: false,
      onOutcomes: (batch) => outcomes.push(...batch),
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      address: 'a1',
      source: 'format {0}',
      kind: 'validation',
      rawResponse: raw,
      attempts: 1,
    });
    expect(result.failures[0]?.reason).toContain('placeholder');
    expect(outcomes[0]).toMatchObject({
      status: 'failed',
      rawResponse: raw,
      attempts: 1,
    });
  });

  it('truncates long raw responses on failure details', async () => {
    const longTranslation = `前缀丢了占位符 ${'x'.repeat(2500)}`;
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn: scriptedTurn({ 'format {0}': longTranslation }),
      cache: new MemoryCache(),
      retryFailed: false,
    });

    const rawResponse = result.failures[0]?.rawResponse ?? '';
    expect(rawResponse.length).toBeLessThan(2100);
    expect(rawResponse).toContain('…[truncated');
  });

  it('clears failure records when the strict retry succeeds', async () => {
    let calls = 0;
    const turn: TranslateTurn = {
      async run() {
        calls++;
        return calls === 1 ? JSON.stringify(['丢了占位符']) : JSON.stringify(['正确 {0}']);
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: true,
    });

    expect(calls).toBe(2);
    expect(result.translations['a1']).toBe('正确 {0}');
    expect(result.failures).toEqual([]);
    expect(result.failedAddresses).toEqual([]);
    expect(result.failureReasons['a1']).toBeUndefined();
  });

  it('uses the retry response and attempts=2 when the strict retry still fails', async () => {
    let calls = 0;
    const turn: TranslateTurn = {
      async run() {
        calls++;
        return JSON.stringify([calls === 1 ? '第一次丢了占位符' : '第二次仍丢了占位符']);
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: true,
    });

    expect(calls).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      address: 'a1',
      kind: 'validation',
      attempts: 2,
    });
    expect(result.failures[0]?.rawResponse).toContain('第二次仍丢了占位符');
    expect(result.failures[0]?.reason).toBe(result.failureReasons['a1']);
  });

  it('keeps the first validation failure reason when the strict retry throws', async () => {
    let calls = 0;
    const turn: TranslateTurn = {
      async run() {
        calls++;
        if (calls === 1) return JSON.stringify(['丢了占位符']);
        throw new Error('retry boom');
      },
    };
    const result = await translateSegments({
      segments: [seg('a1', 'format {0}')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: true,
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      kind: 'validation',
      attempts: 2,
    });
    expect(result.failures[0]?.rawResponse).toContain('丢了占位符');
    expect(result.failures[0]?.errorStack).toContain('retry boom');
    expect(result.failureKinds['a1']).toBe('validation');
  });

  it('records transport failure details with message and error stack', async () => {
    const turn: TranslateTurn = {
      async run() {
        throw new Error('agent crashed');
      },
    };
    const outcomes: SegmentOutcome[] = [];
    const result = await translateSegments({
      segments: [seg('a1', 'some prose')],
      targetLanguage: 'zh-CN',
      turn,
      cache: new MemoryCache(),
      retryFailed: false,
      onOutcomes: (batch) => outcomes.push(...batch),
    });

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({
      address: 'a1',
      source: 'some prose',
      kind: 'transport',
      reason: 'agent crashed',
      attempts: 1,
    });
    expect(result.failures[0]?.errorStack).toContain('agent crashed');
    expect(result.failures[0]?.rawResponse).toBeUndefined();
    expect(outcomes[0]).toMatchObject({
      status: 'failed',
      failureKind: 'transport',
      attempts: 1,
    });
  });

  it('returns no failures in cacheOnly mode', async () => {
    const result = await translateSegments({
      segments: [seg('a1', 'cached prose')],
      targetLanguage: 'zh-CN',
      cache: new MemoryCache(),
      cacheOnly: true,
    });

    expect(result.failures).toEqual([]);
  });
});
