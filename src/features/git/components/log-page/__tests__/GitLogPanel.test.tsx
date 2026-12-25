import { fireEvent, render, screen, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CommitDetail, CommitEntry, CommitFileChange, GitRefTree } from '@/features/git/types';
import { useBottomPanelStore } from '@/shared/store/bottomPanelStore';
import { useEditorStore } from '@/shared/store/editorStore';
import { useProjectStore } from '@/shared/store/projectStore';
import { useWorkspaceStore } from '@/shared/store/workspaceStore';
import type { ConnectionContext } from '@/shared/types';
import type { ProjectCommands } from '@/shared/types/activeProject';
import { WorkspaceSession, type ProjectId, type WorkspaceKey } from '@/shared/utils/workspaceRef';
import { flushMicrotasks } from '@/testing/async';

vi.mock('@/shared/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => vi.fn().mockResolvedValue(true),
}));

import GitLogPanel from '../GitLogPanel';

const PROJECT_ID = 'p1' as ProjectId;
const W1 = WorkspaceSession.of(PROJECT_ID, null).key;
const W2 = 'p2:main' as WorkspaceKey;
const CTX: ConnectionContext = { type: 'local', projectId: PROJECT_ID };

const TREE: GitRefTree = {
  current_branch: 'main',
  locals: [
    { name: 'main', kind: 'local', target_hash: 'h1' },
    { name: 'side', kind: 'local', target_hash: 'h2' },
  ],
  remotes: [{ name: 'origin/main', kind: 'remote', target_hash: 'h1' }],
  tags: [{ name: 'v1.0.0', kind: 'tag', target_hash: 'h2' }],
};

const COMMITS: CommitEntry[] = [
  {
    hash: 'h1',
    short_hash: 'h1',
    author: 'Alice',
    timestamp: '2026-12-15T10:00:00Z',
    message: 'feat: first',
    refs: 'main',
    refs_list: [{ kind: 'branch', name: 'main' }],
    parents: [],
  },
  {
    hash: 'h2',
    short_hash: 'h2',
    author: 'Bob',
    timestamp: '2026-12-14T10:00:00Z',
    message: 'fix: second',
    refs: '',
    refs_list: [],
    parents: ['h1'],
  },
];

const DETAIL: CommitDetail = {
  hash: 'h1',
  short_hash: 'h1',
  author: 'Alice',
  email: 'alice@example.test',
  timestamp: '2026-12-15T10:00:00Z',
  message: 'feat: first\n\nbody line',
  parents: [],
  refs: 'HEAD -> main',
};

const FILES: CommitFileChange[] = [
  { path: 'src/app.ts', status: 'M', additions: 3, deletions: 1 },
  { path: 'README.md', status: 'A', additions: 2, deletions: 0 },
];

function makeCommands(
  overrides: {
    tree?: GitRefTree;
    commits?: CommitEntry[];
    detail?: CommitDetail;
    files?: CommitFileChange[];
  } = {},
) {
  const commands = {
    getGitRefTree: vi.fn().mockResolvedValue(overrides.tree ?? TREE),
    queryCommitLog: vi.fn().mockResolvedValue({
      commits: overrides.commits ?? COMMITS,
      total: (overrides.commits ?? COMMITS).length,
      has_more: false,
    }),
    getGitLogFilterOptions: vi.fn().mockResolvedValue({
      authors: ['Alice', 'Bob'],
      current_author: 'Alice',
      paths: ['src'],
    }),
    getCommitDetail: vi.fn().mockResolvedValue(overrides.detail ?? DETAIL),
    getCommitFiles: vi.fn().mockResolvedValue(overrides.files ?? FILES),
    getCommitBranches: vi.fn().mockResolvedValue(['main']),
    getHeadHash: vi.fn().mockResolvedValue('h1'),
    cherryPick: vi.fn().mockResolvedValue(undefined),
  };
  return { commands: commands as unknown as ProjectCommands, mocks: commands };
}

