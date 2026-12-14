/**
 * 行尾 blame 注释的行为契约（真实 EditorView）。
 *
 * 覆盖：只有**光标所在行**有 widget、文案/悬浮提示字段、选择移动后旧行立即清除、
 * 无归属行零渲染、`enabled=false` 完全卸载。
 */
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';

import type { GitBlameLine } from '@/shared/types/git';

import {
  blameLabel,
  blameTooltip,
  createGitBlameExtensions,
  gitBlameField,
  setGitBlameEffect,
} from '../index';

const DOC = ['line one', 'line two', 'line three'].join('\n');

function row(overrides: Partial<GitBlameLine> = {}): GitBlameLine {
  return {
    line: 1,
    commit_hash: 'a'.repeat(40),
    short_hash: 'aaaaaaa',
    author: 'Alice',
    author_email: 'alice@example.com',
    // 相对时间用「刚刚」区间，避免用例依赖真实时钟精度。
    author_time: new Date().toISOString(),
    subject: 'first commit',
    ...overrides,
  };
}

function makeView(enabled = true) {
  const parent = document.createElement('div');
  document.body.appendChild(parent);
  return new EditorView({
    state: EditorState.create({ doc: DOC, extensions: createGitBlameExtensions(enabled) }),
    parent,
  });
}

function widgetInLine(view: EditorView, index: number): HTMLElement | null {
  const line = view.dom.querySelectorAll<HTMLElement>('.cm-line')[index];
  return line?.querySelector<HTMLElement>('.cm-git-blame-widget') ?? null;
}

describe('blameLabel / blameTooltip', () => {
  it('should_render_author_and_relative_time', () => {
    const now = Date.parse('2026-12-13T12:00:00Z');
    const subject = row({ author_time: '2026-12-13T09:00:00Z' });
    expect(blameLabel(subject, now)).toBe('Alice · 3h');
  });

  it('should_fall_back_to_author_only_when_time_is_unparseable', () => {
    expect(blameLabel(row({ author_time: '' }), Date.now())).toBe('Alice');
  });

  it('should_include_subject_author_mail_time_and_short_hash_in_tooltip', () => {
    const subject = row({ author_time: '2026-12-13T09:00:00Z' });
    expect(blameTooltip(subject)).toBe(
      'first commit · Alice <alice@example.com> · 2026-12-13T09:00:00Z · aaaaaaa',
    );
  });

  it('should_omit_empty_tooltip_parts', () => {
    const subject = row({ subject: '', author_email: '', short_hash: '' });
    expect(blameTooltip(subject)).toBe('Alice · ' + subject.author_time);
  });
});

describe('git blame decoration', () => {
  const views: EditorView[] = [];

  afterEach(() => {
    for (const view of views.splice(0)) view.destroy();
    document.body.innerHTML = '';
  });

  function open(enabled = true) {
    const view = makeView(enabled);
    views.push(view);
    return view;
  }

  it('should_render_widget_only_on_the_active_line', () => {
    const view = open();
    view.dispatch({ effects: setGitBlameEffect.of([row({ line: 1 }), row({ line: 2 })]) });

    // 光标默认在第 1 行：只有第 1 行有注释。
    expect(widgetInLine(view, 0)).not.toBeNull();
    expect(widgetInLine(view, 1)).toBeNull();
    expect(view.dom.querySelectorAll('.cm-git-blame-widget')).toHaveLength(1);
    expect(widgetInLine(view, 0)?.textContent).toBe('Alice · 刚刚');
  });

  it('should_move_widget_and_drop_old_line_when_selection_changes', () => {
    const view = open();
    view.dispatch({ effects: setGitBlameEffect.of([row({ line: 1 }), row({ line: 2 })]) });

    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });

    expect(widgetInLine(view, 0)).toBeNull();
    expect(widgetInLine(view, 1)).not.toBeNull();
    expect(widgetInLine(view, 1)?.title).toContain('first commit');
  });

  it('should_render_nothing_when_active_line_has_no_record', () => {
    const view = open();
    view.dispatch({ effects: setGitBlameEffect.of([row({ line: 2 })]) });

    view.dispatch({ selection: { anchor: view.state.doc.line(3).from } });
    expect(view.dom.querySelectorAll('.cm-git-blame-widget')).toHaveLength(0);
  });

  it('should_clear_widget_when_blame_data_is_empty', () => {
    const view = open();
    view.dispatch({ effects: setGitBlameEffect.of([row({ line: 1 })]) });
    expect(view.dom.querySelectorAll('.cm-git-blame-widget')).toHaveLength(1);

    view.dispatch({ effects: setGitBlameEffect.of([]) });
    expect(view.dom.querySelectorAll('.cm-git-blame-widget')).toHaveLength(0);
  });

  it('should_not_render_when_extensions_are_disabled', () => {
    const view = open(false);
    view.dispatch({ effects: setGitBlameEffect.of([row({ line: 1 })]) });

    // 字段未装配 ⇒ 效果无人消费，也不能凭空建 widget。
    expect(view.dom.querySelectorAll('.cm-git-blame-widget')).toHaveLength(0);
  });

  it('should_store_the_latest_rows_in_the_field', () => {
    const view = open();
    const rows = [row({ line: 3, author: 'Bob' })];
    view.dispatch({ effects: setGitBlameEffect.of(rows) });
    expect(view.state.field(gitBlameField)).toEqual(rows);
  });

  it('should_survive_reconfigure_of_the_whole_extension_set', () => {
    // 回归：`@uiw/react-codemirror` 在 extensions prop 身份变化时会整段 reconfigure。
    // 装饰若以 StateField 读同批字段，槽位初始化顺序可能让被读值为 `undefined`
    // （实测崩溃点：`Cannot read properties of undefined (reading 'length')`）。
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    const view = new EditorView({
      state: EditorState.create({ doc: DOC }),
      parent,
    });
    views.push(view);

    expect(() =>
      view.dispatch({ effects: StateEffect.reconfigure.of(createGitBlameExtensions(true)) }),
    ).not.toThrow();

    view.dispatch({ effects: setGitBlameEffect.of([row({ line: 1 })]) });
    expect(view.dom.querySelectorAll('.cm-git-blame-widget')).toHaveLength(1);
  });
});
