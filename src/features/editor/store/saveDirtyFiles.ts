import { writeFileContent } from '@/features/file/api/fileApi';
import { useEditorStore } from '@/shared/store/editorStore';
import { notify } from '@/shared/store/notificationStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { FileTabData, Tab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

export type SaveDirtyFilesResult =
  | { ok: true; savedCount: number }
  | {
      ok: false;
      reason: 'untitled' | 'read-only' | 'unsupported' | 'write-failed' | 'buffer-changed';
      filePath: string;
      error?: string;
    };

const inFlight = new Map<string, Promise<SaveDirtyFilesResult>>();

/** Persist dirty file tabs in exactly one Workspace before starting Run or Debug. */
export function saveDirtyFilesForWorkspace(
  workspace: WorkspaceSession,
): Promise<SaveDirtyFilesResult> {
  const pending = inFlight.get(workspace.key);
  if (pending) return pending;

  const saving = saveDirtySnapshot(workspace).finally(() => {
    if (inFlight.get(workspace.key) === saving) inFlight.delete(workspace.key);
  });
  inFlight.set(workspace.key, saving);
  return saving;
}

async function saveDirtySnapshot(workspace: WorkspaceSession): Promise<SaveDirtyFilesResult> {
  const tabs = useEditorStore.getState().tabs[workspace.key]?.tabs ?? [];
  const dirtyFiles = tabs.filter(isDirtyFile);

  for (const tab of dirtyFiles) {
    if (tab.data.isUntitled) {
      return {
        ok: false,
        reason: 'untitled',
        filePath: tab.data.untitledName ?? tab.data.fileName,
      };
    }
    if (isReadOnly(tab.data)) {
      return { ok: false, reason: 'read-only', filePath: tab.data.filePath };
    }
    if (isUnsaveable(tab.data)) {
      return { ok: false, reason: 'unsupported', filePath: tab.data.filePath };
    }
    if (tab.scope.kind !== 'workspace' || tab.scope.session.key !== workspace.key) {
      return { ok: false, reason: 'read-only', filePath: tab.data.filePath };
    }
  }

  let savedCount = 0;
  for (const snapshot of dirtyFiles) {
    const { data } = snapshot;
    if (data.kind !== 'file') continue;
    try {
      await writeFileContent(workspace, data.filePath, data.content.content);
    } catch (error) {
      return {
        ok: false,
        reason: 'write-failed',
        filePath: data.filePath,
        error: String(error),
      };
    }

    const current = useEditorStore
      .getState()
      .tabs[workspace.key]?.tabs.find((tab) => tab.id === snapshot.id);
    if (
      !current ||
      current.data.kind !== 'file' ||
      current.scope.kind !== 'workspace' ||
      current.scope.session.key !== workspace.key ||
      current.data.content.content !== data.content.content
    ) {
      return { ok: false, reason: 'buffer-changed', filePath: data.filePath };
    }

    useEditorStore.getState().updateTab(workspace.key, snapshot.id, {
      kind: 'file',
      isDirty: false,
    });
    savedCount += 1;
  }

  return { ok: true, savedCount };
}

export function saveDirtyFilesFailureMessage(
  result: Exclude<SaveDirtyFilesResult, { ok: true }>,
): string {
  switch (result.reason) {
    case 'untitled':
      return `Save ${result.filePath} before running or debugging.`;
    case 'read-only':
      return `Cannot run or debug with unsaved read-only file ${result.filePath}.`;
    case 'unsupported':
      return `Cannot save ${result.filePath} before running or debugging (binary, virtual, or larger than 512 KB).`;
    case 'write-failed':
      return `Failed to save ${result.filePath} before running or debugging: ${result.error ?? 'unknown error'}`;
    case 'buffer-changed':
      return `${result.filePath} changed while saving. Run or debug again to save the latest edits.`;
  }
}

/** Save the requested active workspace and fail closed if it changes during the write. */
export async function prepareWorkspaceForRun(workspace: WorkspaceSession): Promise<boolean> {
  if (activeWorkspaceSession(workspace.projectId).key !== workspace.key) {
    notify('Workspace changed before Run/Debug could start.', 'error');
    return false;
  }

  const result = await saveDirtyFilesForWorkspace(workspace);
  if (!result.ok) {
    notify(saveDirtyFilesFailureMessage(result), 'error');
    return false;
  }

  if (activeWorkspaceSession(workspace.projectId).key !== workspace.key) {
    notify('Workspace changed while saving. Run/Debug again in the active workspace.', 'error');
    return false;
  }
  return true;
}

function isDirtyFile(tab: Tab): tab is Tab & { data: FileTabData } {
  return tab.data.kind === 'file' && tab.data.isDirty;
}

function isReadOnly(data: FileTabData): boolean {
  return Boolean(data.readOnly);
}

function isUnsaveable(data: FileTabData): boolean {
  return Boolean(data.virtualUri || data.content.is_binary || data.content.size > 512 * 1024);
}
