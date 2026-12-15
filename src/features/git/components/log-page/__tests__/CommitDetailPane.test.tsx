import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CommitDetail, CommitFileChange } from '@/features/git/types';

vi.mock('@/shared/hooks/useCopyToClipboard', () => ({
  useCopyToClipboard: () => vi.fn().mockResolvedValue(true),
}));

import { CommitDetailPane, type CommitDetailPaneProps } from '../CommitDetailPane';

const DETAIL: CommitDetail = {
  hash: 'abcdef1234567890',
  short_hash: 'abcdef1',
  author: 'Alice',
  email: 'alice@example.test',
  timestamp: '2026-12-15T10:00:00Z',
  message: 'feat: title\n\nline1\nline2\nline3\nline4\nline5',
  parents: ['1111111aaaaaaaa', '2222222bbbbbbbb'],
  refs: 'HEAD -> main, origin/main, tag: v1.0.0',
};

const FILES: CommitFileChange[] = [
  { path: 'src/app.ts', status: 'M', additions: 10, deletions: 2 },
  { path: 'README.md', status: 'A', additions: 5, deletions: 0 },
];

function setup(overrides: Partial<CommitDetailPaneProps> = {}) {
  const props: CommitDetailPaneProps = {
    selectedHash: DETAIL.hash,
    detail: DETAIL,
    files: FILES,
    loading: false,
    error: null,
    branches: ['main', 'origin/main'],
    activeFilePath: 'src/app.ts',
    selectedPaths: new Set(['src/app.ts']),
    focusZone: 'files',
    expanded: false,
    filesCollapsed: false,
    onToggleExpanded: vi.fn(),
    onToggleFilesCollapsed: vi.fn(),
    onSelectFile: vi.fn(),
    onOpenPaths: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
  const utils = render(<CommitDetailPane {...props} />);
  return { props, ...utils };
}

describe('CommitDetailPane', () => {
  it('renders title, ref pills, author, metadata, summary and files', () => {
    setup();
    expect(screen.getByTestId('detail-header')).toHaveTextContent('feat: title');
    expect(screen.getByTestId('detail-header')).toHaveTextContent('main');
    expect(screen.getByTestId('detail-header')).toHaveTextContent('v1.0.0');
    expect(screen.getByTestId('detail-author-row')).toHaveTextContent('alice@example.test');
    expect(screen.getByTestId('detail-commit-hash')).toHaveTextContent('abcdef1');
    expect(screen.getByTestId('detail-parents')).toHaveTextContent('1111111 2222222');
    expect(screen.getByTestId('detail-branches')).toHaveTextContent('main, origin/main');
    expect(screen.getByTestId('detail-files-summary')).toHaveTextContent('Changed 2 files');
    expect(screen.getByTestId('detail-files-summary')).toHaveTextContent('+15');
    expect(screen.getByTestId('detail-files-summary')).toHaveTextContent('-2');
    expect(screen.getByTestId('file-row-src/app.ts')).toBeInTheDocument();
  });

  it('collapses body lines after 3 and toggles expansion', () => {
    const { props, rerender } = setup();
    expect(screen.getByTestId('detail-message-body')).toHaveTextContent('line1');
    expect(screen.getByTestId('detail-message-body')).not.toHaveTextContent('line4');
    const toggle = screen.getByTestId('detail-body-toggle');
    expect(toggle).toHaveTextContent('Show 2 more lines');
    fireEvent.click(toggle);
    expect(props.onToggleExpanded).toHaveBeenCalledWith(true);

    rerender(<CommitDetailPane {...props} expanded />);
    expect(screen.getByTestId('detail-message-body')).toHaveTextContent('line5');
    expect(screen.getByTestId('detail-body-toggle')).toHaveTextContent('Collapse');
  });

  it('selects on click (with ⌘/Ctrl for multi-select) and opens diff on double-click', () => {
    const { props, rerender } = setup();
    fireEvent.click(screen.getByTestId('file-row-src/app.ts'));
    expect(props.onSelectFile).toHaveBeenLastCalledWith('src/app.ts', false);
    fireEvent.click(screen.getByTestId('file-row-README.md'), { metaKey: true });
    expect(props.onSelectFile).toHaveBeenLastCalledWith('README.md', true);
    fireEvent.doubleClick(screen.getByTestId('file-row-src/app.ts'));
    expect(props.onOpenPaths).toHaveBeenLastCalledWith(['src/app.ts']);

    rerender(<CommitDetailPane {...props} selectedPaths={new Set(['src/app.ts', 'README.md'])} />);
    fireEvent.doubleClick(screen.getByTestId('file-row-src/app.ts'));
    expect(props.onOpenPaths).toHaveBeenLastCalledWith(['src/app.ts', 'README.md']);
  });

  it('shows empty, loading, error and no-files states', () => {
    const { props, rerender } = setup({ selectedHash: null, detail: null });
    expect(screen.getByTestId('detail-empty')).toBeInTheDocument();

    rerender(<CommitDetailPane {...props} selectedHash="x" detail={null} loading />);
    expect(screen.getByTestId('detail-loading')).toBeInTheDocument();

    rerender(
      <CommitDetailPane {...props} selectedHash="x" detail={null} loading={false} error="boom" />,
    );
    expect(screen.getByTestId('detail-error')).toHaveTextContent('Failed to load commit details');
    fireEvent.click(screen.getByTestId('detail-retry'));
    expect(props.onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <CommitDetailPane
        {...props}
        selectedHash={DETAIL.hash}
        detail={DETAIL}
        error={null}
        files={[]}
      />,
    );
    expect(screen.getByTestId('file-list-empty')).toHaveTextContent('No file changes');
  });

  it('always renders the English shortcut hint bar', () => {
    setup();
    const bar = screen.getByTestId('detail-hint-bar');
    expect(bar).toHaveTextContent('File list');
    expect(bar).toHaveTextContent('Open diff');
    expect(bar).toHaveTextContent('Multi-select');
  });
});
