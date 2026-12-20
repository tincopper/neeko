// @vitest-environment node
/**
 * Rust Debug 会话名（crate 作用域）。
 */
import { describe, expect, it } from 'vitest';

import type { RunTarget } from '../../../runTarget';
import { rustDebugLabelFor } from '../debug';

const rustCase: RunTarget = {
  kind: 'test',
  testCase: { name: 'parse_simple', line: 1, lang: 'rust' },
};

describe('rustDebugLabelFor', () => {
  it('builds the session label with the crate scope', () => {
    expect(rustDebugLabelFor(rustCase, 'neeko')).toBe('Debug test: neeko::parse_simple');
  });

  it('omits the scope when it is unknown', () => {
    expect(rustDebugLabelFor(rustCase)).toBe('Debug test: parse_simple');
  });

  it('uses the main label with the crate scope', () => {
    expect(rustDebugLabelFor({ kind: 'main', entry: { line: 1, language: 'rust' } }, 'neeko')).toBe(
      'Debug main: neeko',
    );
  });
});
