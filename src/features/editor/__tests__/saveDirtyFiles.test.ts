// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useEditorStore } from '@/shared/store/editorStore';
import { useNotificationStore } from '@/shared/store/notificationStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { FileTabData, Tab } from '@/shared/types';
import { WorkspaceSession } from '@/shared/utils/workspaceRef';

import { registerEditorFlush, unregisterEditorFlush } from '../api/editorFlush';
import { prepareWorkspaceForRun, saveDirtyFilesForWorkspace } from '../store/saveDirtyFiles';

const { writeFileContentMock } = vi.hoisted(() => ({ writeFileContentMock: vi.fn() }));

vi.mock('@/features/file/api/fileApi', () => ({ writeFileContent: writeFileContentMock }));

function makeFileTab(
  session: WorkspaceSession,
  id: string,
  overrides: Partial<FileTabData> = {},
): Tab {
  return {
    id,
    scope: { kind: 'workspace', session },
    title: id,
    data: {
      kind: 'file',
      filePath: `${id}.ts`,
      fileName: `${id}.ts`,
      content: { path: `${id}.ts`, content: `edited:${id}`, size: 10, is_binary: false },
      isDirty: true,
      ...overrides,
    },
  };
}

function tabFor(session: WorkspaceSession, id: string): Tab | undefined {
  return useEditorStore.getState().tabs[session.key]?.tabs.find((tab) => tab.id === id);
}

beforeEach(() => {
  useEditorStore.setState({ tabs: {}, editorLayout: {} });
  writeFileContentMock.mockReset().mockResolvedValue(undefined);
});

