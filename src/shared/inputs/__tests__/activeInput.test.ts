import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  clearRememberedInsertFocus,
  insertIntoActiveInput,
  rememberInsertFocus,
  tryActivePorts,
} from '../activeInput';
import {
  registerInsertPort,
  unregisterInsertPort,
  type InsertPort,
  type InsertPortKind,
} from '../insertPorts';

/**
 * 「插入当前」仲裁（`insertIntoActiveInput`）。
 *
 * 顺序（与 `useFileDrop.arbitrate` 的 ②③④⑤⑥ 同序，无指针级）：
 * ① 焦点所在已注册端口 → ② 焦点普通文本控件 → ③ 本 session 内 `isActive()` 的端口
 *    （agent-composer → code-editor → terminal）→ 全失败返回 false。
 *
 * 与文件拖拽的差别：只认**当前激活**端口，不回落后台 tab 的端口。
 */

const SESSION = 'session-a';
const registered: string[] = [];
const mounted: HTMLElement[] = [];

function port(
  id: string,
  kind: InsertPortKind,
  overrides: Partial<Omit<InsertPort, 'id' | 'kind'>> = {},
) {
  const calls: string[] = [];
  const value: InsertPort = {
    id,
    kind,
    sessionKey: SESSION,
    el: null,
    isActive: () => false,
    insert: (text) => {
      calls.push(text);
      return true;
    },
    ...overrides,
  };
  registered.push(id);
  registerInsertPort(value);
  return { id, calls, value };
}

function mountEl<K extends keyof HTMLElementTagNameMap>(tag: K, parent?: HTMLElement) {
  const el = document.createElement(tag);
  (parent ?? document.body).appendChild(el);
  mounted.push(el);
  return el;
}

/** `document.execCommand('insertText')` 在选区处插入（真实浏览器行为的最小替身）。 */
function stubExecCommand() {
  const fn = vi.fn((command: string, _ui?: boolean, text?: string) => {
    const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
    if (command !== 'insertText' || !el || typeof el.selectionStart !== 'number') return false;
    const start = el.selectionStart;
    const end = el.selectionEnd ?? start;
    el.value = `${el.value.slice(0, start)}${text ?? ''}${el.value.slice(end)}`;
    el.setSelectionRange(start + (text ?? '').length, start + (text ?? '').length);
    return true;
  });
  (document as unknown as { execCommand: unknown }).execCommand = fn;
  return fn;
}

afterEach(() => {
  clearRememberedInsertFocus();
  for (const id of registered.splice(0)) unregisterInsertPort(id);
  for (const el of mounted.splice(0)) el.remove();
  delete (document as unknown as { execCommand?: unknown }).execCommand;
  vi.restoreAllMocks();
});

describe('insertIntoActiveInput — 焦点优先', () => {
  it('焦点所在端口优先于任何激活端口', () => {
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });
    const root = mountEl('div');
    const box = mountEl('textarea', root);
    const terminal = port('terminal:t1', 'terminal', { el: root });
    box.focus();

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(terminal.calls).toEqual(['hello']);
    expect(composer.calls).toHaveLength(0);
  });

  it('焦点端口 insert 返回 false 时继续降级到激活端口', () => {
    const root = mountEl('div');
    mountEl('textarea', root).focus();
    port('terminal:t1', 'terminal', { el: root, insert: () => false });
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(composer.calls).toEqual(['hello']);
  });
});

describe('insertIntoActiveInput — 焦点普通文本控件', () => {
  it('焦点 input / textarea 在光标处落地', () => {
    const input = mountEl('input');
    input.value = 'see ';
    input.focus();
    input.setSelectionRange(4, 4);
    stubExecCommand();
    port('agent-composer:c1', 'agent-composer', { isActive: () => true });

    expect(insertIntoActiveInput(SESSION, '/src/a.ts ')).toBe(true);
    expect(input.value).toBe('see /src/a.ts ');
  });

  it('焦点文本控件没真正落地时继续降级到激活端口', () => {
    const input = mountEl('input');
    input.value = 'unchanged';
    input.focus();
    input.setSelectionRange(9, 9);
    // execCommand 说成功但什么都没变（＝文本没进去）不得被当成落地
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => true);
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });

    expect(insertIntoActiveInput(SESSION, 'X')).toBe(true);
    expect(composer.calls).toEqual(['X']);
  });
});