function renderPanel(commands: ProjectCommands, workspaceKey: WorkspaceKey = W1) {
  return render(
    <GitLogPanel
      projectId={PROJECT_ID}
      commands={commands}
      workspaceKey={workspaceKey}
      connectionContext={CTX}
      checkoutPath={null}
    />,
  );
}

function findActiveDiffTab() {
  const tabKey = WorkspaceSession.of(PROJECT_ID, null).key;
  const store = useEditorStore.getState();
  const diffTab = store.tabs[tabKey]?.tabs.find((t) => t.data.kind === 'diff');
  const layout = store.editorLayout[tabKey];
  const activeIds = layout
    ? [
        layout.groups.left.activeTabId,
        layout.groups.right.activeTabId,
        layout.docked.left.activeTabId,
        layout.docked.right.activeTabId,
      ]
    : [];
  return { diffTab, activeIds };
}

describe('GitLogPanel', () => {
  beforeEach(() => {
    useBottomPanelStore.setState({ byProject: {} });
    useBottomPanelStore.getState().openPanel(PROJECT_ID, 'git-log');
    useEditorStore.setState({ tabs: {}, editorLayout: {} });
    useWorkspaceStore.setState({ byProject: {} });
    useProjectStore.setState({ activeProjectId: PROJECT_ID });
    localStorage.clear();
  });

  it('loads refs + first page, selects the first commit and renders detail', async () => {
    const { commands, mocks } = makeCommands();
    renderPanel(commands);

    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('commit-row-h1')).toBeInTheDocument();
    expect(screen.getByTestId('git-log-panel')).toBeInTheDocument();
    expect(screen.getByTestId('git-log-panel')).toHaveTextContent('Git Log');
    expect(screen.getByTestId('ref-row-head')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    expect(screen.getByTestId('ref-row-main')).toBeInTheDocument();
    expect(screen.getByTestId('log-filter-branch')).toHaveTextContent('Branch HEAD');
    expect(mocks.queryCommitLog).toHaveBeenLastCalledWith(
      expect.objectContaining({
        revision: null,
        ref_scope: null,
        search: null,
        skip: 0,
        limit: 50,
      }),
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('detail-header')).toHaveTextContent('feat: first');
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('detail-branches')).toHaveTextContent('main');
    expect(screen.getByTestId('commit-row-h1')).toHaveAttribute('aria-selected', 'true');
  });

  it('right-clicking a commit row opens the shared context menu and runs a P0 action', async () => {
    const { commands, mocks } = makeCommands();
    renderPanel(commands);
    await act(async () => {
      await flushMicrotasks();
    });
    const row = screen.getByTestId('commit-row-h2');

    fireEvent.contextMenu(row, { clientX: 50, clientY: 60 });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('context-menu')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Cherry-Pick'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.cherryPick).toHaveBeenCalledWith('h2');
  });

  it('double-clicking a file opens a diff tab in the main workspace and keeps the panel open', async () => {
    const { commands } = makeCommands();
    renderPanel(commands);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('file-row-src/app.ts')).toBeInTheDocument();

    fireEvent.doubleClick(screen.getByTestId('file-row-src/app.ts'));
    const { diffTab, activeIds } = findActiveDiffTab();
    expect(diffTab).toBeDefined();
    if (diffTab && diffTab.data.kind === 'diff') {
      expect(diffTab.data.filePath).toBe('src/app.ts');
      expect(diffTab.data.combined).toBe(false);
    }
    expect(activeIds).toContain('diff_singleton');
    expect(screen.getByTestId('git-log-panel')).toBeInTheDocument();
    expect(useBottomPanelStore.getState().byProject[PROJECT_ID]?.bottomPanel).toBe('git-log');
  });

  it('multi-selected files double-click opens a combined diff of the subset', async () => {
    const { commands } = makeCommands();
    renderPanel(commands);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('file-row-README.md')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('file-row-src/app.ts'));
    fireEvent.click(screen.getByTestId('file-row-README.md'), { metaKey: true });
    fireEvent.doubleClick(screen.getByTestId('file-row-src/app.ts'));
    const { diffTab } = findActiveDiffTab();
    if (!diffTab || diffTab.data.kind !== 'diff') throw new Error('diff tab missing');
    expect(diffTab.data.combined).toBe(true);
    expect(diffTab.data.combinedFiles?.map((f) => f.path)).toEqual(['src/app.ts', 'README.md']);
  });

  it('clicking a ref in the sidebar filters by that revision', async () => {
    const { commands, mocks } = makeCommands();
    renderPanel(commands);
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('ref-group-locals');
    fireEvent.click(screen.getByTestId('ref-group-locals'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('ref-row-side')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ref-row-side'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.queryCommitLog).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: 'side', ref_scope: null, skip: 0 }),
    );
  });

  it('branch filter menu switches the query to local branch scope', async () => {
    const { commands, mocks } = makeCommands();
    renderPanel(commands);
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('commit-row-h1');
    expect(screen.getByTestId('log-filter-branch')).toHaveTextContent('Branch HEAD');
    fireEvent.click(screen.getByTestId('log-filter-branch'));
    fireEvent.click(screen.getByTestId('branch-filter-local-scope'));
    await act(async () => {
      await flushMicrotasks();
    });
    expect(mocks.queryCommitLog).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: null, ref_scope: 'local', skip: 0 }),
    );
    expect(screen.getByTestId('log-filter-branch')).toHaveTextContent('Branch Local');
  });

  it('uses the standard Resizable split handles for sidebar and detail', async () => {
    const { commands } = makeCommands();
    renderPanel(commands);
    await act(async () => {
      await flushMicrotasks();
    });
    screen.getByTestId('commit-row-h1');
    const sidebarHandle = screen.getByLabelText('Resize ref sidebar');
    const detailHandle = screen.getByLabelText('Resize commit detail');
    expect(sidebarHandle).toHaveClass('cursor-col-resize');
    expect(detailHandle).toHaveClass('cursor-col-resize');
    expect(screen.getByLabelText('Resize git log panel')).toHaveAttribute(
      'aria-orientation',
      'horizontal',
    );
  });

  it('close button clears the git-log bottom panel owner', async () => {
    const { commands } = makeCommands();
    renderPanel(commands);
    fireEvent.click(screen.getByTestId('git-log-panel-close'));
    expect(useBottomPanelStore.getState().byProject[PROJECT_ID]?.bottomPanel ?? null).toBeNull();
  });

  it('dragging the top edge resizes the panel and persists the height', async () => {
    const { commands } = makeCommands();
    renderPanel(commands);
    const handle = screen.getByLabelText('Resize git log panel');
    fireEvent.mouseDown(handle, { clientY: 300 });
    fireEvent.mouseMove(document, { clientY: 250 });
    fireEvent.mouseUp(document);
    expect(localStorage.getItem('neeko.gitLog.panelHeight')).toBe('530');
    expect(screen.getByTestId('git-log-island')).toHaveStyle({ height: '530px' });
  });

  it('workspace change resets old data and reloads from the new workspace commands', async () => {
    const { commands } = makeCommands();
    const { rerender } = renderPanel(commands, W1);
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('commit-row-h1')).toBeInTheDocument();

    const next = makeCommands({
      commits: [
        {
          hash: 'n1',
          short_hash: 'n1',
          author: 'Carol',
          timestamp: '2026-12-15T10:00:00Z',
          message: 'chore: new workspace',
          refs: '',
          refs_list: [],
          parents: [],
        },
      ],
      detail: { ...DETAIL, hash: 'n1', short_hash: 'n1', message: 'chore: new workspace' },
      files: [],
    });
    rerender(
      <GitLogPanel
        projectId={PROJECT_ID}
        commands={next.commands}
        workspaceKey={W2}
        connectionContext={CTX}
        checkoutPath={null}
      />,
    );
    await act(async () => {
      await flushMicrotasks();
    });
    expect(screen.getByTestId('commit-row-n1')).toBeInTheDocument();
    expect(screen.queryByTestId('commit-row-h1')).not.toBeInTheDocument();
    expect(next.mocks.queryCommitLog).toHaveBeenCalled();
  });
});
