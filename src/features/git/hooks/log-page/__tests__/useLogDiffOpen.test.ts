import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { ConnectionContext } from '@/shared/types';
import { WorkspaceSession, type ProjectId } from '@/shared/utils/workspaceRef';

import { useLogDiffOpen } from '../useLogDiffOpen';

const PROJECT_ID = 'proj-1' as ProjectId;
const FILES = [
  { path: 'a.ts', status: 'M', additions: 2, deletions: 1 },
  { path: 'b.ts', status: 'A', additions: 5, deletions: 0 },
  { path: 'c.ts', status: 'D', additions: 0, deletions: 3 },
];
const CTX: ConnectionContext = { type: 'local', projectId: PROJECT_ID };

describe('useLogDiffOpen', () => {
  beforeEach(() => {
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
    useWorkspaceStore.setState({ byProject: {} });
    useProjectStore.setState({ activeProjectId: PROJECT_ID });
    useBottomPanelStore.setState({ byProject: {} });
  });

  it('single path opens a single-file diff tab in the main workspace', () => {
    const { result } = renderHook(() => useLogDiffOpen(PROJECT_ID, 'abc1234', FILES, CTX, null));
    act(() => result.current.openPaths(['b.ts']));
    const tabKey = WorkspaceSession.of(PROJECT_ID, null).key;
    const diffTab = useEditorStore
      .getState()
      .tabs[tabKey]?.tabs.find((t) => t.data.kind === 'diff');
    expect(diffTab).toBeDefined();
    if (!diffTab || diffTab.data.kind !== 'diff') return;
    expect(diffTab.data.filePath).toBe('b.ts');
    expect(diffTab.data.combined).toBe(false);
  });

  it('multiple paths open a combined diff of only the selected subset', () => {
    const { result } = renderHook(() => useLogDiffOpen(PROJECT_ID, 'abc1234', FILES, CTX, null));
    act(() => result.current.openPaths(['a.ts', 'c.ts']));
    const tabKey = WorkspaceSession.of(PROJECT_ID, null).key;
    const diffTab = useEditorStore
      .getState()
      .tabs[tabKey]?.tabs.find((t) => t.data.kind === 'diff');
    if (!diffTab || diffTab.data.kind !== 'diff') throw new Error('diff tab missing');
    expect(diffTab.data.combined).toBe(true);
    expect(diffTab.data.combinedFiles?.map((f) => f.path)).toEqual(['a.ts', 'c.ts']);
    expect(diffTab.data.filePath).toBe('a.ts');
  });

  it('keeps the bottom git-log panel open when opening a diff', () => {
    useBottomPanelStore.getState().openPanel(PROJECT_ID, 'git-log');
    const { result } = renderHook(() => useLogDiffOpen(PROJECT_ID, 'abc1234', FILES, CTX, null));
    act(() => result.current.openPaths(['a.ts']));
    const owner = useBottomPanelStore.getState().byProject[PROJECT_ID]?.bottomPanel;
    expect(owner).toBe('git-log');
  });

  it('empty path list is a no-op', () => {
    const { result } = renderHook(() => useLogDiffOpen(PROJECT_ID, 'abc1234', FILES, CTX, null));
    act(() => result.current.openPaths([]));
    const tabKey = WorkspaceSession.of(PROJECT_ID, null).key;
    expect(useEditorStore.getState().tabs[tabKey]?.tabs ?? []).toHaveLength(0);
  });
});
