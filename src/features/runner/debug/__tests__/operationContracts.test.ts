// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { DEBUG_ATTEMPT_EVENT_KINDS } from '../operationContracts';

describe('debug operation wire contract', () => {
  it('keeps attempt event kinds aligned with Rust DebugAttemptEventKind', () => {
    // Rust serde rename_all = camelCase over {Started, Retried, Cancelled, Updated}.
    expect(DEBUG_ATTEMPT_EVENT_KINDS).toEqual(['started', 'retried', 'cancelled', 'updated']);
  });
});
