// @vitest-environment node
/**
 * Go Debug 会话名（包目录作用域）。
 */
import { describe, expect, it } from 'vitest';

import type { RunTarget } from '../../../runTarget';
import { goDebugLabelFor } from '../debug';

const testTarget = (name: string, variant?: 'benchmark'): RunTarget => ({
  kind: 'test',
  testCase: { name, line: 3, lang: 'go', ...(variant ? { variant } : {}) },
});

describe('goDebugLabelFor', () => {
  it('builds the session label with the package scope', () => {
    expect(goDebugLabelFor(testTarget('TestAdd'), 'pkg/math')).toBe('Debug test: pkg/math.TestAdd');
  });

  it('uses the benchmark label for benchmark targets', () => {
    expect(goDebugLabelFor(testTarget('BenchmarkAdd', 'benchmark'), 'pkg/math')).toBe(
      'Debug benchmark: pkg/math.BenchmarkAdd',
    );
  });

  it('uses the main label with the package scope', () => {
    expect(goDebugLabelFor({ kind: 'main', entry: { line: 1, language: 'go' } }, 'cmd/agent')).toBe(
      'Debug main: cmd/agent',
    );
  });
});
