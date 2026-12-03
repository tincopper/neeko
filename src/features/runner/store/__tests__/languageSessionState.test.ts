// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { useJavaDebugStore } from '../javaDebugStore';

describe('javaDebugStore session-local state', () => {
  beforeEach(() => {
    useJavaDebugStore.setState({ zeroTestReportedBySession: {} });
  });

  it('keeps zero-test latches independent per DAP session', () => {
    const store = useJavaDebugStore.getState();
    store.markZeroTestReported('s1');

    expect(store.hasZeroTestReported('s1')).toBe(true);
    expect(store.hasZeroTestReported('s2')).toBe(false);
  });

  it('resetting one session does not clear another session latch', () => {
    const store = useJavaDebugStore.getState();
    store.markZeroTestReported('s1');
    store.markZeroTestReported('s2');

    store.resetSession('s1');

    expect(store.hasZeroTestReported('s1')).toBe(false);
    expect(store.hasZeroTestReported('s2')).toBe(true);
  });
});