describe('saveDirtyFilesForWorkspace', () => {
  it('保存前回写已挂载视图：防抖窗口内的编辑也落盘', async () => {
    const main = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(
      makeFileTab(main, 'a', {
        content: { path: 'a.ts', content: 'stale', size: 5, is_binary: false },
      }),
    );
    const viewOwner = {};
    registerEditorFlush(viewOwner, () => {
      useEditorStore.getState().syncEditorContent(main.key, 'a', 'latest-in-view');
    });

    try {
      await expect(saveDirtyFilesForWorkspace(main)).resolves.toEqual({
        ok: true,
        savedCount: 1,
      });
      expect(writeFileContentMock).toHaveBeenCalledWith(main, 'a.ts', 'latest-in-view');
    } finally {
      unregisterEditorFlush(viewOwner);
    }
  });

  it('IME 组字中保存：等最终提交后才落盘，不写临时拼音', async () => {
    const main = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(
      makeFileTab(main, 'a', {
        content: { path: 'a.ts', content: 'x', size: 1, is_binary: false },
      }),
    );

    let composing = true;
    let settle: () => void = () => {};
    const viewOwner = {};
    registerEditorFlush(
      viewOwner,
      () => {
        // 组字中第一次回写只登记 pending（等价真实 `useEditorDocSync`）；
        // settle 后第二次回写才写最终文本。
        if (!composing) useEditorStore.getState().syncEditorContent(main.key, 'a', 'x拼音');
      },
      () =>
        new Promise<'settled'>((resolve) => {
          settle = () => resolve('settled');
        }),
      () => composing,
    );

    try {
      const saving = saveDirtyFilesForWorkspace(main);
      expect(writeFileContentMock).not.toHaveBeenCalled();

      composing = false;
      settle();
      await expect(saving).resolves.toEqual({ ok: true, savedCount: 1 });
      expect(writeFileContentMock).toHaveBeenCalledWith(main, 'a.ts', 'x拼音');
    } finally {
      unregisterEditorFlush(viewOwner);
    }
  });

  it('saves only dirty named files in the requested workspace and marks them clean', async () => {
    const main = WorkspaceSession.of('p1', null);
    const worktree = WorkspaceSession.of('p1', '/repo/.worktrees/feature');
    useEditorStore.getState().addTab(makeFileTab(main, 'main'));
    useEditorStore.getState().addTab(makeFileTab(worktree, 'worktree'));
    useEditorStore.getState().addTab(makeFileTab(worktree, 'clean', { isDirty: false }));
    useEditorStore.getState().addTab({
      id: 'terminal',
      scope: { kind: 'workspace', session: worktree },
      title: 'terminal',
      data: { kind: 'terminal', agentId: null },
    });

    await expect(saveDirtyFilesForWorkspace(worktree)).resolves.toEqual({
      ok: true,
      savedCount: 1,
    });
    expect(writeFileContentMock).toHaveBeenCalledTimes(1);
    expect(writeFileContentMock).toHaveBeenCalledWith(worktree, 'worktree.ts', 'edited:worktree');
    expect(tabFor(main, 'main')?.data.kind === 'file' && tabFor(main, 'main')?.data.isDirty).toBe(
      true,
    );
    expect(
      tabFor(worktree, 'worktree')?.data.kind === 'file' &&
        tabFor(worktree, 'worktree')?.data.isDirty,
    ).toBe(false);
  });

  it('does not write and blocks on a dirty untitled file', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore
      .getState()
      .addTab(makeFileTab(session, 'untitled', { isUntitled: true, untitledName: 'Untitled-1' }));

    await expect(saveDirtyFilesForWorkspace(session)).resolves.toEqual({
      ok: false,
      reason: 'untitled',
      filePath: 'Untitled-1',
    });
    expect(writeFileContentMock).not.toHaveBeenCalled();
  });

  it('blocks on a dirty read-only file without writing it', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(makeFileTab(session, 'readonly', { readOnly: true }));

    await expect(saveDirtyFilesForWorkspace(session)).resolves.toMatchObject({
      ok: false,
      reason: 'read-only',
      filePath: 'readonly.ts',
    });
    expect(writeFileContentMock).not.toHaveBeenCalled();
  });

  it('reports binary and oversized dirty files as unsupported, not read-only', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(
      makeFileTab(session, 'image', {
        content: { path: 'image.png', content: '', size: 10, is_binary: true },
      }),
    );

    await expect(saveDirtyFilesForWorkspace(session)).resolves.toMatchObject({
      ok: false,
      reason: 'unsupported',
      filePath: 'image.ts',
    });
    expect(writeFileContentMock).not.toHaveBeenCalled();
  });

  it('reports oversized dirty files as unsupported', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(
      makeFileTab(session, 'huge', {
        content: { path: 'huge.ts', content: 'x', size: 512 * 1024 + 1, is_binary: false },
      }),
    );

    await expect(saveDirtyFilesForWorkspace(session)).resolves.toMatchObject({
      ok: false,
      reason: 'unsupported',
      filePath: 'huge.ts',
    });
    expect(writeFileContentMock).not.toHaveBeenCalled();
  });

  it('reports a write failure and leaves that file dirty', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(makeFileTab(session, 'broken'));
    writeFileContentMock.mockRejectedValue(new Error('disk full'));

    await expect(saveDirtyFilesForWorkspace(session)).resolves.toMatchObject({
      ok: false,
      reason: 'write-failed',
      filePath: 'broken.ts',
      error: 'Error: disk full',
    });
    expect(
      tabFor(session, 'broken')?.data.kind === 'file' && tabFor(session, 'broken')?.data.isDirty,
    ).toBe(true);
  });

  it('fails closed if the buffer changes while its snapshot is being written', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(makeFileTab(session, 'changing'));
    let finishWrite!: () => void;
    writeFileContentMock.mockImplementation(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );

    const saving = saveDirtyFilesForWorkspace(session);
    const tab = tabFor(session, 'changing');
    if (tab?.data.kind !== 'file') throw new Error('expected file tab');
    useEditorStore.getState().updateTab(session.key, 'changing', {
      kind: 'file',
      content: { ...tab.data.content, content: 'newer edit' },
      isDirty: true,
    });
    finishWrite();

    await expect(saving).resolves.toMatchObject({
      ok: false,
      reason: 'buffer-changed',
      filePath: 'changing.ts',
    });
    const current = tabFor(session, 'changing');
    expect(current?.data.kind === 'file' && current.data.content.content).toBe('newer edit');
    expect(current?.data.kind === 'file' && current.data.isDirty).toBe(true);
  });

  it('coalesces concurrent saves for the same workspace', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(makeFileTab(session, 'shared'));
    let finishWrite!: () => void;
    writeFileContentMock.mockImplementation(
      () => new Promise<void>((resolve) => (finishWrite = resolve)),
    );

    const first = saveDirtyFilesForWorkspace(session);
    const second = saveDirtyFilesForWorkspace(session);
    expect(second).toBe(first);
    expect(writeFileContentMock).toHaveBeenCalledTimes(1);
    finishWrite();
    await expect(first).resolves.toEqual({ ok: true, savedCount: 1 });
  });

  it('clears the in-flight entry after completion so later dirty edits save again', async () => {
    const session = WorkspaceSession.of('p1', null);
    useEditorStore.getState().addTab(makeFileTab(session, 'first'));
    await saveDirtyFilesForWorkspace(session);

    const tab = tabFor(session, 'first');
    if (tab?.data.kind !== 'file') throw new Error('expected file tab');
    useEditorStore.getState().updateTab(session.key, 'first', {
      kind: 'file',
      content: { ...tab.data.content, content: 'second edit' },
      isDirty: true,
    });

    await expect(saveDirtyFilesForWorkspace(session)).resolves.toEqual({
      ok: true,
      savedCount: 1,
    });
    expect(writeFileContentMock).toHaveBeenCalledTimes(2);
    expect(writeFileContentMock).toHaveBeenLastCalledWith(session, 'first.ts', 'second edit');
  });

  it('does not coalesce saves from different workspaces', async () => {
    const main = WorkspaceSession.of('p1', null);
    const worktree = WorkspaceSession.of('p1', '/repo/.worktrees/feature');
    useEditorStore.getState().addTab(makeFileTab(main, 'main'));
    useEditorStore.getState().addTab(makeFileTab(worktree, 'worktree'));

    let finishMain!: () => void;
    let finishWorktree!: () => void;
    writeFileContentMock
      .mockImplementationOnce(() => new Promise<void>((r) => (finishMain = r)))
      .mockImplementationOnce(() => new Promise<void>((r) => (finishWorktree = r)));

    const savingMain = saveDirtyFilesForWorkspace(main);
    const savingWorktree = saveDirtyFilesForWorkspace(worktree);
    expect(savingMain).not.toBe(savingWorktree);
    expect(writeFileContentMock).toHaveBeenCalledTimes(2);

    finishMain();
    finishWorktree();
    await expect(savingMain).resolves.toEqual({ ok: true, savedCount: 1 });
    await expect(savingWorktree).resolves.toEqual({ ok: true, savedCount: 1 });
  });
});