describe('insertIntoActiveInput — 激活端口优先级', () => {
  it('无焦点命中时按 composer → editor → terminal 顺序', () => {
    const terminal = port('terminal:t1', 'terminal', { isActive: () => true });
    const editor = port('code-editor:e1', 'code-editor', { isActive: () => true });
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(composer.calls).toHaveLength(1);
    expect(editor.calls).toHaveLength(0);
    expect(terminal.calls).toHaveLength(0);
  });

  it('激活端口返回 false 时继续下一个候选', () => {
    port('agent-composer:c1', 'agent-composer', { isActive: () => true, insert: () => false });
    const editor = port('code-editor:e1', 'code-editor', { isActive: () => true });

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(editor.calls).toEqual(['hello']);
  });

  it('只有 terminal 激活时也能落地（不要求是终端以外的目标）', () => {
    const terminal = port('terminal:t1', 'terminal', { isActive: () => true });

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(terminal.calls).toEqual(['hello']);
  });
});

describe('insertIntoActiveInput — 边界与失败', () => {
  it('非激活（后台 tab）端口不参与', () => {
    const terminal = port('terminal:t1', 'terminal', { isActive: () => false });

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(false);
    expect(terminal.calls).toHaveLength(0);
  });

  it('其他 session 的激活端口不参与', () => {
    const foreign = port('terminal:other', 'terminal', {
      sessionKey: 'session-b',
      isActive: () => true,
    });

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(false);
    expect(foreign.calls).toHaveLength(0);
  });

  it('没有任何端口与焦点时返回 false', () => {
    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(false);
  });
});

describe('rememberInsertFocus — 选择器占着焦点时的目标解析', () => {
  it('优先用打开选择器前聚焦的元素所在端口（即使此刻焦点在搜索框）', () => {
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });
    const root = mountEl('div');
    const box = mountEl('textarea', root);
    const terminal = port('terminal:t1', 'terminal', { el: root });
    box.focus();
    rememberInsertFocus(box);

    // 选择器自己的搜索框现在拿着焦点
    const search = mountEl('input');
    search.focus();

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(terminal.calls).toEqual(['hello']);
    expect(composer.calls).toHaveLength(0);
    expect(search.value).toBe('');
  });

  it('记住的是普通文本控件 → 插入到它（不碰当前聚焦的搜索框）', () => {
    const box = mountEl('textarea');
    box.value = 'see ';
    box.setSelectionRange(4, 4);
    stubExecCommand();
    rememberInsertFocus(box);
    const search = mountEl('input');
    search.focus();

    expect(insertIntoActiveInput(SESSION, 'X')).toBe(true);
    expect(box.value).toBe('see X');
    expect(search.value).toBe('');
  });

  it('记住的是 null → 跳过实时焦点（不把搜索框当目标），回落激活端口', () => {
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });
    const search = mountEl('input');
    search.focus();
    stubExecCommand();
    rememberInsertFocus(null);

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(composer.calls).toEqual(['hello']);
    expect(search.value).toBe('');
  });

  it('记住的元素已从文档移除 → 回落激活端口', () => {
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });
    const gone = mountEl('textarea');
    gone.remove();
    rememberInsertFocus(gone);

    expect(insertIntoActiveInput(SESSION, 'hello')).toBe(true);
    expect(composer.calls).toEqual(['hello']);
  });

  it('单次消费：下一次调用恢复常规焦点仲裁', () => {
    const composer = port('agent-composer:c1', 'agent-composer', { isActive: () => true });
    const root = mountEl('div');
    const box = mountEl('textarea', root);
    const terminal = port('terminal:t1', 'terminal', { el: root });
    box.focus();
    rememberInsertFocus(box);
    insertIntoActiveInput(SESSION, 'first');

    // 第二次没有 remember → 焦点已移到另一个元素（或 body），按常规仲裁
    box.blur();
    expect(insertIntoActiveInput(SESSION, 'second')).toBe(true);
    expect(terminal.calls).toEqual(['first']);
    expect(composer.calls).toEqual(['second']);
  });
});

describe('tryActivePorts — 激活段（文件拖拽 ④⑤⑥ 共用）', () => {
  it('按 composer → editor → terminal 顺序试激活端口，onTry 收到全部被试过的（含拒绝的）', () => {
    const seen: string[] = [];
    port('terminal:t1', 'terminal', { isActive: () => true });
    port('code-editor:e1', 'code-editor', { isActive: () => true, insert: () => false });
    port('agent-composer:c1', 'agent-composer', { isActive: () => false });

    const landed = tryActivePorts(SESSION, 'hello', (p) => seen.push(p.id));

    expect(landed?.id).toBe('terminal:t1');
    // 非激活的 composer 连试都不试（不进 onTry）
    expect(seen).toEqual(['code-editor:e1', 'terminal:t1']);
  });
});
