/**
 * Work Items provider preference shared by Tasks and Settings.
 *
 * This is a machine-local presentation preference, not provider credentials or
 * domain data. Both consumers must use this key and the same tolerant storage
 * behavior so Settings cannot drift from the Tasks panel.
 */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const PROVIDER_STORAGE_KEY = 'neeko.work-items.githubProvider';

/** Only the exact string true enables the optional GitHub source. */
export function parseGithubProvider(raw: string | null): boolean {
  return raw === 'true';
}

/** Read the preference; unavailable storage falls back to disabled. */
export function readGithubProviderPreference(storage: PreferenceStorage | null): boolean {
  if (storage === null) return false;
  try {
    return parseGithubProvider(storage.getItem(PROVIDER_STORAGE_KEY));
  } catch {
    return false;
  }
}

/** Write the preference; private-mode and quota errors stay silent. */
export function writeGithubProviderPreference(
  storage: PreferenceStorage | null,
  enabled: boolean,
): void {
  if (storage === null) return;
  try {
    storage.setItem(PROVIDER_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // A local preference failure must not break the toggle interaction.
  }
}

/** Safely obtain localStorage in environments where reading the property can throw. */
export function localStorageOrNull(): PreferenceStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