describe('prepareWorkspaceForRun', () => {
  beforeEach(() => {
    useNotificationStore.setState({ notifications: [], unreadCount: 0 });
    useWorkspaceStore.setState({ byProject: {}, activeTeam: null });
  });

  it('notifies and blocks when a dirty file cannot be saved', async () => {
    const session = WorkspaceSession.of('p1', null);
    useWorkspaceStore.getState().setActiveWorkspace('p1', null);
    useEditorStore
      .getState()
      .addTab(makeFileTab(session, 'untitled', { isUntitled: true, untitledName: 'Untitled-1' }));

    await expect(prepareWorkspaceForRun(session)).resolves.toBe(false);
    expect(useNotificationStore.getState().notifications[0]?.message).toContain('Untitled-1');
  });

  it('blocks when the active workspace changed before saving', async () => {
    const session = WorkspaceSession.of('p1', null);
    useWorkspaceStore.getState().setActiveWorkspace('p1', '/repo/.worktrees/other');
    useEditorStore.getState().addTab(makeFileTab(session, 'a'));

    await expect(prepareWorkspaceForRun(session)).resolves.toBe(false);
    expect(useNotificationStore.getState().notifications[0]?.message).toContain(
      'Workspace changed',
    );
    expect(writeFileContentMock).not.toHaveBeenCalled();
  });
});
