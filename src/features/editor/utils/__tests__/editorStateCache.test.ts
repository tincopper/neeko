import { history, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  EDITOR_STATE_FIELDS,
  __resetEditorStateCacheForTest,
  clearEditorState,
  editorStateCacheKey,
  peekEditorState,
  pruneEditorStateCache,
  saveEditorState,
} from '../editorStateCache';

beforeEach(() => {
  __resetEditorStateCacheForTest();
});

describe('editorStateCache（T4 非活动 tab EditorState 缓存）', () => {
  it('save/peek 非破坏读取；clear 删除条目', () => {
    const state = EditorState.create({ doc: 'abc' });
    saveEditorState('p1', 't1', state);
    const first = peekEditorState('p1', 't1');
    const second = peekEditorState('p1', 't1');
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(first?.json.doc).toBe('abc');

    clearEditorState('p1', 't1');
    expect(peekEditorState('p1', 't1')).toBeUndefined();
  });

  it('prune 只保留仍存在的 tab key', () => {
    saveEditorState('p1', 'a', EditorState.create({ doc: 'a' }));
    saveEditorState('p1', 'b', EditorState.create({ doc: 'b' }));
    pruneEditorStateCache(new Set([editorStateCacheKey('p1', 'a')]));
    expect(peekEditorState('p1', 'a')).toBeDefined();
    expect(peekEditorState('p1', 'b')).toBeUndefined();
  });

  it('序列化往返保留文档、选区与 undo 历史', () => {
    const base = EditorState.create({ doc: 'const a = 1;\n', extensions: [history()] });
    const edited = base.update({
      changes: { from: base.doc.length, insert: '// edit\n' },
      userEvent: 'input.type',
    }).state;
    saveEditorState('p1', 't1', edited);
    const cached = peekEditorState('p1', 't1');
    expect(cached).toBeDefined();

    const restored = EditorState.fromJSON(
      cached!.json,
      { doc: '', extensions: [history()] },
      EDITOR_STATE_FIELDS,
    );
    expect(restored.doc.toString()).toBe(edited.doc.toString());

    let undone: EditorState | null = null;
    undo({
      state: restored,
      dispatch: (tr) => {
        undone = tr.state;
      },
    });
    expect(undone).not.toBeNull();
    expect(undone!.doc.toString()).toBe('const a = 1;\n');
  });
});
