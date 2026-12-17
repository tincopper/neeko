import {
  flushAllEditors,
  flushAllEditorsAsync,
  hasActiveEditorComposition,
} from '@/features/editor/api/editorFlush';
import { writeFileContent } from '@/features/file/api/fileApi';
import { useEditorStore } from '@/shared/store/editorStore';
import { notify } from '@/shared/store/notificationStore';
import { activeWorkspaceSession } from '@/shared/store/workspaceStore';
import type { FileTabData, Tab } from '@/shared/types';
import { MAX_EDITABLE_FILE_BYTES } from '@/shared/utils/fileLimits';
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

  // C2：真正开始保存前让所有已挂载视图回写（未受控文档只在空闲 / 卸载 / 保存前进
  // store），否则读到的是最多一个防抖周期前的快照。必须在 in-flight 判空之后：
  // 否则会把「上一次保存期间的新输入」写进 store，让进行中的那次保存误判为
  // buffer-changed 并失败。
  flushAllEditors();
  const save = hasActiveEditorComposition()
    ? flushAllEditorsAsync().then(() => saveDirtySnapshot(workspace))
    : saveDirtySnapshot(workspace);
  const saving = save.finally(() => {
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

    // C2：保存成功 = 新基线，但不递增 revision（不把保存期间的输入回退掉）。
    useEditorStore.getState().commitSavedContent(workspace.key, snapshot.id, data.content.content);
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
  return Boolean(
    data.virtualUri || data.content.is_binary || data.content.size > MAX_EDITABLE_FILE_BYTES,
  );
}
