// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { changeBarRatio, fileTypeMarker, summarizeFileChanges } from '../fileChangeUtils';

describe('summarizeFileChanges', () => {
  it('sums count / additions / deletions', () => {
    const summary = summarizeFileChanges([
      { path: 'a.ts', status: 'M', additions: 10, deletions: 2 },
      { path: 'b.ts', status: 'A', additions: 5, deletions: 0 },
    ]);
    expect(summary).toEqual({ count: 2, additions: 15, deletions: 2 });
  });

  it('handles empty lists', () => {
    expect(summarizeFileChanges([])).toEqual({ count: 0, additions: 0, deletions: 0 });
  });
});

describe('changeBarRatio', () => {
  it('normalizes additions/deletions to sum 1', () => {
    expect(changeBarRatio({ additions: 3, deletions: 1 })).toEqual({
      additions: 0.75,
      deletions: 0.25,
    });
  });

  it('avoids division by zero for binary / empty changes', () => {
    expect(changeBarRatio({ additions: 0, deletions: 0 })).toEqual({
      additions: 0,
      deletions: 0,
    });
  });
});

describe('fileTypeMarker', () => {
  it('maps common extensions', () => {
    expect(fileTypeMarker('src/app.tsx')).toBe('TS');
    expect(fileTypeMarker('src/app.js')).toBe('JS');
    expect(fileTypeMarker('src/Main.java')).toBe('#');
    expect(fileTypeMarker('Cargo.toml')).toBe('TO');
    expect(fileTypeMarker('README.md')).toBe('MD');
    expect(fileTypeMarker('Dockerfile')).toBe('D');
    expect(fileTypeMarker('src\\windows\\path.py')).toBe('PY');
  });

  it('falls back to a generic marker', () => {
    expect(fileTypeMarker('LICENSE')).toBe('≡');
    expect(fileTypeMarker('data.unknown')).toBe('≡');
  });
});
