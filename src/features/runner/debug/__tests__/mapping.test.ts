// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { requestOf, targetRefOf } from '../mapping';

const ctx = {
  projectId: 'p1' as never,
  filePath: 'pkg/example_test.go',
  projectPath: '/repo',
  workspace: undefined,
};

const target = {
  kind: 'test' as const,
  testCase: { name: 'TestExample/case01', line: 12, lang: 'go' as const },
};

describe('Debug operation request mapping', () => {
  it('creates a native request without a resolved program or build command', () => {
    const request = requestOf(target, ctx, 'p1|go|example', 'Debug test');

    expect(request.target).toEqual({
      kind: 'test',
      language: 'go',
      name: 'TestExample/case01',
      line: 12,
      enrichment: null,
    });
    expect(request).not.toHaveProperty('program');
    expect(request).not.toHaveProperty('buildCommand');
    expect(targetRefOf(target).language).toBe('go');
  });
});
