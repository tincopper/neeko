// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { formatCommitForAgent } from '../formatCommitForAgent';

describe('formatCommitForAgent', () => {
  it('formats the full hash and a single-line message', () => {
    expect(formatCommitForAgent({ hash: 'abc1234', message: 'feat: add menu' })).toBe(
      'Commit: abc1234\nfeat: add menu',
    );
  });

  it('keeps multi-line commit messages intact', () => {
    expect(formatCommitForAgent({ hash: 'deadbeef', message: 'feat: x\n\nbody line' })).toBe(
      'Commit: deadbeef\nfeat: x\n\nbody line',
    );
  });
});
