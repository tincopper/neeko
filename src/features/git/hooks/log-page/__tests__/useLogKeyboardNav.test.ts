import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CommitEntry, CommitFileChange } from '@/shared/types';

import { useLogKeyboardNav, type LogFocusZone } from '../useLogKeyboardNav';

function commit(hash: string): CommitEntry {
  return {
    hash,
    short_hash: hash.slice(0, 7),
    author: 'Alice',
    timestamp: '2026-12-15T00:00:00Z',
    message: hash,
    refs: '',
    parents: [],
  };
}

function file(path: string): CommitFileChange {
  return { path, status: 'M', additions: 1, deletions: 0 };
}

function makeEnv() {
  const panel = document.createElement('div');
  const inner = document.createElement('button');
  const searchInput = document.createElement('input');
  panel.appendChild(inner);
  panel.appendChild(searchInput);
  document.body.appendChild(panel);
  return {
    panel,
    inner,
    searchInput,
    cleanup: () => panel.remove(),
  };
}

function keydown(target: EventTarget, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

const COMMITS = [commit('c1'), commit('c2'), commit('c3')];
const FILES = [file('a.ts'), file('b.ts')];

function setup(overrides: Partial<Parameters<typeof useLogKeyboardNav>[0]> = {}) {
  const env = makeEnv();
  const handlers = {
    onSelectCommit: vi.fn(),
    onFocusZoneChange: vi.fn(),
    onMoveActiveFile: vi.fn(),
    onOpenActiveFile: vi.fn(),
  };
  const props: Parameters<typeof useLogKeyboardNav>[0] = {
    enabled: true,
    focusZone: 'commits' as LogFocusZone,
    commits: COMMITS,
    selectedHash: 'c1',
    files: FILES,
    searchInputRef: { current: env.searchInput },
    panelRef: { current: env.panel },
    ...handlers,
    ...overrides,
  };
  const hook = renderHook((p: typeof props) => useLogKeyboardNav(p), { initialProps: props });
  return { env, ...handlers, hook, props };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('useLogKeyboardNav', () => {
  it('⌘F / Ctrl+F focuses the search input', () => {
    const { env, hook } = setup();
    act(() => keydown(document.body, { key: 'f', metaKey: true }));
    expect(document.activeElement).toBe(env.searchInput);
    env.searchInput.blur();
    act(() => keydown(document.body, { key: 'f', ctrlKey: true }));
    expect(document.activeElement).toBe(env.searchInput);
    hook.unmount();
  });

  it('does not trigger navigation while an input is focused', () => {
    const { env, onSelectCommit, hook } = setup();
    act(() => keydown(env.searchInput, { key: 'ArrowDown' }));
    expect(onSelectCommit).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('ArrowDown / ArrowUp move the selected commit and clamp at ends', () => {
    const { env, onSelectCommit, hook, props } = setup();
    act(() => keydown(env.inner, { key: 'ArrowDown' }));
    expect(onSelectCommit).toHaveBeenLastCalledWith('c2');
    act(() => keydown(env.inner, { key: 'J' }));
    expect(onSelectCommit).toHaveBeenLastCalledWith('c2');

    hook.rerender({ ...props, selectedHash: 'c3' });
    onSelectCommit.mockClear();
    act(() => keydown(env.inner, { key: 'ArrowDown' }));
    expect(onSelectCommit).not.toHaveBeenCalled();
    act(() => keydown(env.inner, { key: 'k' }));
    expect(onSelectCommit).toHaveBeenLastCalledWith('c2');
    hook.unmount();
  });

  it('Tab switches focus between commits and files (stays on commits without files)', () => {
    const { env, onFocusZoneChange, hook, props } = setup();
    act(() => keydown(env.inner, { key: 'Tab' }));
    expect(onFocusZoneChange).toHaveBeenLastCalledWith('files');

    hook.rerender({ ...props, focusZone: 'files' });
    act(() => keydown(env.inner, { key: 'Tab' }));
    expect(onFocusZoneChange).toHaveBeenLastCalledWith('commits');

    hook.rerender({ ...props, focusZone: 'commits', files: [] });
    onFocusZoneChange.mockClear();
    act(() => keydown(env.inner, { key: 'Tab' }));
    expect(onFocusZoneChange).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('Enter in the commit zone moves focus to the file list', () => {
    const { env, onFocusZoneChange, hook } = setup();
    act(() => keydown(env.inner, { key: 'Enter' }));
    expect(onFocusZoneChange).toHaveBeenLastCalledWith('files');
    hook.unmount();
  });

  it('file zone arrows move the active file and Enter opens it', () => {
    const { env, onMoveActiveFile, onOpenActiveFile, onSelectCommit, hook } = setup({
      focusZone: 'files',
    });
    act(() => keydown(env.inner, { key: 'ArrowDown' }));
    expect(onMoveActiveFile).toHaveBeenLastCalledWith(1);
    expect(onSelectCommit).not.toHaveBeenCalled();
    act(() => keydown(env.inner, { key: 'Escape' }));
    act(() => keydown(env.inner, { key: 'Enter' }));
    expect(onOpenActiveFile).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it('ignores list keys when the event is outside the panel or disabled', () => {
    const { onSelectCommit, hook, props } = setup();
    act(() => keydown(document.body, { key: 'ArrowDown' }));
    expect(onSelectCommit).not.toHaveBeenCalled();
    hook.rerender({ ...props, enabled: false });
    const panelTarget = document.querySelector('button')!;
    act(() => keydown(panelTarget, { key: 'ArrowDown' }));
    expect(onSelectCommit).not.toHaveBeenCalled();
    hook.unmount();
  });
});
