// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { MAX_RAW_RESPONSE_CHARS, truncateDiagnosticText } from '../failureDetails';

describe('failureDetails / truncateDiagnosticText', () => {
  it('returns text unchanged when shorter than or equal to the limit', () => {
    expect(truncateDiagnosticText('short', 10)).toBe('short');
    expect(truncateDiagnosticText('exact', 5)).toBe('exact');
  });

  it('keeps the head and appends a deterministic truncation marker', () => {
    expect(truncateDiagnosticText('abcdefghij', 4)).toBe('abcd…[truncated 6 chars]');
  });

  it('uses MAX_RAW_RESPONSE_CHARS as the default limit', () => {
    const raw = 'x'.repeat(MAX_RAW_RESPONSE_CHARS + 3);
    const out = truncateDiagnosticText(raw);
    expect(out.startsWith('x'.repeat(MAX_RAW_RESPONSE_CHARS))).toBe(true);
    expect(out.endsWith('…[truncated 3 chars]')).toBe(true);
  });

  it('handles a zero limit without slicing from the end', () => {
    expect(truncateDiagnosticText('abc', 0)).toBe('…[truncated 3 chars]');
  });
});
