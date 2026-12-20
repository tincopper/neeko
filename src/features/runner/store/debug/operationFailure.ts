import { useNotificationStore } from '@/shared/store/notificationStore';
import type { ProjectId } from '@/shared/utils/workspaceRef';

import { notifyError } from './shared';
import type { DebugStore } from './types';

const MAX_FAILURE_TAIL_LINES = 50;

function tailLines(input: string | readonly string[]): string[] {
  const lines =
    typeof input === 'string' ? input.split('\n') : input.flatMap((line) => line.split('\n'));
  return lines.slice(-MAX_FAILURE_TAIL_LINES).filter((line) => line.trim().length > 0);
}

function failureLines(
  detail: string[] | { stdout?: string; stderr?: string } | undefined,
  message: string,
): string[] {
  if (Array.isArray(detail)) return tailLines(detail);
  if (detail) {
    const stdout = detail.stdout ?? '';
    const stderr = detail.stderr ?? '';
    return tailLines(stderr ? `${stdout}\n${stderr}` : stdout);
  }
  return tailLines(message);
}

/** Store-local failure sink used by debug store modules (avoids a debugStore cycle). */
export function reportOperationFailure(
  get: () => DebugStore,
  projectId: ProjectId,
  message: string,
  detail?: string[] | { stdout?: string; stderr?: string },
): void {
  const store = get();
  store.beginLaunch(projectId);
  for (const line of failureLines(detail, message)) {
    store.pushLaunchConsole(projectId, 'err', line);
  }
  store.failLaunch(projectId);
  store.setPanelError(projectId, message);
  notifyError(message);
}

export function notifyOperationInfo(message: string): void {
  useNotificationStore.getState().addNotification({ type: 'info', title: 'Debug', message });
}
