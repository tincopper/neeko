/**
 * @deprecated Use `useConnectionProjects({ environment: "remote", saveSession, confirmRemoval })`
 * from `features/project/hooks/useConnectionProjects` instead.
 * This is a thin wrapper for backwards compatibility.
 */
import { useConnectionProjects } from '@/shared/hooks/useConnectionProjects';
import type { SaveSessionFn } from '@/shared/hooks/useConnectionProjects';

export function useRemoteProjects(
  saveSession: SaveSessionFn,
  confirmRemoval?: (message: string) => Promise<boolean>,
) {
  return useConnectionProjects({ environment: 'remote', saveSession, confirmRemoval });
}
