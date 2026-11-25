// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';

import { useJavaDebugStore } from '../javaDebugStore';

describe('javaDebugStore session-local state', () => {
  beforeEach(() => {
    useJavaDebugStore.setState({
      backendLabelBySession: {},
      zeroTestReportedBySession: {},
      pendingBackendLabelByProject: {},
      hostFallbackProjects: [],
    });
  });

  it('keeps backend labels and zero-test latches independent per DAP session', () => {
    const store = useJavaDebugStore.getState();
    store.bindSessionBackend('p1', 's1', 'jdtls');
    store.bindSessionBackend('p1', 's2', 'host');
    store.markZeroTestReported('s1');

    expect(store.backendLabelForSession('s1')).toBe('jdtls');
    expect(store.backendLabelForSession('s2')).toBe('host');
    expect(store.hasZeroTestReported('s1')).toBe(true);
    expect(store.hasZeroTestReported('s2')).toBe(false);
  });

  it('binds a pre-session backend label only to the next session for that project', () => {
    const store = useJavaDebugStore.getState();
    store.setBackendLabel('p1', 'host (fallback)');
    store.bindSessionBackend('p1', 's1');
    store.bindSessionBackend('p1', 's2');

    expect(store.backendLabelForSession('s1')).toBe('host (fallback)');
    expect(store.backendLabelForSession('s2')).toBeNull();
  });

  it('resetting one session does not clear another session language state', () => {
    const store = useJavaDebugStore.getState();
    store.bindSessionBackend('p1', 's1', 'jdtls');
    store.bindSessionBackend('p1', 's2', 'host');
    store.markZeroTestReported('s1');
    store.markZeroTestReported('s2');

    store.resetSession('s1');

    expect(store.backendLabelForSession('s1')).toBeNull();
    expect(store.hasZeroTestReported('s1')).toBe(false);
    expect(store.backendLabelForSession('s2')).toBe('host');
    expect(store.hasZeroTestReported('s2')).toBe(true);
  });
});
