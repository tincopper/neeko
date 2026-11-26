import { useCallback, useSyncExternalStore } from 'react';

import {
  localStorageOrNull,
  PROVIDER_STORAGE_KEY,
  readGithubProviderPreference,
  writeGithubProviderPreference,
} from '@/shared/utils/workItemsProviderPreference';

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === PROVIDER_STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function getSnapshot(): boolean {
  return readGithubProviderPreference(localStorageOrNull());
}

function getServerSnapshot(): boolean {
  return false;
}

function setPreference(enabled: boolean): void {
  writeGithubProviderPreference(localStorageOrNull(), enabled);
  for (const listener of listeners) listener();
}

/** Shared live snapshot for the Tasks GitHub source preference. */
export function useGithubProviderPreference(): {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
} {
  const enabled = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const setEnabled = useCallback((next: boolean) => setPreference(next), []);
  return { enabled, setEnabled };
}
